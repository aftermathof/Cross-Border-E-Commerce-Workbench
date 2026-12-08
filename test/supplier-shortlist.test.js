import test from 'node:test';
import assert from 'node:assert/strict';
import { asksForTestConditions, supplierShortlist } from '../skills/competitor-analysis/scripts/supplier-shortlist.js';

test('已给数值的达标条件留在比较中，实际续航和安装尺寸可以追问',()=>{
  assert.ok(asksForTestConditions('光照','标称 30 m 是在什么光照条件下测得的？'));
  assert.ok(asksForTestConditions('精度','标注的 2 mm 精度是在相距多少米时测得的？'));
  assert.ok(!asksForTestConditions('续航','一组满电电池通常能用几小时？'));
  assert.ok(!asksForTestConditions('安装','安装孔之间的距离是多少毫米？'));
});

test('跨商品和社媒合并一题，旧的测试问题退役，保留原先的回复和关联',async()=>{
  const rows = ['一','二'].map((name,i)=>({id:name,batch:'b',dimension:'供电',
    scene:'连续施工',peerQuote:'battery lasts 8 hours',链接:'https://example.com/'+i,questionId:'old'}));
  rows[0].questionIds=['old','answered'];
  const book = {project:{batch:'b',name:'水平仪'},sheets:{竞品分析:rows,本品资料:[
    {id:'old',batch:'b',field:'测试距离',supplierQuestion:'在哪测得？',confirmed:false},
    {id:'answered',batch:'b',field:'电池数量',supplierQuestion:'有几块电池？',value:'2',confirmed:true,supplementQuestion:true}
  ]}};
  const social={scenes:[{platform:'Reddit',url:'https://www.reddit.com/r/tools/comments/abc',scene:'全天施工',quote:'all day'}]};
  const item={field:'单次续航',supplierQuestion:'满电后通常能用几小时？',decisionImpact:'判断全天施工是否需要备用电池。',
    comparisonKeys:['C1','C2'],socialKeys:['S1']};
  const r=await supplierShortlist(book,rows,social,{ask:async()=>({questions:[item,{...item,field:'精度的测试距离',supplierQuestion:'在什么距离测得？'}]})});
  assert.deepEqual(r.retired,[{id:'old',superseded:true}]);
  assert.equal(r.selected.length,1);
  assert.match(r.selected[0].evidence,/Reddit.*all day/u);
  assert.deepEqual(r.analysis.map(row=>row.questionIds),[['answered',r.selected[0].id],[r.selected[0].id]]);
  assert.equal(r.analysis[0].question,item.supplierQuestion);
  await assert.rejects(supplierShortlist(book,rows,social,{ask:async()=>({questions:[{...item,socialKeys:['S9']}]})}),/不存在的场景编号/u);
});
