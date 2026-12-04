const sheetSteps = new Map([
  ['本品资料', 0], ['蓝鲸候选', 1], ['官网竞品', 1], ['评论原文', 1], ['竞品分析', 1],
  ['关键词', 1], ['采集进度', 1], ['采集批次', 1], ['标题', 2], ['卖点提取', 3], ['五点', 4], ['详细描述', 5]
]);
// The facts audit runs in “调研与关键词”. Supplied product values have their own 本品资料 entries.
const stageSteps = { facts: 1, keywords: 1, title: 2, selling: 3, points: 4, description: 5 };
const timestamp = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

export function stepUpdatedAt(history, step) {
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index];
    const [sheet, key] = (entry.reference || '').split(':');
    let owner = sheetSteps.get(sheet);
    if (sheet === '本品资料' && key !== '行顺序' &&
        ![entry.before, entry.after].some(row => String(row?.value ?? '').trim())) continue;
    if (sheet === '项目信息') {
      if (!key || ['name', 'market', 'categoryName', 'categoryPath', 'localName', 'localPath', 'categoryId', 'price', 'currency'].includes(key))
        owner = 0;
      else if (['queries', 'queryPolicy', 'paused', 'pauseSource'].includes(key)) owner = 1;
    } else if (sheet === '阶段' && entry.after?.status !== 'review') {
      owner = stageSteps[key];
    } else if (sheet === '案例引用') {
      const record = entry.after || entry.before;
      owner = record?.kind === 'own' && record.status === '已入库' ? 6 : stageSteps[record?.stage];
    }
    if (owner !== step) continue;
    const instant = Date.parse(entry.time);
    if (Number.isFinite(instant)) return timestamp.format(instant);
  }
  return '暂无更新记录';
}

const categories = [
  ['基本信息', /品名|产品名称|品牌|型号|已核实\s+[A-Z]/iu],
  ['产品参数', /参数|规格|功率|电压|尺寸|容量|重量|颜色|材质|长度|电源线|\d\s*(?:k?w|v|mah|mm|cm|kg|ml|hz)\b/iu],
  ['功能与技术', /功能|技术|工艺|原理|电机|滤网|风速|温档|温度档|模式|保护|调节/u],
  ['用途与场景', /用途|场景|适用|适合|人群|使用环境/u],
  ['配件与包装', /配件|附件|清单|包装|集风嘴/u],
  ['资料来源', /来源|链接|https?:\/\//iu]
];
const groupFor = text => categories.find(([, pattern]) => pattern.test(text))?.[0];
const displayLabel = text => text.replace(/^本品\s*/u, '');
const genericField = /^(?:本品资料|产品资料|产品报告|上传报告|用户输入|补充资料)?$/u;
const urlPattern = /https?:\/\/[^\s<>"，。；、]+/giu;

export function productSections(name, rows) {
  const groups = new Map([...categories.map(([group]) => group), '补充资料'].map(k => [k, []]));
  const add = (group, text) => {
    if (text.trim()) groups.get(group || '补充资料').push(text.trim());
  };
  if (name) add('基本信息', '产品名称：' + name);
  for (const row of rows) {
    const field = String(row.field ?? '').trim();
    const value = String(row.value ?? '').trim();
    if (!value) continue;
    if (!genericField.test(field)) {
      const label = displayLabel(field);
      const group = groupFor(label);
      add(group, !label || groups.has(label) ? value : label + '：' + value);
      continue;
    }
    let section, pendingLabel;
    for (const sourceLine of value.split(/\r?\n|[；;，](?=\s*[\p{Script=Han}]{2,10}[：:])/u)) {
      const line = sourceLine.trim();
      if (!line) continue;
      if (groups.has(line) || /^(?:规格参数|参数|规格|功能|技术|用途|使用场景|适用场景|用途场景|配件|包装|来源)$/u.test(line)) {
        section = groupFor(line) || line;
        pendingLabel = undefined;
        continue;
      }
      const labeled = /^([^：:\s][^：:]{0,22})[：:]\s*(.*)$/u.exec(line);
      if (labeled && !/https?$/iu.test(labeled[1])) {
        const label = displayLabel(labeled[1]);
        const isHeading = groups.has(label);
        const category = groupFor(label) || section || '补充资料';
        if (!labeled[2] || isHeading) section = category;
        pendingLabel = !labeled[2] && !isHeading ? label : undefined;
        if (labeled[2]) add(category, isHeading || !label ? labeled[2] : displayLabel(line));
        continue;
      }
      if (section) {
        add(section, pendingLabel ? pendingLabel + '：' + line : line);
        pendingLabel = undefined;
        continue;
      }
      // Preserve conditional or qualified prose as one item. Short, independent
      // specification lists can be laid out as individual facts.
      for (const sentence of line.split(/(?<=。)/u)) {
        const phrases = /如果|当.+时|除非|仅|不|请勿|禁止|[（(“「]/u.test(sentence)
          ? [sentence] : sentence.split(/[，、](?=[^，、]*?(?:\d|电机|滤网|已核实))/u);
        for (const phrase of phrases) add(groupFor(phrase), phrase);
      }
    }
  }
  return [...groups].filter(([, entries]) => entries.length);
}

export function renderProductSections(panel, name, rows) {
  const dl = document.createElement('dl');
  dl.className = 'product-sections';
  for (const [section, items] of productSections(name, rows)) {
    const group = document.createElement('div');
    const heading = document.createElement('dt');
    heading.textContent = section;
    const detail = document.createElement('dd');
    for (const item of items) {
      const line = document.createElement('p');
      let start = 0;
      for (const match of item.matchAll(urlPattern)) {
        line.append(item.slice(start, match.index));
        const a = document.createElement('a');
        a.href = match[0];
        a.textContent = a.hostname || match[0];
        a.title = match[0];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        line.append(a);
        start = match.index + match[0].length;
      }
      line.append(item.slice(start));
      detail.append(line);
    }
    group.append(heading, detail);
    dl.append(group);
  }
  panel.append(dl);
}
