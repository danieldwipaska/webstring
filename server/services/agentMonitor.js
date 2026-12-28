import crypto from 'crypto';
import { AgentNode } from '../models/AgentNode.js';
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

/**
 * Dispatches remote device/peripheral operational alerts to Discord and
 * browser notification subscribers (`agent:alert`), without polluting host
 * server Security & Anomaly Alerts (`SecurityAlert` / `security:alert`).
 */
async function notifyAgentAlert(alertData, discordFields, io, nodeName) {
  if (io) {
    io.emit('agent:alert', alertData);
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

const CRITICAL_APP_STATES = new Set([
  'disconnected',
  'error',
  'failed',
  'crashed',
  'offline',
  'expired',
  'logged_out',
]);
const HIGH_APP_STATES = new Set(['stopped', 'qr_ready', 'unhealthy', 'timeout']);
const DEGRADED_APP_STATES = new Set(['degraded', 'warning']);
const DOWN_APP_STATES = new Set([
  ...CRITICAL_APP_STATES,
  ...HIGH_APP_STATES,
  ...DEGRADED_APP_STATES,
]);
const HEALTHY_APP_STATES = new Set(['connected', 'online', 'healthy', 'ready', 'ok']);

function normalizePeripheralList(itemsRaw, defaultKind = 'peripheral') {
  if (!Array.isArray(itemsRaw)) return [];
  const now = new Date();
  return itemsRaw
    .filter((p) => p && typeof p.slot === 'string' && p.slot.trim())
    .slice(0, 24)
    .map((p) => {
      const hasBoolConnected = typeof p.connected === 'boolean';
      const statusLower = String(p.status || '').trim().toLowerCase();
      const connected = hasBoolConnected
        ? p.connected
        : ['connected', 'online', 'ok', 'ready'].includes(statusLower);

      return {
        slot: String(p.slot).trim().slice(0, 48),
        kind: String(p.kind || defaultKind).trim().toLowerCase().slice(0, 32) || defaultKind,
        label: String(p.label || p.slot).trim().slice(0, 64),
        path: String(p.path || '').trim().slice(0, 160),
        connected,
        writable: Boolean(p.writable),
        error: String(p.error || '').trim().slice(0, 240),
        lastCheckedAt: now,
      };
    });
}

function normalizePrinters(printersRaw) {
  return normalizePeripheralList(printersRaw, 'printer');
}

function normalizePeripherals(peripheralsRaw) {
  return normalizePeripheralList(peripheralsRaw, 'peripheral');
}

function normalizeAppMetrics(metricsRaw) {
  if (!metricsRaw || typeof metricsRaw !== 'object' || Array.isArray(metricsRaw)) {
    return {};
  }
  const clean = {};
  for (const [rawKey, rawVal] of Object.entries(metricsRaw).slice(0, 24)) {
    const key = String(rawKey || '').trim().slice(0, 48);
    if (!key) continue;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      clean[key] = rawVal;
    } else if (typeof rawVal === 'boolean') {
      clean[key] = rawVal;
    } else if (typeof rawVal === 'string') {
      clean[key] = rawVal.trim().slice(0, 120);
    }
  }
  return clean;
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
    metrics: normalizeAppMetrics(appRaw.metrics),
  };
}

function getAppDownSeverity(healthStatus) {
  if (CRITICAL_APP_STATES.has(healthStatus)) return 'critical';
  if (HIGH_APP_STATES.has(healthStatus)) return 'high';
  return 'medium';
}

function formatDetailLabel(rawKey) {
  return String(rawKey)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 64);
}

function buildEventDiscordFields(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return [];
  const fields = [];
  for (const [key, val] of Object.entries(details)) {
    if (fields.length >= 8) break;
    if (val === undefined || val === null || val === '') continue;

    let formattedVal;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      formattedVal = String(val);
    } else {
      try {
        formattedVal = JSON.stringify(val);
      } catch {
        continue;
      }
    }

    if (!formattedVal) continue;
    const isPathKey = key.toLowerCase().includes('path');
    fields.push({
      name: formatDetailLabel(key),
      value: isPathKey ? `\`${formattedVal.slice(0, 200)}\`` : formattedVal.slice(0, 512),
      inline: formattedVal.length <= 60,
    });
  }
  return fields;
}

function formatAlertTimestamp(tsMs) {
  const tz = typeof process.env.ALERT_TIMEZONE === 'string' ? process.env.ALERT_TIMEZONE.trim() : '';
  if (tz) {
    try {
      return new Date(tsMs).toLocaleString('en-US', { timeZone: tz });
    } catch {
      // Fallback to UTC ISO string when timezone is invalid
    }
  }
  return new Date(tsMs).toISOString();
}

async function notifyPeripheralTransitions({
  previousList = [],
  currentList = [],
  isPrinterList,
  nodeId,
  name,
  clientIp,
  now,
  io,
}) {
  const prevMap = new Map(previousList.map((p) => [p.slot, p]));
  for (const item of currentList) {
    const prevItem = prevMap.get(item.slot);
    const wasConnected = prevItem ? Boolean(prevItem.connected) : true;
    const kindLabel = isPrinterList ? 'Printer' : `Peripheral (${item.kind || 'device'})`;
    const slotFieldLabel = isPrinterList ? 'Printer Slot' : 'Peripheral Slot';
    const disconnectedType = isPrinterList ? 'PRINTER_DISCONNECTED' : 'PERIPHERAL_DISCONNECTED';
    const reconnectedType = isPrinterList ? 'PRINTER_RECONNECTED' : 'PERIPHERAL_RECONNECTED';

    if (wasConnected && !item.connected) {
      await notifyAgentAlert(
        {
          type: disconnectedType,
          severity: 'critical',
          title: `${kindLabel} Disconnected on ${name}: ${item.label}`,
          description: `${kindLabel} slot "${item.slot}" (${item.path || 'no path'}) is unreachable or unavailable. Error: ${item.error || 'Device missing'}`,
          sourceIp: clientIp || 'Remote Agent',
          metadata: isPrinterList ? { nodeId, printer: item } : { nodeId, peripheral: item },
          status: 'active',
          timestamp: now,
        },
        [
          { name: slotFieldLabel, value: item.slot, inline: true },
          ...(isPrinterList ? [] : [{ name: 'Kind', value: item.kind || 'peripheral', inline: true }]),
          { name: 'Device Path', value: `\`${item.path || '-'}\``, inline: true },
          { name: 'Error', value: item.error || 'Device not found / unavailable', inline: false },
        ],
        io,
        name
      );
    } else if (prevItem && !prevItem.connected && item.connected) {
      await notifyAgentAlert(
        {
          type: reconnectedType,
          severity: 'low',
          title: `${kindLabel} Reconnected on ${name}: ${item.label}`,
          description: `${kindLabel} slot "${item.slot}" (${item.path || 'no path'}) is connected and ready again.`,
          sourceIp: clientIp || 'Remote Agent',
          metadata: isPrinterList ? { nodeId, printer: item } : { nodeId, peripheral: item },
          status: 'resolved',
          timestamp: now,
        },
        [
          { name: slotFieldLabel, value: item.slot, inline: true },
          ...(isPrinterList ? [] : [{ name: 'Kind', value: item.kind || 'peripheral', inline: true }]),
          { name: 'Device Path', value: `\`${item.path || '-'}\``, inline: true },
        ],
        io,
        name
      );
    }
  }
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
  const peripherals = normalizePeripherals(payload?.peripherals);
  const allPeripherals = [...printers, ...peripherals];
  const now = new Date();

  let previous = nodeCache.get(nodeId) || null;
  if (!previous && getDBStatus().isConnected) {
    previous = await AgentNode.findOne({ nodeId }).lean();
  }

  const tempThreshold = parseInt(process.env.AGENT_TEMP_THRESHOLD || '75', 10);
  const hasDisconnectedPeripheral = allPeripherals.some((p) => !p.connected);
  const isOverheating = system.cpuTempC !== null && system.cpuTempC >= tempThreshold;
  const reportedDegraded = String(payload?.status || '').trim().toLowerCase() === 'degraded';

  // Application health is independent of the host heartbeat: a reachable host
  // may still have a disconnected client, failed worker, or degraded dependency.
  const previousAppStatus = previous?.app?.healthStatus || 'unknown';
  const isAppDown = DOWN_APP_STATES.has(app.healthStatus);
  const wasAppDown = DOWN_APP_STATES.has(previousAppStatus);
  const isAppHealthy = HEALTHY_APP_STATES.has(app.healthStatus);

  let nextStatus =
    hasDisconnectedPeripheral || isOverheating || isAppDown || reportedDegraded ? 'degraded' : 'online';

  const initialFailureAlert =
    !previous && ['error', 'failed', 'crashed'].includes(app.healthStatus);
  const transitionedToDown = Boolean(previous && !wasAppDown && isAppDown);
  const transitionedToHealthy = Boolean(previous && wasAppDown && isAppHealthy);

  if (initialFailureAlert || transitionedToDown || transitionedToHealthy) {
    const recovered = transitionedToHealthy;
    const label = app.name || name;
    await notifyAgentAlert(
      {
        type: recovered ? 'APPLICATION_RECOVERED' : 'APPLICATION_HEALTH_CHANGED',
        severity: recovered ? 'low' : getAppDownSeverity(app.healthStatus),
        title: recovered ? `Application Recovered: ${label}` : `Application ${app.healthStatus}: ${label}`,
        description: recovered
          ? `${label} on device "${name}" (${nodeId}) recovered and is reporting ${app.healthStatus}.`
          : `${label} on device "${name}" (${nodeId}) reported ${app.healthStatus}.${app.lastError ? ` Details: ${app.lastError}` : ''}`,
        sourceIp: clientIp || 'Remote Agent',
        metadata: { nodeId, appName: app.name, healthStatus: app.healthStatus, lastError: app.lastError },
        status: recovered ? 'resolved' : 'active',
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
    await notifyAgentAlert(
      {
        type: 'NODE_ONLINE',
        severity: 'low',
        title: `Device Back Online: ${name}`,
        description: `Remote node "${name}" (${nodeId}) reconnected and resumed sending heartbeats.`,
        sourceIp: clientIp || 'Remote Agent',
        metadata: { nodeId, printers, peripherals },
        status: 'resolved',
        timestamp: now,
      },
      [
        { name: 'Node ID', value: nodeId, inline: true },
        ...(allPeripherals.length
          ? [
              {
                name: 'Peripherals',
                value: allPeripherals.map((p) => `${p.label}: ${p.connected ? 'OK' : 'DOWN'}`).join('\n'),
                inline: false,
              },
            ]
          : []),
      ],
      io,
      name
    );
  }

  // 2. Printer & peripheral connection state transitions
  await notifyPeripheralTransitions({
    previousList: previous?.printers || [],
    currentList: printers,
    isPrinterList: true,
    nodeId,
    name,
    clientIp,
    now,
    io,
  });

  await notifyPeripheralTransitions({
    previousList: previous?.peripherals || [],
    currentList: peripherals,
    isPrinterList: false,
    nodeId,
    name,
    clientIp,
    now,
    io,
  });

  // 3. Generic host CPU temperature threshold check
  if (isOverheating && !isCooldownActive(`NODE_HIGH_TEMP:${nodeId}`)) {
    await notifyAgentAlert(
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
    peripherals,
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
 * Processes an immediate event reported by a remote agent (any application or peripheral event).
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
  const eventType = String(payload?.type || 'APP_EVENT').trim().slice(0, 48) || 'APP_EVENT';
  const severity = ['low', 'medium', 'high', 'critical'].includes(payload?.severity) ? payload.severity : 'high';
  const title = String(payload?.title || `Event on ${name}: ${eventType}`).trim().slice(0, 200);
  const description = String(
    payload?.description || 'An application event was reported by the remote agent.'
  )
    .trim()
    .slice(0, 1000);
  const details =
    payload?.details && typeof payload.details === 'object' && !Array.isArray(payload.details)
      ? payload.details
      : {};
  const now = new Date();

  if (cached) {
    cached.lastSeen = now;
    if (eventType === 'PRINT_FAILED') {
      cached.app = {
        ...(cached.app || {}),
        failedPrints: (cached.app?.failedPrints || 0) + 1,
        lastPrintError: description.slice(0, 300),
      };
    } else if (severity === 'high' || severity === 'critical') {
      cached.app = {
        ...(cached.app || {}),
        lastError: description.slice(0, 500),
      };
    }
    nodeCache.set(nodeId, cached);
    if (io) io.emit('agent:update', cached);
  }

  const targetKey =
    details.target ||
    details.printer ||
    details.peripheral ||
    details.slot ||
    details.sessionId ||
    details.service ||
    details.key ||
    'default';
  const cooldownKey = `EVENT:${nodeId}:${eventType}:${String(targetKey).slice(0, 64)}`;
  if (!isCooldownActive(cooldownKey, PRINT_EVENT_COOLDOWN_MS)) {
    await notifyAgentAlert(
      {
        type: eventType,
        severity,
        title,
        description,
        sourceIp: clientIp || 'Remote Agent',
        metadata: { nodeId, ...details },
        status: 'active',
        timestamp: now,
      },
      buildEventDiscordFields(details),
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
      await notifyAgentAlert(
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
          { name: 'Last Seen', value: formatAlertTimestamp(lastSeenMs), inline: true },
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
