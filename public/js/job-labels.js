export const stageLabels = { keywords: '关键词', title: '标题', selling: '候选卖点', points: '五点描述', description: '详细描述' };

export function jobLabel(action, stage, operation) {
  if (['caseArchiveCompetitor','caseArchiveOwn'].includes(action) && operation === 'remove')
    return '正在将'+(action === 'caseArchiveOwn' ? '本品' : '竞品')+(stage === 'bullets' ? '五点描述' : stageLabels[stage] || '栏目')+'出库';
  if (stage && ['caseArchiveOwn','caseArchiveCompetitor'].includes(action))
    return '正在保存'+(action === 'caseArchiveOwn' ? '本品' : '竞品')+(stage === 'bullets' ? '五点描述' : stageLabels[stage]);
  if (action === 'confirm') return '已提交' + (stageLabels[stage] || '内容') + '确认';
  if (action === 'write') return '已提交' + (stageLabels[stage] || '文案') + (stage === 'selling' ? '提取' : '生成');
  return ({
    create: '正在建立项目并准备调研', collect: '正在采集竞品资料',
    retry: '正在补采所选来源', skip: '正在用已保存的结果继续',
    translate: '正在补译竞品原文',
    importSupplierReplies: '正在导入并匹配供应商回复', discardSupplierReply: '正在移除此条导入回复',
    supply: '正在保存补充资料并查询关键词', refresh: '正在读入 Excel 修改',
    external: '正在保存采集条件', cases: '正在读取适用案例',
    libraryList: '正在读取品类库', caseRemove: '正在移除所选案例',
    caseArchiveCompetitor: '正在保存所选竞品', caseReviewOwn: '正在复盘本品入库定稿',
    caseArchiveOwn: '正在将本品写入品类库',
    trash: '正在将项目移入回收站'
  })[action] || '正在处理项目';
}
