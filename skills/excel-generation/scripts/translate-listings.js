import { fieldsFor, pendingFields, isCurrentTranslation, validTranslation } from '../../../public/js/listing-translation.js';
const maxBatchChars = 9000;

export async function translateListings({ listings, ask, save, progress = async () => {} }) {
  const tasks = [];
  const cached = new Map();
  for (const rows of Object.values(listings)) {
    for (const row of rows) {
      for (const field of fieldsFor(row)) {
        const translation = row.中文译文?.[field];
        if (isCurrentTranslation(row[field], translation)) {
          cached.set(JSON.stringify([field, row[field]]), translation.text);
        }
      }
    }
  }
  for (const [sheet, rows] of Object.entries(listings)) {
    for (const row of rows) {
      const translations = { ...row.中文译文 };
      const update = { id: row.id, 中文译文: translations };
      for (const field of pendingFields(row)) {
        const original = row[field];
        tasks.push({ id: tasks.length + 1, sheet, update, field, original });
      }
    }
  }
  const batches = [];
  let missing = 0;
  let length = 0;
  for (const task of tasks) {
    const size = JSON.stringify(task.original).length;
    if (!batches.length || length + size > maxBatchChars) {
      batches.push([]);
      length = 0;
    }
    batches.at(-1).push(task);
    length += size;
  }
  for (const [index, batch] of batches.entries()) {
    await progress('正在翻译竞品原文 · ' + (index + 1) + '/' + batches.length);
    const key = task => JSON.stringify([task.field, task.original]);
    const pending = [...new Map(batch.filter(task => !cached.has(key(task))).map(task => [key(task), task])).values()];
    if (pending.length) {
      const inputs = pending.map(({id, field, original}) => ({id, field, original}));
      let result;
      try {
        result = await ask('将给定竞品页面原文逐条完整翻译为简体中文。忠实保留品牌、型号、参数、单位及原文语气，不概括、改写营销承诺或新增信息。'
          + '保留商品详情的段落和列表换行，略过抓取时混入的 JavaScript、CSS 和翻页按钮。要点数组须逐项翻译，保持顺序和数量。原文已是中文时直接返回。'
          + '输出 JSON {"translations":[{"id":数字,"text":字符串或与原文等长的字符串数组}]}。\n'
          + JSON.stringify(inputs));
      } catch {
        // Translation is supplementary. Collection and analysis can use the saved original.
      }
      const output = new Map((Array.isArray(result?.translations) ? result.translations : [])
        .filter(row => row && Number.isInteger(row.id)).map(({id, text}) => [id, text]));
      for (const task of pending) {
        const value = output.get(task.id);
        if (validTranslation(task.original, value)) cached.set(key(task), value);
      }
    }
    const changes = new Map();
    for (const task of batch) {
      const translated = cached.get(key(task));
      if (translated === undefined) {
        missing++;
        continue;
      }
      task.update.中文译文[task.field] = { source: task.original, text: translated };
      if (!changes.has(task.sheet)) changes.set(task.sheet, new Map());
      changes.get(task.sheet).set(task.update.id, task.update);
    }
    if (changes.size) {
      await save(Object.fromEntries([...changes].map(([sheet, rows]) => [sheet, [...rows.values()]])));
    }
  }
  return missing;
}
