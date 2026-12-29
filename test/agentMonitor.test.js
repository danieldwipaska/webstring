import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkOfflineAgents,
  listAgentNodes,
  processAgentEvent,
  processAgentHeartbeat,
  removeAgentNode,
  verifyAgentApiKey,
} from '../server/services/agentMonitor.js';

function createMockIo() {
  const emitted = [];
  return {
    emitted,
    emit(event, payload) {
      emitted.push({ event, payload });
    },
  };
}

test('verifyAgentApiKey validates constant-time keys cleanly', () => {
  const prevKey = process.env.AGENT_API_KEY;
  try {
    delete process.env.AGENT_API_KEY;
    assert.deepEqual(verifyAgentApiKey('anything'), { valid: false, configured: false });

    process.env.AGENT_API_KEY = 'super-secret-agent-key';
    assert.deepEqual(verifyAgentApiKey('wrong'), { valid: false, configured: true });
    assert.deepEqual(verifyAgentApiKey('wrong-length-wrong-key'), { valid: false, configured: true });
    assert.deepEqual(verifyAgentApiKey('super-secret-agent-key'), { valid: true, configured: true });
  } finally {
    if (prevKey === undefined) delete process.env.AGENT_API_KEY;
    else process.env.AGENT_API_KEY = prevKey;
  }
});

test('bahari_receipt_printing: printer node heartbeat, printer transitions, and PRINT_FAILED event', async () => {
  const nodeId = 'test-orangepi-printer';
  const io = createMockIo();

  try {
    const first = await processAgentHeartbeat(
      {
        nodeId,
        name: 'Orange Pi Cashier',
        system: { cpuLoad: 12, cpuTempC: 45, hostname: 'orangepi', platform: 'linux', arch: 'arm64' },
        app: {
          name: 'bahari_receipt_printing',
          version: '0.1.0',
          healthStatus: 'online',
          totalPrints: 10,
          failedPrints: 0,
        },
        printers: [
          { slot: 'main_printer', label: 'Main Printer', path: '/dev/usb/lp0', connected: false, error: 'ENOENT' },
        ],
      },
      '10.0.0.10',
      io
    );

    assert.equal(first.status, 'degraded');
    assert.equal(first.app.name, 'bahari_receipt_printing');
    assert.equal(first.printers[0].kind, 'printer');
    assert.ok(io.emitted.some((e) => e.event === 'agent:alert' && e.payload.type === 'PRINTER_DISCONNECTED'));

    io.emitted.length = 0;
    const recovered = await processAgentHeartbeat(
      {
        nodeId,
        name: 'Orange Pi Cashier',
        app: { name: 'bahari_receipt_printing', healthStatus: 'online', totalPrints: 11, failedPrints: 0 },
        printers: [{ slot: 'main_printer', label: 'Main Printer', path: '/dev/usb/lp0', connected: true, writable: true }],
      },
      '10.0.0.10',
      io
    );
    assert.equal(recovered.status, 'online');
    assert.ok(io.emitted.some((e) => e.event === 'agent:alert' && e.payload.type === 'PRINTER_RECONNECTED'));

    io.emitted.length = 0;
    await processAgentEvent(
      {
        nodeId,
        type: 'PRINT_FAILED',
        severity: 'high',
        title: 'Print Failed',
        description: 'Paper jam on /dev/usb/lp0',
        details: { printer: 'main_printer', devicePath: '/dev/usb/lp0' },
      },
      '10.0.0.10',
      io
    );
    const alert = io.emitted.find((e) => e.event === 'agent:alert');
    assert.equal(alert?.payload.type, 'PRINT_FAILED');
    const nodes = await listAgentNodes();
    const cached = nodes.find((n) => n.nodeId === nodeId);
    assert.equal(cached.app.failedPrints, 1);
    assert.equal(cached.app.lastPrintError, 'Paper jam on /dev/usb/lp0');
  } finally {
    await removeAgentNode(nodeId);
  }
});

test('whatsapp_gpib_imm: lifecycle transitions including paused -> error', async () => {
  const nodeId = 'test-wa-gpib';
  const io = createMockIo();

  try {
    // Boot in stopped state should not trigger an initial failure alert
    const boot = await processAgentHeartbeat(
      { nodeId, name: 'WhatsApp GPIB IMM', app: { name: 'whatsapp-gpib-imm', healthStatus: 'stopped' } },
      '127.0.0.1',
      io
    );
    assert.equal(boot.status, 'degraded');
    assert.equal(io.emitted.filter((e) => e.event === 'agent:alert').length, 0);

    // Transition to connected -> APPLICATION_RECOVERED
    io.emitted.length = 0;
    const connected = await processAgentHeartbeat(
      { nodeId, name: 'WhatsApp GPIB IMM', app: { name: 'whatsapp-gpib-imm', healthStatus: 'connected' } },
      '127.0.0.1',
      io
    );
    assert.equal(connected.status, 'online');
    assert.ok(io.emitted.some((e) => e.event === 'agent:alert' && e.payload.type === 'APPLICATION_RECOVERED'));

    // Transition to paused -> no outage alert, status stays online
    io.emitted.length = 0;
    const paused = await processAgentHeartbeat(
      {
        nodeId,
        name: 'WhatsApp GPIB IMM',
        app: { name: 'whatsapp-gpib-imm', healthStatus: 'paused', lastError: 'Auto-reply paused' },
      },
      '127.0.0.1',
      io
    );
    assert.equal(paused.status, 'online');
    assert.equal(io.emitted.filter((e) => e.event === 'agent:alert').length, 0);

    // Transition from paused -> error MUST alert
    io.emitted.length = 0;
    const errored = await processAgentHeartbeat(
      {
        nodeId,
        name: 'WhatsApp GPIB IMM',
        app: { name: 'whatsapp-gpib-imm', healthStatus: 'error', lastError: 'Gateway unreachable' },
      },
      '127.0.0.1',
      io
    );
    assert.equal(errored.status, 'degraded');
    assert.ok(io.emitted.some((e) => e.event === 'agent:alert' && e.payload.type === 'APPLICATION_HEALTH_CHANGED'));

    // Transitional starting state MUST NOT swallow recovery when returning to connected
    io.emitted.length = 0;
    await processAgentHeartbeat(
      {
        nodeId,
        name: 'WhatsApp GPIB IMM',
        app: { name: 'whatsapp-gpib-imm', healthStatus: 'starting', lastError: '' },
      },
      '127.0.0.1',
      io
    );
    assert.equal(io.emitted.filter((e) => e.event === 'agent:alert').length, 0);

    io.emitted.length = 0;
    const recovered = await processAgentHeartbeat(
      {
        nodeId,
        name: 'WhatsApp GPIB IMM',
        app: { name: 'whatsapp-gpib-imm', healthStatus: 'connected', lastError: '' },
      },
      '127.0.0.1',
      io
    );
    assert.equal(recovered.status, 'online');
    assert.ok(io.emitted.some((e) => e.event === 'agent:alert' && e.payload.type === 'APPLICATION_RECOVERED'));

    // Escalation from disconnected -> expired MUST still alert for auth expiration
    io.emitted.length = 0;
    await processAgentHeartbeat(
      {
        nodeId,
        name: 'WhatsApp GPIB IMM',
        app: { name: 'whatsapp-gpib-imm', healthStatus: 'disconnected', lastError: 'Socket closed' },
      },
      '127.0.0.1',
      io
    );
    assert.ok(io.emitted.some((e) => e.event === 'agent:alert' && e.payload.type === 'APPLICATION_HEALTH_CHANGED'));

    io.emitted.length = 0;
    await processAgentHeartbeat(
      {
        nodeId,
        name: 'WhatsApp GPIB IMM',
        app: { name: 'whatsapp-gpib-imm', healthStatus: 'expired', lastError: 'Logged out from WhatsApp device' },
      },
      '127.0.0.1',
      io
    );
    const expiredAlert = io.emitted.find((e) => e.event === 'agent:alert' && e.payload.type === 'APPLICATION_HEALTH_CHANGED');
    assert.ok(expiredAlert);
    assert.match(expiredAlert.payload.title, /Authentication Expired/i);
  } finally {
    await removeAgentNode(nodeId);
  }
});

test('wa_gateway & universal apps: preserves custom event types, metrics, and generic peripherals', async () => {
  const nodeId = 'test-universal-worker';
  const io = createMockIo();

  try {
    // Minimal heartbeat uses universal default app name (not bahari_receipt_printing)
    const minimal = await processAgentHeartbeat({ nodeId, name: 'Generic Worker' }, '10.0.0.2', io);
    assert.equal(minimal.app.name, 'Remote Agent');
    assert.equal(minimal.status, 'online');

    // Heartbeat with app.metrics, generic peripherals, and agent-reported degraded status
    io.emitted.length = 0;
    const rich = await processAgentHeartbeat(
      {
        nodeId,
        name: 'Generic Worker',
        status: 'degraded',
        app: {
          name: 'wa-gateway',
          version: '1.0.0',
          healthStatus: 'degraded',
          metrics: { activeSessions: 3, queuedJobs: 18, bullmqReady: true },
        },
        peripherals: [
          { slot: 'gsm-1', kind: 'serial', label: 'GSM Modem', path: '/dev/ttyUSB0', connected: false, error: 'Port busy' },
        ],
      },
      '10.0.0.2',
      io
    );
    assert.equal(rich.status, 'degraded');
    assert.deepEqual(rich.app.metrics, { activeSessions: 3, queuedJobs: 18, bullmqReady: true });
    assert.equal(rich.peripherals[0].kind, 'serial');
    assert.ok(io.emitted.some((e) => e.event === 'agent:alert' && e.payload.type === 'PERIPHERAL_DISCONNECTED'));

    // Custom event type is preserved (not forced to SYSTEM_ERROR)
    io.emitted.length = 0;
    await processAgentEvent(
      {
        nodeId,
        type: 'SESSION_DISCONNECTED',
        severity: 'high',
        title: 'WhatsApp Session Dropped',
        description: 'Session main disconnected with reason 401',
        details: { sessionId: 'main', queue: 'outbound' },
      },
      '10.0.0.2',
      io
    );
    const customAlert = io.emitted.find((e) => e.event === 'agent:alert');
    assert.equal(customAlert?.payload.type, 'SESSION_DISCONNECTED');
    assert.equal(customAlert?.payload.metadata.sessionId, 'main');
  } finally {
    await removeAgentNode(nodeId);
  }
});

test('checkOfflineAgents marks silent nodes offline', async () => {
  const nodeId = 'test-offline-node';
  const io = createMockIo();
  const prevTimeout = process.env.AGENT_OFFLINE_TIMEOUT_MS;

  try {
    process.env.AGENT_OFFLINE_TIMEOUT_MS = '15';
    await processAgentHeartbeat({ nodeId, name: 'Offline Test Node', app: { name: 'cron-worker', healthStatus: 'online' } }, '127.0.0.1', io);
    await new Promise((r) => setTimeout(r, 30));

    io.emitted.length = 0;
    await checkOfflineAgents(io);

    const offlineAlert = io.emitted.find((e) => e.event === 'agent:alert' && e.payload.type === 'NODE_OFFLINE');
    assert.ok(offlineAlert);
    const nodes = await listAgentNodes();
    const updated = nodes.find((n) => n.nodeId === nodeId);
    assert.equal(updated.status, 'offline');
  } finally {
    if (prevTimeout === undefined) delete process.env.AGENT_OFFLINE_TIMEOUT_MS;
    else process.env.AGENT_OFFLINE_TIMEOUT_MS = prevTimeout;
    await removeAgentNode(nodeId);
  }
});
