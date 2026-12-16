import { analyzeWithAntigravity, generateWithAntigravity } from './antigravity.js';
import { generatedFile, runCodex } from './codex.js';
import { runModel } from '../../../lib/model-queue.js';
import { traceModel } from '../../../lib/run-trace.js';
import { codexSelection } from '../../../lib/codex-model.js';
import { selectedModel } from '../../../lib/model-choice.js';
import { hydrogenModel } from '../../../lib/workbench-model.js';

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
    const {prompt,images,agent} = request;
    const input = {prompt,images,agent:agent || (operation==='render' ? '出图' : '分析')};
    const choice = selectedModel();
    if (!useCodex && choice?.provider !== 'Codex') {
      try {
        return await runModel('Antigravity',operation==='render',() => traceModel({
          ...input, provider:'Antigravity', model:choice?.model || hydrogenModel, effort:choice?.effort || 'high'
        },()=>antigravity[operation](request)));
      } catch (error) {
        if (error.code === 'IMAGE_INPUT_INVALID') throw error;
        useCodex = true;
      }
    }
    return runModel('Codex',operation==='render',() => traceModel({
      ...input, ...codexSelection(), fallback:useCodex
    },()=>codex[operation](request)));
  };
}
