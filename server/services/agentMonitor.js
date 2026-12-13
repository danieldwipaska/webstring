import crypto from 'crypto';
import { AgentNode } from '../models/AgentNode.js';
import { SecurityAlert } from '../models/SecurityAlert.js';
import { getDBStatus } from '../config/db.js';
import { sendDiscordAlert } from './discordNotifier.js';

// In-memory cache of latest node snapshots (serves both fast reads and DB-down fallback)
const nodeCache = new Map();
const alertCooldowns = new Map();
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const PRINT_EVENT_COOLDOWN_MS = 30 * 1000;

let cacheHydrated = false;

function isCooldownActive(key, cooldownMs = ALERT_COOLDOWN_MS) {
  const lastTs = alertCooldowns.get(key) || 0;
  const now = Date.now();
  if (now - lastTs < cooldownMs) {
    return true;
  }
  alertCooldowns.set(key, now);
  return false;
}

/**
 * Validates the X-Agent-Key header using constant-time comparison.
 */
export function verifyAgentApiKey(providedKey) {
  const expectedKey = typeof process.env.AGENT_API_KEY === 'string' ? process.env.AGENT_API_KEY.trim() : '';
  if (!expectedKey || typeof providedKey !== 'string') {
    return { valid: false, configured: Boolean(expectedKey) };
  }

  const expectedBuf = Buffer.from(expectedKey, 'utf8');
  const providedBuf = Buffer.from(providedKey.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return { valid: false, configured: true };
  }

  return {
    valid: crypto.timingSafeEqual(expectedBuf, providedBuf),
    configured: true,
  };
}

/**
 * Hydrates in-memory node cache from MongoDB once on startup or first read.
 */
export async function hydrateAgentCache() {
  if (cacheHydrated || !getDBStatus().isConnected) return;
  try {
    const docs = await AgentNode.find({}).lean();
    for (const doc of docs) {
      nodeCache.set(doc.nodeId, doc);
    }
    cacheHydrated = true;
  } catch (err) {
    console.warn(`[Agent Monitor] Failed to hydrate node cache: ${err.message}`);
  }
}

async function persistAndBroadcastAlert(alertData, discordFields, io, nodeName) {
  if (getDBStatus().isConnected) {
    try {
      await SecurityAlert.create(alertData);
    } catch (err) {
      console.warn(`[Agent Monitor] Failed to persist alert: ${err.message}`);
    }
  }

  if (io) {
    io.emit('security:alert', alertData);
  }

  await sendDiscordAlert({
    title: alertData.title,
    description: alertData.description,
    severity: alertData.severity,
    type: alertData.type,
    nodeName,
    source: alertData.sourceIp,
    fields: discordFields,
  });
}

function sanitizeNodeId(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
  return cleaned;
}

function toFiniteNumber(val, fallback = 0) {
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function normalizePrinters(printersRaw) {
  if (!Array.isArray(printersRaw)) return [];
  const now = new Date();
  return printersRaw
    .filter((p) => p && typeof p.slot === 'string' && p.slot.trim())
    .slice(0, 12)
    .map((p) => ({
      slot: String(p.slot).trim().slice(0, 48),
      label: String(p.label || p.slot).trim().slice(0, 64),
      path: String(p.path || '').trim().slice(0, 160),
      connected: Boolean(p.connected),
      writable: Boolean(p.writable),
      error: String(p.error || '').trim().slice(0, 240),
      lastCheckedAt: now,
    }));
}

function normalizeSystem(sysRaw = {}) {
  const tempVal = sysRaw.cpuTempC === null || sysRaw.cpuTempC === undefined ? null : toFiniteNumber(sysRaw.cpuTempC, null);
  return {
    cpuLoad: toFiniteNumber(sysRaw.cpuLoad, 0),
    cpuTempC: tempVal,
    memoryUsedMb: toFiniteNumber(sysRaw.memoryUsedMb, 0),
    memoryTotalMb: toFiniteNumber(sysRaw.memoryTotalMb, 0),
    memoryPercentage: toFiniteNumber(sysRaw.memoryPercentage, 0),
    diskUsedGb: toFiniteNumber(sysRaw.diskUsedGb, 0),
    diskTotalGb: toFiniteNumber(sysRaw.diskTotalGb, 0),
    diskPercentage: toFiniteNumber(sysRaw.diskPercentage, 0),
    uptimeSeconds: toFiniteNumber(sysRaw.uptimeSeconds, 0),
    hostname: String(sysRaw.hostname || '').slice(0, 128),
    platform: String(sysRaw.platform || '').slice(0, 64),
    arch: String(sysRaw.arch || '').slice(0, 32),
  };
}

function normalizeApp(appRaw = {}) {
  const healthStatus = String(appRaw.healthStatus || 'unknown').trim().toLowerCase().slice(0, 32);
  return {
    name: String(appRaw.name || 'Remote Agent').slice(0, 64),
    version: String(appRaw.version || '').slice(0, 32),
    uptimeSeconds: toFiniteNumber(appRaw.uptimeSeconds, 0),
    totalPrints: toFiniteNumber(appRaw.totalPrints, 0),
    failedPrints: toFiniteNumber(appRaw.failedPrints, 0),
    lastPrintAt: appRaw.lastPrintAt ? new Date(appRaw.lastPrintAt) : null,
    lastPrintError: String(appRaw.lastPrintError || '').slice(0, 300),
    healthStatus,
    lastError: String(appRaw.lastError || '').slice(0, 500),
  };
}

/**
 * Processes an incoming heartbeat from a remote device and triggers alerts
 * on device/application recovery, application state changes, peripherals, or overheating.
 */
export async function processAgentHeartbeat(payload, clientIp, io) {
  await hydrateAgentCache();

  const nodeId = sanitizeNodeId(payload?.nodeId);
  if (!nodeId) {
    const err = new Error('Invalid or missing nodeId.');
    err.statusCode = 400;
    throw err;
  }

  const name = String(payload?.name || nodeId).trim().slice(0, 80);
  const system = normalizeSystem(payload?.system);
  const app = normalizeApp(payload?.app);
  const printers = normalizePrinters(payload?.printers);
  const now = new Date();

  let previous = nodeCache.get(nodeId) || null;
  if (!previous && getDBStatus().isConnected) {
    previous = await AgentNode.findOne({ nodeId }).lean();
  }

  const tempThreshold = parseInt(process.env.AGENT_TEMP_THRESHOLD || '75', 10);
  const hasDisconnectedPrinter = printers.some((p) => !p.connected);
  const isOverheating = system.cpuTempC !== null && system.cpuTempC >= tempThreshold;
  let nextStatus = hasDisconnectedPrinter || isOverheating ? 'degraded' : 'online';

  // Application health is independent of the host heartbeat: a reachable host
  // may still have a disconnected WhatsApp client or another failed service.
  const previousAppStatus = previous?.app?.healthStatus || 'unknown';
  const downAppStates = ['disconnected', 'error', 'stopped', 'expired', 'logged_out', 'qr_ready'];
  const healthyAppStates = ['connected', 'online', 'healthy', 'ready'];
  const isAppDown = downAppStates.includes(app.healthStatus);
  if (isAppDown) nextStatus = 'degraded';
  const wasAppDown = downAppStates.includes(previousAppStatus);
  const isAppHealthy = healthyAppStates.includes(app.healthStatus);
  const wasAppHealthy = healthyAppStates.includes(previousAppStatus);
  if (previous && ((wasAppDown && isAppHealthy) || (wasAppHealthy && isAppDown))) {
    const recovered = wasAppDown && isAppHealthy;
    const label = app.name || name;
    await persistAndBroadcastAlert(
      {
        type: recovered ? 'APPLICATION_RECOVERED' : 'APPLICATION_HEALTH_CHANGED',
        severity: recovered ? 'low' : (isAppDown ? 'critical' : 'medium'),
        title: recovered ? `Application Recovered: ${label}` : `Application ${app.healthStatus}: ${label}`,
        description: recovered
          ? `${label} on device "${name}" (${nodeId}) recovered and is reporting ${app.healthStatus}.`
          : `${label} on device "${name}" (${nodeId}) changed to ${app.healthStatus}.${app.lastError ? ` Details: ${app.lastError}` : ''}`,
        sourceIp: clientIp || 'Remote Agent',
        metadata: { nodeId, appName: app.name, healthStatus: app.healthStatus, lastError: app.lastError },
        status: recovered ? 'resolved' : (isAppDown ? 'active' : 'resolved'),
        timestamp: now,
      },
      [
        { name: 'Application', value: app.name, inline: true },
        { name: 'Status', value: app.healthStatus, inline: true },
        { name: 'Error', value: app.lastError || '-', inline: false },
      ],
      io,
      name
    );
  }

  // 1. Recovery alert if node was previously offline
  if (previous && (previous.status === 'offline' || previous.offlineNotified)) {
    await persistAndBroadcastAlert(
      {
        type: 'NODE_ONLINE',
        severity: 'low',
        title: `Device Back Online: ${name}`,
        description: `Remote node "${name}" (${nodeId}) reconnected and resumed sending heartbeats.`,
        sourceIp: clientIp || 'Remote Agent',
        metadata: { nodeId, printers },
        status: 'resolved',
        timestamp: now,
      },
      [
        { name: 'Node ID', value: nodeId, inline: true },
        ...(printers.length ? [{ name: 'Peripherals', value: printers.map((p) => `${p.label}: ${p.connected ? 'OK' : 'DOWN'}`).join('\n'), inline: false }] : []),
      ],
      io,
      name
    );
  }

  // 2. Printer connection state transitions
  const prevPrinterMap = new Map((previous?.printers || []).map((p) => [p.slot, p]));
  for (const printer of printers) {
    const prevPrinter = prevPrinterMap.get(printer.slot);
    const wasConnected = prevPrinter ? Boolean(prevPrinter.connected) : true;

    if (wasConnected && !printer.connected) {
      await persistAndBroadcastAlert(
        {
          type: 'PRINTER_DISCONNECTED',
          severity: 'critical',
          title: `Printer Disconnected on ${name}: ${printer.label}`,
          description: `Printer slot "${printer.slot}" (${printer.path || 'no path'}) is unreachable or not writable. Error: ${printer.error || 'Device missing'}`,
          sourceIp: clientIp || 'Remote Agent',
          metadata: { nodeId, printer },
          status: 'active',
          timestamp: now,
        },
        [
          { name: 'Printer Slot', value: printer.slot, inline: true },
          { name: 'Device Path', value: `\`${printer.path || '-'}\``, inline: true },
          { name: 'Error', value: printer.error || 'Device not found / not writable', inline: false },
        ],
        io,
        name
      );
    } else if (prevPrinter && !prevPrinter.connected && printer.connected) {
      await persistAndBroadcastAlert(
        {
          type: 'PRINTER_RECONNECTED',
          severity: 'low',
          title: `Printer Reconnected on ${name}: ${printer.label}`,
          description: `Printer slot "${printer.slot}" (${printer.path}) is connected and ready again.`,
          sourceIp: clientIp || 'Remote Agent',
          metadata: { nodeId, printer },
          status: 'resolved',
          timestamp: now,
        },
        [
          { name: 'Printer Slot', value: printer.slot, inline: true },
          { name: 'Device Path', value: `\`${printer.path || '-'}\``, inline: true },
        ],
        io,
        name
      );
    }
  }

  // 3. Generic host CPU temperature threshold check
  if (isOverheating && !isCooldownActive(`NODE_HIGH_TEMP:${nodeId}`)) {
    await persistAndBroadcastAlert(
      {
        type: 'NODE_HIGH_TEMP',
        severity: 'high',
        title: `High CPU Temperature on ${name}: ${system.cpuTempC}°C`,
        description: `Device CPU temperature reached ${system.cpuTempC}°C (threshold: ${tempThreshold}°C). Check cooling to avoid thermal shutdown.`,
        sourceIp: clientIp || 'Remote Agent',
        metadata: { nodeId, cpuTempC: system.cpuTempC, cpuLoad: system.cpuLoad },
        status: 'active',
        timestamp: now,
      },
      [
        { name: 'CPU Temp', value: `${system.cpuTempC}°C`, inline: true },
        { name: 'CPU Load', value: `${system.cpuLoad}%`, inline: true },
      ],
      io,
      name
    );
  }

  const nodeDoc = {
    nodeId,
    name,
    status: nextStatus,
    lastSeen: now,
    offlineNotified: false,
    lastHeartbeatIp: clientIp || '',
    system,
    app,
    printers,
  };

  if (getDBStatus().isConnected) {
    const saved = await AgentNode.findOneAndUpdate(
      { nodeId },
      { $set: nodeDoc },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    nodeCache.set(nodeId, saved);
    if (io) io.emit('agent:update', saved);
    return saved;
  }

  nodeCache.set(nodeId, nodeDoc);
  if (io) io.emit('agent:update', nodeDoc);
  return nodeDoc;
}

/**
 * Processes an immediate event reported by a remote agent (such as a failed receipt print).
 */
export async function processAgentEvent(payload, clientIp, io) {
  await hydrateAgentCache();

  const nodeId = sanitizeNodeId(payload?.nodeId);
  if (!nodeId) {
    const err = new Error('Invalid or missing nodeId.');
    err.statusCode = 400;
    throw err;
  }

  const cached = nodeCache.get(nodeId);
  const name = String(payload?.name || cached?.name || nodeId).trim().slice(0, 80);
  const eventType = String(payload?.type || 'PRINT_FAILED').trim().slice(0, 48);
  const severity = ['low', 'medium', 'high', 'critical'].includes(payload?.severity) ? payload.severity : 'high';
  const title = String(payload?.title || `Print Error on ${name}`).trim().slice(0, 200);
  const description = String(payload?.description || 'An error occurred on the remote print server.').trim().slice(0, 1000);
  const details = payload?.details && typeof payload.details === 'object' ? payload.details : {};
  const now = new Date();

  if (cached) {
    cached.lastSeen = now;
    if (eventType === 'PRINT_FAILED') {
      cached.app = {
        ...(cached.app || {}),
        failedPrints: (cached.app?.failedPrints || 0) + 1,
        lastPrintError: description,
      };
    }
    nodeCache.set(nodeId, cached);
    if (io) io.emit('agent:update', cached);
  }

  const cooldownKey = `EVENT:${nodeId}:${eventType}:${details.printer || 'default'}`;
  if (!isCooldownActive(cooldownKey, PRINT_EVENT_COOLDOWN_MS)) {
    await persistAndBroadcastAlert(
      {
        type: eventType === 'PRINT_FAILED' ? 'PRINT_FAILED' : 'SYSTEM_ERROR',
        severity,
        title,
        description,
        sourceIp: clientIp || 'Remote Agent',
        metadata: { nodeId, ...details },
        status: 'active',
        timestamp: now,
      },
      [
        { name: 'Printer', value: details.printer || '-', inline: true },
        { name: 'Device Path', value: `\`${details.devicePath || '-'}\``, inline: true },
      ],
      io,
      name
    );
  }

  return { recorded: true };
}

/**
 * Checks all registered remote nodes and alerts if any have missed heartbeats beyond timeout.
 */
export async function checkOfflineAgents(io) {
  await hydrateAgentCache();

  const timeoutMs = parseInt(process.env.AGENT_OFFLINE_TIMEOUT_MS || '90000', 10);
  const now = Date.now();

  for (const [nodeId, node] of nodeCache.entries()) {
    const lastSeenMs = node.lastSeen ? new Date(node.lastSeen).getTime() : 0;
    if (node.status !== 'offline' && lastSeenMs > 0 && now - lastSeenMs > timeoutMs) {
      const updated = {
        ...node,
        status: 'offline',
        offlineNotified: true,
      };
      nodeCache.set(nodeId, updated);

      if (getDBStatus().isConnected) {
        try {
          await AgentNode.updateOne({ nodeId }, { $set: { status: 'offline', offlineNotified: true } });
        } catch (err) {
          console.warn(`[Agent Monitor] Failed to mark ${nodeId} offline in DB: ${err.message}`);
        }
      }

      if (io) io.emit('agent:update', updated);

      const secondsSilent = Math.round((now - lastSeenMs) / 1000);
      await persistAndBroadcastAlert(
        {
          type: 'NODE_OFFLINE',
          severity: 'critical',
          title: `Device Offline: ${node.name}`,
          description: `No heartbeat received from "${node.name}" (${nodeId}) for ${secondsSilent}s. The device may be powered off, frozen, or disconnected from the network.`,
          sourceIp: node.lastHeartbeatIp || 'Remote Agent',
          metadata: { nodeId, lastSeen: node.lastSeen, lastSystem: node.system },
          status: 'active',
          timestamp: new Date(now),
        },
        [
          { name: 'Node ID', value: nodeId, inline: true },
          { name: 'Last Seen', value: new Date(lastSeenMs).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }), inline: true },
          {
            name: 'Last Temp / CPU',
            value: `${node.system?.cpuTempC ?? '-'}°C / ${node.system?.cpuLoad ?? 0}%`,
            inline: true,
          },
        ],
        io,
        node.name
      );
    }
  }
}

/**
 * Lists all known remote agent nodes sorted alphabetically by name.
 */
export async function listAgentNodes() {
  await hydrateAgentCache();
  return Array.from(nodeCache.values()).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

/**
 * Removes a remote agent node from cache and MongoDB.
 */
export async function removeAgentNode(rawNodeId) {
  const nodeId = sanitizeNodeId(rawNodeId);
  if (!nodeId) return false;

  const existedInCache = nodeCache.delete(nodeId);
  let deletedCount = 0;

  if (getDBStatus().isConnected) {
    const res = await AgentNode.deleteOne({ nodeId });
    deletedCount = res.deletedCount || 0;
  }

  return existedInCache || deletedCount > 0;
}
