import { analyzeWithAntigravity, generateWithAntigravity } from './antigravity.js';
import { generatedFile, runCodex } from './codex.js';
import { runModel } from '../../../lib/model-queue.js';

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
        return await runModel(() => antigravity[operation](request), operation==='render');
      } catch (error) {
        if (error.code === 'IMAGE_INPUT_INVALID') throw error;
        useCodex = true;
      }
    }
    return runModel(() => codex[operation](request), operation==='render');
  };
}
