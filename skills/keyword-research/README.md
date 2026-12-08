# 市场关键词调研

从目标市场收集买家用语。逐词记录中文释义、词层、搜索意图、适用依据和出处。用户确认采用的词组进入标题候选池。

[调研步骤](SKILL.md)说明何时采集、何时由用户确认。[分类与取证](references/decision-guide.md)区分当地原词与组合词，[字段示例](templates/example.tsv)展示来源编号和本品事实编号。

[美客多采集器](scripts/mercadolibre.js)读取商品与站内联想，[Amazon 采集器](scripts/amazon.js)查美国站同类商品。[提词脚本](scripts/terms.js)整理和校验候选词。[工作流](../wo-mercado-workbench/scripts/run.js)写入「关键词提取」，用户可修改并确认。若缺少有出处的当地用词，先补采目标站联想或同类商品标题。从项目根目录运行 `node --test test/keyword-extraction.test.js test/suggestion-fallback.test.js` 可核对来源、归并及回退。
