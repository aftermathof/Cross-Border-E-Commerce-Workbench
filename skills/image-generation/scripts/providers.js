import { setTimeout as delay } from 'node:timers/promises';
import { analyzeWithAntigravity, generateWithAntigravity } from './antigravity.js';
import { generatedFile, runCodex } from './codex.js';

const primary = {analyze:analyzeWithAntigravity, render:generateWithAntigravity};
const fallback = {
  analyze:runCodex,
  async render(request) {
    return generatedFile(await runCodex({...request, generate:true}));
  }
};

// One user action may analyze several reference batches before rendering its image.
export function createImageRunner(antigravity = primary, codex = fallback, wait = delay) {
  let quotaExhausted = false;
  return async function run(operation, request) {
    const retryDelays = [5000, 15000];
    for (let attempt = 0; !quotaExhausted; attempt++) {
      try {
        return await antigravity[operation](request);
      } catch (error) {
        if (operation === 'render' && error.capacityUnavailable) {
          if (attempt === retryDelays.length)
            throw Object.assign(new Error('Antigravity 生图模型仍无可用容量（503），已自动重试两次。请稍后再次点击生成。', {cause:error}), {status:503, code:error.code});
          await wait(retryDelays[attempt]);
          continue;
        }
        if (error.code !== 'AGY_QUOTA') throw error;
        quotaExhausted = true;
      }
    }
    try {
      return await codex[operation](request);
    } catch (error) {
      throw new Error('Antigravity 额度不足，已切换到 Codex。' + error.message, {cause:error});
    }
  };
}
