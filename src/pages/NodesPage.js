import { fetchApi } from '../utils/api.js';
import { subscribeSocketEvent } from '../utils/socket.js';
import { escapeHtml } from '../utils/html.js';
import {
  isBrowserAlertsEnabled,
  isBrowserNotificationSupported,
  toggleBrowserAlerts,
} from '../utils/notifications.js';

let cachedNodes = [];
let discordConfigured = false;

export function renderNodesPage() {
  return `
    <div class="container">
      <div class="page-header" style="display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 1rem;">
        <div>
          <h1 class="page-title">Remote Nodes & Printers</h1>
          <p class="page-subtitle">Heartbeat telemetry, CPU temperature, and USB/network printer status for Orange Pi nodes</p>
        </div>

        <div style="display: flex; gap: 0.75rem; flex-wrap: wrap;">
          <button class="btn btn-secondary btn-sm" id="btn-toggle-browser-alerts">Browser Alerts</button>
          <button class="btn btn-secondary btn-sm" id="btn-test-discord">Test Discord Alert</button>
          <button class="btn btn-secondary btn-sm" id="btn-refresh-nodes">Refresh</button>
        </div>
      </div>

      <div id="nodes-feedback" style="display: none; padding: 0.75rem 1rem; margin-bottom: 1.25rem; border-radius: var(--radius-md); font-size: 0.9rem;"></div>

      <!-- Summary Banner -->
      <div class="card" style="margin-bottom: 1.5rem;">
        <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 1rem;">
          <div>
            <div style="font-size: 0.8rem; color: var(--text-muted); text-transform: uppercase; font-family: var(--font-mono);">Remote Fleet Status</div>
            <div style="font-size: 1.35rem; font-weight: 700; margin-top: 0.25rem;" id="nodes-fleet-summary">
              Loading remote nodes...
            </div>
          </div>
          <div style="display: flex; gap: 1.25rem; align-items: center; flex-wrap: wrap;">
            <div class="mono" style="font-size: 0.85rem; color: var(--text-muted);" id="discord-status-label">Discord: Checking...</div>
            <div class="mono" style="font-size: 0.85rem; color: var(--text-muted);" id="nodes-count-label">0 Nodes</div>
          </div>
        </div>
      </div>

      <!-- Nodes Container -->
      <div id="remote-nodes-list">
        <div class="card" style="text-align: center; color: var(--text-dim); padding: 2rem;">
          Loading remote nodes...
        </div>
      </div>
    </div>
  `;
}

export function initNodesPage() {
  loadNodes();
  syncBrowserAlertsButton();

  const refreshBtn = document.getElementById('btn-refresh-nodes');
  if (refreshBtn) {
    refreshBtn.onclick = () => loadNodes();
  }

  const testDiscordBtn = document.getElementById('btn-test-discord');
  if (testDiscordBtn) {
    testDiscordBtn.onclick = async () => {
      testDiscordBtn.disabled = true;
      try {
        const res = await fetchApi('/agents/test-discord', { method: 'POST' });
        showFeedback(res.message || 'Test notification sent to Discord.', false);
      } catch (err) {
        showFeedback(err.message || 'Failed to send Discord test notification.', true);
      } finally {
        testDiscordBtn.disabled = false;
      }
    };
  }

  const browserAlertBtn = document.getElementById('btn-toggle-browser-alerts');
  if (browserAlertBtn) {
    browserAlertBtn.onclick = async () => {
      const result = await toggleBrowserAlerts();
      syncBrowserAlertsButton();
      if (result.reason) {
        showFeedback(result.reason, true);
      } else {
        showFeedback(
          result.enabled ? 'Browser desktop notifications enabled.' : 'Browser desktop notifications paused.',
          false
        );
      }
    };
  }

  const unsubscribeAgent = subscribeSocketEvent('agent:update', (updatedNode) => {
    if (!updatedNode || !updatedNode.nodeId) return;
    const idx = cachedNodes.findIndex((n) => n.nodeId === updatedNode.nodeId);
    if (idx >= 0) {
      cachedNodes[idx] = updatedNode;
    } else {
      cachedNodes.push(updatedNode);
      cachedNodes.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }
    renderNodesList();
  });

  // Update relative "last seen" timestamps every 10 seconds
  const tickTimer = setInterval(() => {
    if (cachedNodes.length > 0) {
      renderNodesList();
    }
  }, 10000);

  return () => {
    unsubscribeAgent();
    clearInterval(tickTimer);
  };
}

function syncBrowserAlertsButton() {
  const btn = document.getElementById('btn-toggle-browser-alerts');
  if (!btn) return;
  if (!isBrowserNotificationSupported()) {
    btn.textContent = 'Browser Alerts: Unsupported';
    btn.disabled = true;
    return;
  }
  btn.textContent = isBrowserAlertsEnabled() ? 'Browser Alerts: ON' : 'Browser Alerts: OFF';
}

function showFeedback(message, isError) {
  const el = document.getElementById('nodes-feedback');
  if (!el) return;
  el.style.display = 'block';
  if (isError) {
    el.style.backgroundColor = '#450a0a';
    el.style.color = '#fca5a5';
    el.style.border = '1px solid #991b1b';
    el.textContent = message;
  } else {
    el.style.backgroundColor = '#064e3b';
    el.style.color = '#6ee7b7';
    el.style.border = '1px solid #065f46';
    el.textContent = message;
  }
}

async function loadNodes() {
  try {
    const res = await fetchApi('/agents');
    if (res.success) {
      cachedNodes = Array.isArray(res.data) ? res.data : [];
      discordConfigured = Boolean(res.discordConfigured);
      renderNodesList();
    }
  } catch (err) {
    const container = document.getElementById('remote-nodes-list');
    if (container) {
      container.innerHTML = `<div class="card" style="color: var(--color-danger);">Failed to fetch remote nodes: ${escapeHtml(err.message)}</div>`;
    }
  }
}

function formatRelativeTime(dateVal) {
  if (!dateVal) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(dateVal).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ${diffSec % 60}s ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatUptime(seconds) {
  const sec = Number(seconds) || 0;
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  return `${days}d ${hours}h ${mins}m`;
}

function getStatusBadgeClass(status) {
  if (status === 'offline') return 'severity-critical';
  if (status === 'degraded') return 'severity-high';
  return 'severity-low';
}

function renderNodesList() {
  const container = document.getElementById('remote-nodes-list');
  const summaryEl = document.getElementById('nodes-fleet-summary');
  const countEl = document.getElementById('nodes-count-label');
  const discordEl = document.getElementById('discord-status-label');

  if (discordEl) {
    discordEl.textContent = discordConfigured ? 'Discord Webhook: Ready' : 'Discord Webhook: Not Set';
    discordEl.style.color = discordConfigured ? 'var(--color-success)' : 'var(--color-warning)';
  }

  if (countEl) {
    countEl.textContent = `${cachedNodes.length} Node${cachedNodes.length === 1 ? '' : 's'}`;
  }

  if (summaryEl) {
    if (cachedNodes.length === 0) {
      summaryEl.textContent = 'WAITING FOR AGENT HEARTBEAT';
      summaryEl.style.color = 'var(--text-muted)';
    } else if (cachedNodes.some((n) => n.status === 'offline')) {
      summaryEl.textContent = 'CRITICAL - One or More Nodes Offline';
      summaryEl.style.color = 'var(--color-danger)';
    } else if (cachedNodes.some((n) => n.status === 'degraded')) {
      summaryEl.textContent = 'WARNING - Printer Disconnected or High Temp';
      summaryEl.style.color = 'var(--color-warning)';
    } else {
      summaryEl.textContent = 'ALL REMOTE NODES HEALTHY';
      summaryEl.style.color = 'var(--color-success)';
    }
  }

  if (!container) return;

  if (cachedNodes.length === 0) {
    container.innerHTML = `
      <div class="card" style="padding: 2rem;">
        <h3 style="margin-bottom: 0.5rem;">No Remote Nodes Connected Yet</h3>
        <p style="color: var(--text-muted); font-size: 0.9rem; line-height: 1.6;">
          Configure <code>WEBSTRING_URL</code> and <code>WEBSTRING_AGENT_KEY</code> in your Orange Pi's <code>bahari_receipt_printing/.env</code> file, then start or restart the print service. Nodes will appear here automatically upon first heartbeat.
        </p>
      </div>
    `;
    return;
  }

  container.innerHTML = cachedNodes
    .map((node) => {
      const sys = node.system || {};
      const app = node.app || {};
      const printers = Array.isArray(node.printers) ? node.printers : [];
      const tempText = sys.cpuTempC !== null && sys.cpuTempC !== undefined ? `${escapeHtml(sys.cpuTempC)}°C` : 'N/A';

      return `
        <div class="card" style="margin-bottom: 1.5rem;">
          <div class="card-header" style="flex-wrap: wrap; gap: 0.75rem;">
            <div style="display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap;">
              <span class="severity-badge ${getStatusBadgeClass(node.status)}">${escapeHtml((node.status || 'online').toUpperCase())}</span>
              <span class="card-title">${escapeHtml(node.name || node.nodeId)}</span>
              <span class="mono" style="font-size: 0.8rem; color: var(--text-dim);">(${escapeHtml(node.nodeId)})</span>
            </div>
            <div style="display: flex; align-items: center; gap: 1rem;">
              <span class="mono" style="font-size: 0.8rem; color: var(--text-muted);">Last seen: ${escapeHtml(formatRelativeTime(node.lastSeen))}</span>
              <button class="btn btn-secondary btn-sm btn-remove-node" data-node-id="${escapeHtml(node.nodeId)}">Remove</button>
            </div>
          </div>

          <!-- Hardware & App Metrics -->
          <div class="grid-4" style="margin-bottom: 1.25rem;">
            <div style="background: var(--bg-panel); padding: 0.85rem; border-radius: var(--radius-md); border: 1px solid var(--border-color);">
              <div style="font-size: 0.78rem; color: var(--text-muted);">CPU / Temp</div>
              <div class="mono" style="font-size: 1.15rem; font-weight: 700; margin-top: 0.2rem;">${escapeHtml(sys.cpuLoad ?? 0)}% · ${tempText}</div>
              <div class="mono" style="font-size: 0.75rem; color: var(--text-dim); margin-top: 0.2rem;">${escapeHtml(sys.hostname || '-')} (${escapeHtml(sys.arch || '-')})</div>
            </div>

            <div style="background: var(--bg-panel); padding: 0.85rem; border-radius: var(--radius-md); border: 1px solid var(--border-color);">
              <div style="font-size: 0.78rem; color: var(--text-muted);">RAM Usage</div>
              <div class="mono" style="font-size: 1.15rem; font-weight: 700; margin-top: 0.2rem;">${escapeHtml(sys.memoryPercentage ?? 0)}%</div>
              <div class="mono" style="font-size: 0.75rem; color: var(--text-dim); margin-top: 0.2rem;">${escapeHtml(sys.memoryUsedMb ?? 0)} / ${escapeHtml(sys.memoryTotalMb ?? 0)} MB</div>
            </div>

            <div style="background: var(--bg-panel); padding: 0.85rem; border-radius: var(--radius-md); border: 1px solid var(--border-color);">
              <div style="font-size: 0.78rem; color: var(--text-muted);">Disk / Uptime</div>
              <div class="mono" style="font-size: 1.15rem; font-weight: 700; margin-top: 0.2rem;">${escapeHtml(sys.diskPercentage ?? 0)}%</div>
              <div class="mono" style="font-size: 0.75rem; color: var(--text-dim); margin-top: 0.2rem;">Up: ${escapeHtml(formatUptime(sys.uptimeSeconds))}</div>
            </div>

            <div style="background: var(--bg-panel); padding: 0.85rem; border-radius: var(--radius-md); border: 1px solid var(--border-color);">
              <div style="font-size: 0.78rem; color: var(--text-muted);">Print App (${escapeHtml(app.name || 'printer')})</div>
              <div class="mono" style="font-size: 1.15rem; font-weight: 700; margin-top: 0.2rem;">${escapeHtml(app.totalPrints ?? 0)} ok · ${escapeHtml(app.failedPrints ?? 0)} err</div>
              <div class="mono" style="font-size: 0.75rem; color: var(--text-dim); margin-top: 0.2rem;">App Up: ${escapeHtml(formatUptime(app.uptimeSeconds))}</div>
            </div>
          </div>

          ${
            app.lastPrintError
              ? `<div class="mono" style="margin-bottom: 1rem; padding: 0.6rem 0.8rem; border-radius: var(--radius-sm); background-color: #450a0a; border: 1px solid #991b1b; color: #fca5a5; font-size: 0.8rem;">
                  Last Print Error: ${escapeHtml(app.lastPrintError)}
                </div>`
              : ''
          }

          <!-- Configured Printers Table -->
          <div class="table-responsive">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Slot</th>
                  <th>Device Path</th>
                  <th>Status</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                ${
                  printers.length === 0
                    ? `<tr><td colspan="4" style="text-align: center; color: var(--text-dim);">No printers configured in .env on this node</td></tr>`
                    : printers
                        .map(
                          (p) => `
                        <tr>
                          <td class="mono" style="font-weight: 600;">${escapeHtml(p.label || p.slot)}</td>
                          <td class="mono">${escapeHtml(p.path || '-')}</td>
                          <td>
                            <span class="severity-badge ${p.connected ? 'severity-low' : 'severity-critical'}">
                              ${p.connected ? 'CONNECTED' : 'DISCONNECTED'}
                            </span>
                          </td>
                          <td style="font-size: 0.85rem; color: ${p.connected ? 'var(--text-muted)' : '#fca5a5'};">
                            ${escapeHtml(p.connected ? 'Ready & writable' : p.error || 'Device not accessible')}
                          </td>
                        </tr>
                      `
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      `;
    })
    .join('');

  container.onclick = async (e) => {
    const btn = e.target.closest('.btn-remove-node');
    if (!btn) return;
    const nodeId = btn.getAttribute('data-node-id');
    if (!nodeId) return;
    if (!confirm(`Remove node "${nodeId}" from monitoring list?`)) return;

    try {
      await fetchApi(`/agents/${encodeURIComponent(nodeId)}`, { method: 'DELETE' });
      cachedNodes = cachedNodes.filter((n) => n.nodeId !== nodeId);
      renderNodesList();
    } catch (err) {
      showFeedback(err.message || 'Failed to remove node.', true);
    }
  };
}
