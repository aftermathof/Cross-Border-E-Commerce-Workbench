# 品类案例库

第二步从竞品详情逐件确认入库。第七步从当前项目读取品类、折后价、币种和三栏确认稿，商品链接可选填。首次提交创建商品页，改稿确认后再次提交可更新同一本品。品类工作簿放在 `案例库/巴西/` 或 `案例库/墨西哥/`。

从工作台点「打开品类资源库」核对商品页。「迭代方法论」保存在库本品各栏目的复盘，「写作规则」保存有多件商品原文支持的品类写法。项目 Excel 保存原始调研、确认稿、修改意见和入库回执。

| 维护入口 | 职责 |
| --- | --- |
| [业务步骤](SKILL.md) | 查询、归档、引用与复盘的输入、产出和重试方式 |
| [判断方法](references/decision-guide.md)和[示例](templates/example.tsv) | 判断能借鉴的写法、使用条件和原文出处 |
| [工作流](../workflow/case-actions.js) | 从项目回读确认稿，先写品类库再记项目回执 |
| [案例接口](../../lib/case-library.js)和[工作簿脚本](workbook.py) | 校验商品身份、查询、选取、归档和移除 |
| [复盘脚本](category-review.js) | 按栏目核对版本和引用原文 |

在项目根目录运行 `node --test test/case-library.test.js test/category-review.test.js test/own-listing-review.test.js`。这些测试使用隔离数据。
