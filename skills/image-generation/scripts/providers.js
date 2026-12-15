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
  let useCodex = false;
  return async function run(operation, request) {
    if (!useCodex) {
      try {
        return await antigravity[operation](request);
      } catch (error) {
        if (error.code === 'IMAGE_INPUT_INVALID') throw error;
        useCodex = true;
      }
    }
    return codex[operation](request);
  };
}
