import { pathToFileURL } from 'node:url';
import { createWorkbenchApp } from './lib/workbench-app.js';

export { createWorkbenchApp as createApp };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1 到 65535。');
  createWorkbenchApp().listen(port, '127.0.0.1', error => {
    if (error) {
      console.error(error.code === 'EADDRINUSE' ? '端口 ' + port + ' 已被占用。请在 .env 中选择其他 PORT。' : error.message);
      process.exitCode = 1;
      return;
    }
    console.log('跨境电商工作台  http://127.0.0.1:' + port);
  });
}
