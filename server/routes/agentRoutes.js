import express from 'express';
import { protect } from '../middleware/auth.js';
import { agentLimiter } from '../middleware/rateLimiter.js';
import {
  listAgentNodes,
  processAgentEvent,
  processAgentHeartbeat,
  removeAgentNode,
  verifyAgentApiKey,
} from '../services/agentMonitor.js';
import { isDiscordConfigured, sendDiscordAlert } from '../services/discordNotifier.js';

const router = express.Router();

function requireAgentKey(req, res, next) {
  const providedKey = req.headers['x-agent-key'];
  const result = verifyAgentApiKey(providedKey);

  if (!result.configured) {
    return res.status(503).json({
      success: false,
      message: 'AGENT_API_KEY is not configured on the monitoring server.',
    });
  }

  if (!result.valid) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized agent key.',
    });
  }

  return next();
}

// POST /api/agents/heartbeat - Remote device and application telemetry ingestion
router.post('/heartbeat', agentLimiter, requireAgentKey, async (req, res) => {
  try {
    const io = req.app.get('io');
    const clientIp = req.ip || req.socket?.remoteAddress || '';
    const node = await processAgentHeartbeat(req.body, clientIp, io);
    return res.json({ success: true, data: { nodeId: node.nodeId, status: node.status } });
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({ success: false, message: err.message });
  }
});

// POST /api/agents/event - Immediate error/event reporting from remote agent
router.post('/event', agentLimiter, requireAgentKey, async (req, res) => {
  try {
    const io = req.app.get('io');
    const clientIp = req.ip || req.socket?.remoteAddress || '';
    const result = await processAgentEvent(req.body, clientIp, io);
    return res.json({ success: true, data: result });
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({ success: false, message: err.message });
  }
});

// GET /api/agents - List all monitored devices (Protected)
router.get('/', protect, async (req, res) => {
  try {
    const nodes = await listAgentNodes();
    return res.json({
      success: true,
      discordConfigured: isDiscordConfigured(),
      data: nodes,
    });
  } catch (err) {
    console.error('[Agents Fetch Error]', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load monitored devices.' });
  }
});

// POST /api/agents/test-discord - Send a test alert to Discord Webhook (Protected)
router.post('/test-discord', protect, async (req, res) => {
  if (!isDiscordConfigured()) {
    return res.status(400).json({
      success: false,
      message: 'DISCORD_WEBHOOK_URL is not configured in webstring .env.',
    });
  }

  const result = await sendDiscordAlert({
    title: 'Webstring Discord Alert Test',
    description: 'Discord webhook integration is working. Alerts for device offline status, application health changes, and reported system events will be delivered to this channel.',
    severity: 'low',
    type: 'TEST_NOTIFICATION',
    nodeName: 'Webstring Server',
    source: req.ip || 'Dashboard',
  });

  if (!result.sent) {
    return res.status(502).json({
      success: false,
      message: `Failed to deliver Discord test message (${result.reason}).`,
    });
  }

  return res.json({ success: true, message: 'Test notification sent to Discord.' });
});

// DELETE /api/agents/:nodeId - Remove a decommissioned remote node (Protected)
router.delete('/:nodeId', protect, async (req, res) => {
  try {
    const deleted = await removeAgentNode(req.params.nodeId);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Remote node not found.' });
    }
    return res.json({ success: true, message: 'Remote node removed.' });
  } catch (err) {
    console.error('[Agent Delete Error]', err.message);
    return res.status(500).json({ success: false, message: 'Failed to remove remote node.' });
  }
});

export default router;
