import {slotPreset} from '../../../public/js/image-categories.js';

export const isDetail=({index,category})=>slotPreset(index,category)?.title==='产品细节展示' && category==='产品展示';

export function purposeRule(slot) {
  const task=slotPreset(slot.index,slot.category);
  return [
    '按当前图位任务「'+task.title+'」执行。'+task.summary,
    '先确定主参考的展示对象、展示目的和各区域作用，再映射本品真实结构。卖点、场景、旧稿与示例只能服务当前任务。主参考冲突时按图位任务取舍。审核时先独立判断标题、主体及主要画幅实际回答的问题，偏离任务必须退回，即使选题或构图草图也有同样错误。',
    isDetail(slot) && '细节图以可辨认的本品结构、材质或工艺为主。主参考聚焦随售配件且有本品依据时保留该配件为主体。逐窗对应真实部位、微距特征、指向位置和当地标签，缺乏依据的部位说明取舍。禁止把细节窗换成性能参数、工况对比或使用场景。少量特写无法抵消主题跑偏。'
  ].filter(Boolean).join('\n');
}

export const detailInstructions='按实际第一视觉填写 focus（detail 结构细节、comparison 对比、spec 参数、scene 场景、other 其他）。subject 写展示主体，parts 逐项写可核实的具体部位和特征，mapping 说明与主参考各窗的对应及取舍，无参考则说明本品依据。审核只按候选稿或成图实际呈现填写，不能按预期代填。';
export function detailSchema(base,detail){
  if(!detail) return base;
  const text={type:'string'};
  const properties={...base.properties,focus:{type:'string',enum:['detail','comparison','spec','scene','other']},
    subject:text,parts:{type:'array',items:text},mapping:text};
  return {...base,properties,required:Object.keys(properties)};
}
// Check the actual topic or written copy as well as the model's self-classification.
export function detailFaults(result,detail,content=result?.topic){
  if(!detail) return [];
  if(/(?:工作|环境|运行|操作|使用)温度(?:范围)?[为是：:\s]*[-−+]?\d|temperatura de (?:operação|funcionamento)|[-−+]?\d+(?:[.,]\d+)?\s*(?:°\s*[CF]|℃|℉)\s*(?:至|到|~|～|–|—|-|a|to)\s*[-−+]?\d+\s*(?:°\s*[CF]|℃|℉)/iu.test(content||''))
    return ['产品细节展示中混入工作温度参数。删除环境范围标题、温标和工况分格，恢复主体和真实部位特写。'];
  const filled=s=>typeof s==='string' && s.trim();
  return result?.focus==='detail' && filled(result.subject) && filled(result.mapping) &&
    Array.isArray(result.parts) && result.parts.length && result.parts.every(filled)
    ? [] : ['产品细节展示偏题或缺少部位依据。恢复主参考的主体与局部特写对应关系，让结构细节占据标题和主画幅。'];
}
