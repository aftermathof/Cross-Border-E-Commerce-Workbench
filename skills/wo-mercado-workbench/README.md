# 工作台业务导航

运行工作台见[启动说明](../../README.md)。从[业务入口](SKILL.md)按页面动作选择技能。要追查某个结果，先找到[保存它的工作表](references/decision-guide.md)，再按当时的批次、文案版本和引用查证。

工作台通过[工作流脚本](../workflow/run.js)提交动作。在项目根目录运行 `node skills/wo-mercado-workbench/scripts/check-packages.js`，可检查各包的入口、参考及模板目录，以及 README 和 SKILL 文件中的本地链接。
