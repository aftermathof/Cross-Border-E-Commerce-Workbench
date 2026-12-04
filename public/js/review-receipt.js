export const reviewStages = {title:'标题', bullets:'五点', description:'详细描述'};
const hasText = values => Array.isArray(values) && values.some(value => typeof value === 'string' && value.trim());
export const hasMethod = row => hasText(row.changes) || hasText(row.suggestions);
export const hasReviewContent = row => hasMethod(row) || hasText(row.gaps);

export function receiptIssues(record, reviews) {
  const issues = new Map();
  for (const message of record.reviewFailures || []) {
    const stage = Object.keys(reviewStages).find(key => message.startsWith(reviewStages[key] + '复盘'));
    issues.set(stage || (message.startsWith('品类复盘') ? 'category' : 'own'), message);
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
