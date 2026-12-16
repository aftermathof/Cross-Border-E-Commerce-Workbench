export const hydrogenModel = 'gemini-4-hydrogen-high';
export const modelTiers = {
  fast: { model: 'gemini-4-hydrogen-low', effort: 'low', codexEffort: 'low' },
  balanced: { model: 'gemini-4-hydrogen-medium', effort: 'medium', codexEffort: 'medium' },
  deep: { model: hydrogenModel, effort: 'high', codexEffort: 'high' }
};

export const workbenchCodexModel = 'gpt-6.3-astra';

export const classificationDefault = {provider:'Codex',model:'gpt-6.2-sol',effort:'medium'};

export function defaultChoice(scope, textModel = modelTiers.balanced) {
  const task = scope[1];
  if (task === 'classify')
    return {...classificationDefault,id:classificationDefault.model,name:'GPT-6.2-Sol'};
  const {model,effort} = task === 'image' ? modelTiers.deep : task === 6 ? textModel.fast || modelTiers.fast : textModel;
  const id = model.replace(/-(low|medium|high|xhigh|max)$/, '');
  const name = id.replace(/-/g,' ').replace(/\b[a-z]/g,c=>c.toUpperCase());
  return {provider:'Antigravity',id,name,effort:model.slice(id.length+1) || effort};
}
