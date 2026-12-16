import { listingNumberGuide } from '../../../lib/listing-numbers.js';

export async function translateDescription(source, {market}, ask, progress) {
  const zh = typeof source === 'string' ? source.replaceAll('\r\n','\n').trim() : '';
  if (!zh) throw Error('请填写详细描述的中文稿。');
  const language = {br:'巴西葡萄牙语（pt-BR）', mx:'墨西哥西班牙语（es-MX）'}[market];
  if (!language) throw Error('请核对项目的目标市场。');
  const paragraphs = zh.split(/\n\s*\n/u);
  const prompt = [
    '将中文详细描述逐段翻译为' + language + '。',
    '只翻译当前稿，不增删事实或段落，不替用户改稿。保留品牌、型号、数值、单位、使用条件、警示力度及段内换行。用当地买家自然的表达。',
    listingNumberGuide(market, {translation:true}),
    '只返回 JSON {"translations":["第一个段落的译文","第二个段落的译文"]}。每个输入段落对应一个纯文本译文，顺序不变，不返回中文。',
    JSON.stringify({paragraphs})
  ].join('\n');
  await progress('正在翻译详细描述 · ' + language);
  const {translations} = await ask(prompt) || {};
  if (!Array.isArray(translations) || translations.length !== paragraphs.length ||
      translations.some(part => typeof part !== 'string' || !part.trim())) {
    throw Error('模型未返回完整译文，中文稿已保留。');
  }
  return {zh, text:translations.join('\n\n')};
}
