const SEVERITY_COLORS = {
  critical: 0xef4444,
  high: 0xf97316,
  medium: 0xeab308,
  low: 0x10b981,
  resolved: 0x10b981,
};

let missingWebhookWarned = false;

/**
 * Checks whether a Discord Webhook URL is configured in environment variables.
 */
export function isDiscordConfigured() {
  return Boolean(getWebhookUrl());
}

function getWebhookUrl() {
  const url = typeof process.env.DISCORD_WEBHOOK_URL === 'string' ? process.env.DISCORD_WEBHOOK_URL.trim() : '';
  return url.startsWith('https://') ? url : '';
}

/**
 * Sends a structured alert embed to the configured Discord Webhook channel.
 * Fails softly without throwing so monitoring loops never crash on network issues.
 */
export async function sendDiscordAlert({
  title,
  description,
  severity = 'medium',
  type = 'SYSTEM_ALERT',
  nodeName = '',
  source = '',
  fields = [],
}) {
  const webhookUrl = getWebhookUrl();
  if (!webhookUrl) {
    if (!missingWebhookWarned) {
      missingWebhookWarned = true;
      console.warn('[Discord Notifier] DISCORD_WEBHOOK_URL is not configured. Skipping Discord notifications.');
    }
    return { sent: false, reason: 'not_configured' };
  }

  const embedFields = [];
  if (nodeName) {
    embedFields.push({ name: 'Node / Device', value: String(nodeName).slice(0, 256), inline: true });
  }
  embedFields.push({ name: 'Severity', value: String(severity).toUpperCase(), inline: true });
  embedFields.push({ name: 'Type', value: `\`${String(type).slice(0, 128)}\``, inline: true });

  if (source) {
    embedFields.push({ name: 'Source', value: String(source).slice(0, 256), inline: true });
  }

  for (const field of fields) {
    if (field && field.name && field.value !== undefined && field.value !== null && field.value !== '') {
      embedFields.push({
        name: String(field.name).slice(0, 256),
        value: String(field.value).slice(0, 1024),
        inline: Boolean(field.inline),
      });
    }
  }

  const payload = {
    username: 'Webstring Sentinel',
    embeds: [
      {
        title: String(title || 'System Alert').slice(0, 256),
        description: String(description || '').slice(0, 4096),
        color: SEVERITY_COLORS[severity] ?? SEVERITY_COLORS.medium,
        fields: embedFields.slice(0, 25),
        timestamp: new Date().toISOString(),
        footer: {
          text: 'Webstring Server & Device Monitor',
        },
      },
    ],
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      console.warn(`[Discord Notifier] Webhook returned HTTP ${response.status}: ${bodyText.slice(0, 200)}`);
      return { sent: false, reason: `http_${response.status}` };
    }

    return { sent: true };
  } catch (error) {
    console.warn(`[Discord Notifier] Failed to send webhook: ${error.message}`);
    return { sent: false, reason: error.message };
  } finally {
    clearTimeout(timer);
  }
}
