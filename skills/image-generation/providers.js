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
export function createImageRunner(antigravity = primary, codex = fallback) {
  let quotaExhausted = false;
  return async function run(operation, request) {
    if (!quotaExhausted) {
      try {
        return await antigravity[operation](request);
      } catch (error) {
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
