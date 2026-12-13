const STORAGE_KEY = 'webstring_browser_alerts';

export function isBrowserNotificationSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function isBrowserAlertsEnabled() {
  if (!isBrowserNotificationSupported()) return false;
  return Notification.permission === 'granted' && localStorage.getItem(STORAGE_KEY) !== 'disabled';
}

export async function requestBrowserAlertPermission() {
  if (!isBrowserNotificationSupported()) {
    return { granted: false, reason: 'Browser does not support Notification API.' };
  }

  if (Notification.permission === 'denied') {
    return { granted: false, reason: 'Notification permission is blocked in browser settings.' };
  }

  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission === 'granted') {
    localStorage.setItem(STORAGE_KEY, 'enabled');
    return { granted: true };
  }

  return { granted: false, reason: 'Permission was not granted.' };
}

export function toggleBrowserAlerts() {
  if (!isBrowserNotificationSupported()) {
    return Promise.resolve({ enabled: false, reason: 'Unsupported browser.' });
  }

  if (isBrowserAlertsEnabled()) {
    localStorage.setItem(STORAGE_KEY, 'disabled');
    return Promise.resolve({ enabled: false });
  }

  return requestBrowserAlertPermission().then((res) => ({
    enabled: res.granted,
    reason: res.reason,
  }));
}

export function notifyBrowserSecurityAlert(alertData) {
  if (!isBrowserAlertsEnabled() || !alertData) return;
  try {
    const title = alertData.title || 'Webstring Alert';
    const body = alertData.description || '';
    const notification = new Notification(title, {
      body,
      tag: `${alertData.type || 'alert'}-${alertData.metadata?.nodeId || 'server'}`,
    });
    setTimeout(() => notification.close(), 10000);
  } catch {
    // Ignore browser notification runtime errors
  }
}
