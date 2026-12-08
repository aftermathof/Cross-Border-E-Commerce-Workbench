export function buyerMarket(value) {
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return '';
  if (/^(?:(?:www|lista|produto)\.)?mercadolivre\.com\.br$/u.test(url.hostname)) return 'br';
  if (/^(?:(?:www|listado|articulo)\.)?mercadolibre\.com\.mx$/u.test(url.hostname)) return 'mx';
  return '';
}

export function sourceLink(url, label) {
  const market = buyerMarket(url);
  if (!market) {
    const link = document.createElement('a');
    link.href = url;
    link.textContent = label;
    link.title = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  const group = document.createElement('span');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.title = '用紫鸟打开 ' + url;
  const message = document.createElement('span');
  message.setAttribute('role', 'status');
  button.onclick = async () => {
    button.disabled = true;
    message.textContent = ' 正在打开紫鸟买家页…';
    try {
      const response = await fetch('/api/v2/open-buyer-page', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({url})
      });
      if (response.status === 404) throw new Error('请重启工作台服务以启用紫鸟买家页。');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '紫鸟打开页面失败。');
      message.textContent = ' ' + result.message;
    } catch (error) {
      message.textContent = ' ' + error.message;
    } finally {
      button.disabled = false;
    }
  };
  group.append(button, message);
  return group;
}
