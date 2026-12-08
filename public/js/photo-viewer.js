import { openPhoto } from './competitor-panel.js';

const params = new URLSearchParams(location.hash.slice(1));
const source = params.get('source') || '';
const label = params.get('label') || '产品图片';
const local = source.startsWith('/') && new URL(source, location.href).origin === location.origin;
document.title = label;
const viewer = openPhoto(local ? source : '', label, document.body, {local:true});
const projectRoute = params.get('projectRoute');
const returnUrl = '/' + (/^#images\/[^/#?]+$/u.test(projectRoute) ? projectRoute : '#images');
viewer.addEventListener('close', () => {
  // Desktop webviews may keep the page alive after a browser close request.
  setTimeout(() => location.replace(returnUrl), 0);
  window.close();
}, {once:true});
