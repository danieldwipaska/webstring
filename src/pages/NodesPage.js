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
          <h1 class="page-title">Devices & Applications</h1>
          <p class="page-subtitle">Heartbeat telemetry and application, system, and peripheral health for monitored devices</p>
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
            <div style="font-size: 0.8rem; color: var(--text-muted); text-transform: uppercase; font-family: var(--font-mono);">Device Fleet Status</div>
            <div style="font-size: 1.35rem; font-weight: 700; margin-top: 0.25rem;" id="nodes-fleet-summary">
              Loading monitored devices...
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
          Loading monitored devices...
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
      container.innerHTML = `<div class="card" style="color: var(--color-danger);">Failed to fetch monitored devices: ${escapeHtml(err.message)}</div>`;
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
      summaryEl.textContent = 'WARNING - Device or Application Health Issue';
      summaryEl.style.color = 'var(--color-warning)';
    } else {
      summaryEl.textContent = 'ALL MONITORED DEVICES HEALTHY';
      summaryEl.style.color = 'var(--color-success)';
    }
  }

  if (!container) return;

  if (cachedNodes.length === 0) {
    container.innerHTML = `
      <div class="card" style="padding: 2rem;">
        <h3 style="margin-bottom: 0.5rem;">No Devices Connected Yet</h3>
        <p style="color: var(--text-muted); font-size: 0.9rem; line-height: 1.6;">
          Configure <code>WEBSTRING_URL</code> and <code>WEBSTRING_AGENT_KEY</code> in any Node.js/TypeScript app using <code>webstring-agent-sdk</code>, or send <code>POST /api/agents/heartbeat</code> with the <code>X-Agent-Key</code> header from any server, worker, IoT device, or printer node. Devices appear automatically after the first heartbeat.
        </p>
      </div>
    `;
    return;
  }

  container.innerHTML = cachedNodes
    .map((node) => {
      const sys = node.system || {};
      const app = node.app || {};
      const printers = (Array.isArray(node.printers) ? node.printers : []).map((p) => ({
        ...p,
        kind: p.kind || 'printer',
      }));
      const peripherals = (Array.isArray(node.peripherals) ? node.peripherals : []).map((p) => ({
        ...p,
        kind: p.kind || 'peripheral',
      }));
      const allPeripherals = [...printers, ...peripherals];
      const appMetrics =
        app.metrics && typeof app.metrics === 'object' && !Array.isArray(app.metrics)
          ? Object.entries(app.metrics)
          : [];
      const hasPrintStats =
        (Number(app.totalPrints) || 0) > 0 ||
        (Number(app.failedPrints) || 0) > 0 ||
        Boolean(app.lastPrintAt);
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
              <div style="font-size: 0.78rem; color: var(--text-muted);">Application (${escapeHtml(app.name || 'agent')})</div>
              <div class="mono" style="font-size: 1.15rem; font-weight: 700; margin-top: 0.2rem;">${escapeHtml((app.healthStatus || 'unknown').toUpperCase())}</div>
              <div class="mono" style="font-size: 0.75rem; color: var(--text-dim); margin-top: 0.2rem;">App Up: ${escapeHtml(formatUptime(app.uptimeSeconds))}${app.version ? ` · v${escapeHtml(app.version)}` : ''}</div>
            </div>
          </div>

          ${
            hasPrintStats || appMetrics.length > 0
              ? `<div style="display: flex; flex-wrap: wrap; gap: 0.6rem; margin-bottom: 1rem;">
                  ${
                    hasPrintStats
                      ? `<span class="mono" style="font-size: 0.78rem; padding: 0.3rem 0.65rem; border-radius: var(--radius-sm); background: var(--bg-panel); border: 1px solid var(--border-color); color: var(--text-muted);">
                          Prints: <strong style="color: var(--text-main);">${escapeHtml(app.totalPrints ?? 0)}</strong> ok · <strong style="color: ${(app.failedPrints || 0) > 0 ? 'var(--color-danger)' : 'var(--text-main)'};">${escapeHtml(app.failedPrints ?? 0)}</strong> failed${app.lastPrintAt ? ` · Last: ${escapeHtml(formatRelativeTime(app.lastPrintAt))}` : ''}
                        </span>`
                      : ''
                  }
                  ${appMetrics
                    .map(
                      ([k, v]) => `<span class="mono" style="font-size: 0.78rem; padding: 0.3rem 0.65rem; border-radius: var(--radius-sm); background: var(--bg-panel); border: 1px solid var(--border-color); color: var(--text-muted);">
                        ${escapeHtml(k)}: <strong style="color: var(--text-main);">${escapeHtml(String(v))}</strong>
                      </span>`
                    )
                    .join('')}
                </div>`
              : ''
          }

          ${
            (app.lastError || app.lastPrintError)
              ? `<div class="mono" style="margin-bottom: 1rem; padding: 0.6rem 0.8rem; border-radius: var(--radius-sm); background-color: #450a0a; border: 1px solid #991b1b; color: #fca5a5; font-size: 0.8rem;">
                  Application Error: ${escapeHtml(app.lastError || app.lastPrintError)}
                </div>`
              : ''
          }

          ${allPeripherals.length > 0 ? `
          <div class="table-responsive">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Peripheral / Slot</th>
                  <th>Kind</th>
                  <th>Device Path / Target</th>
                  <th>Status</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                ${
                  allPeripherals
                    .map(
                          (p) => `
                        <tr>
                          <td class="mono" style="font-weight: 600;">${escapeHtml(p.label || p.slot)}</td>
                          <td class="mono" style="font-size: 0.78rem; color: var(--text-muted);">${escapeHtml((p.kind || 'peripheral').toUpperCase())}</td>
                          <td class="mono">${escapeHtml(p.path || '-')}</td>
                          <td>
                            <span class="severity-badge ${p.connected ? 'severity-low' : 'severity-critical'}">
                              ${p.connected ? 'CONNECTED' : 'DISCONNECTED'}
                            </span>
                          </td>
                          <td style="font-size: 0.85rem; color: ${p.connected ? 'var(--text-muted)' : '#fca5a5'};">
                            ${escapeHtml(p.connected ? 'Ready & operational' : p.error || 'Device not accessible')}
                          </td>
                        </tr>
                      `
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>
          ` : ''}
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
