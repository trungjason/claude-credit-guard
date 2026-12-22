'use strict';
// A desktop notification when work stops (off unless switched on). The text is handed over as
// data, in an argument or the environment, and never becomes part of a script.
const { spawn } = require('child_process');

const APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';
const TOAST = [
  '$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
  '$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
  '$t = $x.GetElementsByTagName("text")',
  '$t.Item(0).InnerText = $env:CREDIT_GUARD_TITLE',
  '$t.Item(1).InnerText = $env:CREDIT_GUARD_BODY',
  `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP_ID}').Show([Windows.UI.Notifications.ToastNotification]::new($x))`,
].join('; ');

const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(0, 300);

function notificationCommand(platform, { title, body }) {
  const t = clean(title);
  const b = clean(body);
  if (platform === 'win32') {
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', TOAST], env: { CREDIT_GUARD_TITLE: t, CREDIT_GUARD_BODY: b } };
  }
  if (platform === 'darwin') {
    return { cmd: 'osascript', args: ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', t, b], env: {} };
  }
  if (platform === 'linux') return { cmd: 'notify-send', args: ['--', t, b], env: {} };
  return null;
}

// Fire and forget: a missing notifier or a slow one must not hold up or fail the hook.
function sendNotification(message, platform = process.platform) {
  const c = notificationCommand(platform, message);
  if (!c) return;
  try {
    const p = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ...c.env } });
    p.on('error', () => {});
    p.unref();
  } catch {}
}

module.exports = { notificationCommand, sendNotification };
