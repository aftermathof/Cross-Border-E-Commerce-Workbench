export const trashIconMarkup = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>';

export function dismissOutside(dialog) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
}

export function confirmAction({ action, question, subject, getOpener, details = [] }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'confirmation-dialog';
  dialog.setAttribute('aria-labelledby','confirmation-title');
  dialog.setAttribute('aria-describedby','confirmation-question confirmation-subject');
  dialog.innerHTML = `<form method="dialog">
    <h2 id="confirmation-title"></h2>
    <p id="confirmation-question"></p>
    <p id="confirmation-subject"></p>
    <div class="actions confirmation-dialog-actions">
      <button type="submit" value="cancel" autofocus>取消</button>
      <button type="submit" value="confirm" class="primary"></button>
    </div>
  </form>`;
  const label = '确认' + action;
  dialog.querySelector('h2').textContent = label;
  dialog.querySelector('#confirmation-question').textContent = question;
  dialog.querySelector('#confirmation-subject').textContent = subject;
  dialog.querySelector('.primary').textContent = label;
  dialog.querySelector('.actions').before(...details);
  document.body.append(dialog);
  dismissOutside(dialog);
  const leavePage = () => dialog.close('cancel');
  window.addEventListener('hashchange',leavePage);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      window.removeEventListener('hashchange',leavePage);
      dialog.remove();
      const opener = getOpener();
      if (opener?.isConnected) opener.focus();
      resolve(dialog.returnValue === 'confirm');
    }, {once:true});
    dialog.showModal();
  });
}
