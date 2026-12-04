import test from 'node:test';
import assert from 'node:assert/strict';
import { productSections, stepUpdatedAt } from '../public/js/project-details.js';

test('标题修改与确认只更新第三步，进入下一步或标记复核不改其他步骤时间', () => {
  const entries = ['项目信息', '关键词:a', '标题:current', '卖点提取:s1', '五点:current', '详细描述:current'].map((reference, i) => ({
    reference, time: '2026-11-30T10:00:0' + i + '+08:00'
  }));
  const times = () => Array.from({length: 7}, (_, step) => stepUpdatedAt(entries, step));
  const previous = times();
  entries.push({reference: '标题:current', time: '2026-11-30T10:11:00+08:00'},
    {reference: '阶段:title', after: {status: 'confirmed'}, time: '2026-11-30T10:12:00+08:00'},
    {reference: '项目信息:flow', after: 'selling', time: '2026-11-30T10:12:00+08:00'},
    {reference: '阶段:selling', after: {status:'review'}, time: '2026-11-30T10:12:00+08:00'});
  const expected = [...previous];
  expected[2] = '2026-11-30 10:12:00';
  assert.deepEqual(times(), expected);
  entries.push({reference:'案例引用:own1', after:{kind:'own',status:'已入库'}, time:'2026-11-30T11:00:00+08:00'});
  expected[6] = '2026-11-30 11:00:00';
  assert.deepEqual(times(), expected);
  assert.equal(stepUpdatedAt([], 3), '暂无更新记录');
});

test('产品分组兼容自由文本和补充字段，保留限定措辞并隐藏空分组', () => {
  const groups = Object.fromEntries(productSections('吹风机', [
    {field: '本品资料', value: '1600 W，该页面可选 220 V，无刷电机。\n来源：https://example.com/item?id=1'},
    {field: '功能', value: '可拆滤网'},
    {field: '用途', evidence: '待用户提供'},
    {field: '配件', value: ' '}
  ]));
  assert.deepEqual(groups['产品参数'], ['1600 W','该页面可选 220 V']);
  assert.deepEqual(groups['功能与技术'], ['无刷电机。','功能：可拆滤网']);
  assert.ok(groups['资料来源'][0].includes('https://example.com/item?id=1'));
  assert.equal(groups['用途与场景'], undefined);
  assert.equal(groups['配件与包装'], undefined);
});
