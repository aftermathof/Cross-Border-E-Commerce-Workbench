export const reviewStages = {title:'标题', bullets:'五点', description:'详细描述'};
export const archiveStages = {...reviewStages, bullets:'五点描述'};
export const applicableStages = platform => platform === 'amazon-us' ? ['title','bullets'] : Object.keys(archiveStages);

export function archiveStatusText(stages, platform) {
  if (!stages.length) return '待入库';
  const all = applicableStages(platform);
  return all.every(stage => stages.includes(stage)) ? '已入库' :
    '已入库：' + all.filter(stage => stages.includes(stage)).map(stage => archiveStages[stage]).join('、');
}

const removalReceipt = /已从(?:当前)?(?:品类)?(?:案例)?库(?:中)?移除/u;

export function archiveDisplayMessage(value, error=false) {
  if (!value || !removalReceipt.test(value)) return value || '';
  return error ? value.replace(removalReceipt,'当前未入库') : '';
}

export function competitorBadge(entry, platform) {
  if (entry.status==='入库状态待核实') return entry.status;
  if (entry.archived===false) return '';
  if (Array.isArray(entry.archivedStages)) {
    const stages=applicableStages(platform).filter(stage=>entry.archivedStages.includes(stage));
    return stages.length ? archiveStatusText(stages,platform) : '';
  }
  // Historical responses may only carry a text label.
  if (['已入库','自动入库','库内已有'].includes(entry.status)) return '已入库';
  if (/^已入库[：:]\s*(?:标题|五点描述|五点|详细描述)(?:、(?:标题|五点描述|五点|详细描述))*$/u.test(entry.status)) return entry.status;
  return '';
}
const hasText = values => Array.isArray(values) && values.some(value => typeof value === 'string' && value.trim());
export const hasMethod = row => hasText(row.changes) || hasText(row.suggestions);
export const hasReviewContent = row => hasMethod(row) || hasText(row.gaps);

export function receiptIssues(record, reviews) {
  const issues = new Map();
  for (const message of record.reviewFailures || []) {
    if (message.startsWith('品类复盘')) continue; // Ignore retired category-wide reviews on old receipts.
    const stage = Object.keys(reviewStages).find(key => message.startsWith(reviewStages[key] + '复盘'));
    issues.set(stage || 'own', message);
  }
  for (const row of reviews || []) {
    if (row.caseId !== record.caseId || row.version !== record.ownVersion || issues.has(row.stage)) continue;
    const label = reviewStages[row.stage];
    if (!label) continue;
    if (row.status === 'failed') issues.set(row.stage, label + '复盘失败：' + (row.error || '旧记录未保存原因'));
    else if (row.status === 'done' && !hasReviewContent(row))
      issues.set(row.stage, label + '复盘待补充：旧记录缺少结论和证据缺口。');
    else if (row.status === 'done' && (hasMethod(row) !== Boolean(row.methodStored) || row.emptyMethodCleanup))
      issues.set(row.stage, label + '复盘结果待同步到品类库。');
  }
  return issues;
}
