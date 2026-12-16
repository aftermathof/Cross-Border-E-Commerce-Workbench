const preferenceKey = 'workbench.desktop-reminders';

export function desktopRemindersEnabled() {
  return localStorage.getItem(preferenceKey) === 'on' && globalThis.Notification?.permission === 'granted';
}

export function desktopReminder(title, body, {test = false, hash} = {}) {
  if (!desktopRemindersEnabled() || (!test && !document.hidden && document.hasFocus())) return;
  try {
    const notification = new Notification(title, {body, icon: '/app-icon.png'});
    notification.onclick = () => {
      window.focus();
      if (hash) location.hash = hash;
      notification.close();
    };
  } catch {
    // A system notification failure must not change the result of a saved task.
  }
}

export function setupDesktopReminders(button, showStatus) {
  const update = () => button.setAttribute('aria-pressed', String(desktopRemindersEnabled()));
  update();
  button.addEventListener('click', async () => {
    if (desktopRemindersEnabled()) {
      localStorage.removeItem(preferenceKey);
      update();
      return;
    }
    if (!globalThis.Notification) {
      showStatus('当前窗口不支持桌面提醒。');
      return;
    }
    try {
      const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        showStatus('请在浏览器或桌面应用设置中允许工作台发送通知。');
        return;
      }
      localStorage.setItem(preferenceKey, 'on');
      update();
      desktopReminder('工作台桌面提醒已开启', '任务在后台完成时会在这里提醒。', {test:true});
    } catch {
      showStatus('当前窗口无法开启桌面提醒。');
    }
  });
  window.addEventListener('focus', update);
  window.addEventListener('storage', update);
}
