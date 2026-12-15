import { createProject, commitProject } from '../../lib/project-workbook.js';

export function exampleTerm(term, overrides = {}) {
  return { term, zh: '吹风机', intent: '品类主体', fit: '可采用', layer: '核心',
    searchIntent: '寻找吹风用的机器',
    reason: '对应本品的产品类型', ...overrides };
}

export const exampleTitle={
  text:'Secador de cabelo 220 V para secar os fios depois do banho e ajustar o penteado no dia a dia, com controle da temperatura e da velocidade do ar para escolher a combinação de ajustes durante a secagem',
  zh:'220 V 吹风机，洗澡后吹干头发、日常整理发型，可按吹干过程选择温度和风速组合。',
  coverage:{product:'Secador de cabelo',parameter:'220 V',need:'secar os fios',scene:'depois do banho'},
  roles:[{term:'Secador de cabelo',zh:'吹风机'}]
};

export const exampleTitleMX = {
  text:'Secadora de cabello de 220 V para secar el pelo después del baño y peinarlo a diario, con ajustes de temperatura y velocidad del aire para elegir la combinación que necesitas al secar cada mechón',
  zh:'220 V 吹风机，洗澡后吹干头发、日常整理发型，根据发束的吹干进度选择温度和风速组合。'
};

export const examplePointsMX = {
  text:'Ajusta la temperatura\nSeca el cabello con cuidado\nLimpia la rejilla trasera\nPeina cada mechón\nGuarda el aparato después de usarlo',
  zh:'调节温度\n小心吹干头发\n清洁后网\n逐束整理头发\n用后收纳'
};

export const examplePoints = {
  text:'Ajuste a temperatura\nSeque os fios com cuidado\nLimpe a grade traseira\nModele uma mecha por vez\nGuarde o aparelho após o uso',
  zh:'调节温度\n小心吹干发丝\n清洁后网\n逐束整理头发\n用后收纳'
};

export const exampleDescription = {
  text: 'Este secador de cabelo foi pensado para acompanhar a rotina de quem precisa secar os fios e arrumar o penteado com calma. Comece retirando o excesso de água com uma toalha e organize o cabelo em mechas para direcionar o ar ao trecho que pretende secar. Selecione a temperatura e a velocidade de acordo com a etapa do preparo, considerando como os fios respondem durante o uso. Quando quiser trabalhar uma mecha por vez, use o bico concentrador para guiar o fluxo de ar até o ponto desejado. Antes de finalizar, confira se as áreas próximas às raízes e à nuca receberam atenção, principalmente quando você divide o cabelo em partes. Para dar o acabamento, experimente o botão de ar frio na mecha que está modelando e ajuste a posição conforme o resultado que procura. Após o uso, desligue o aparelho e espere que esfrie antes de guardá-lo. Use a alça para pendurá-lo onde houver espaço adequado. Para a manutenção, consulte as instruções do aparelho antes de retirar a grade traseira e limpar a entrada de ar. Reserve um local apropriado para guardar o secador e o bico juntos, assim as peças ficam disponíveis quando precisar repetir o preparo do penteado.',
  zh: '这款吹风机适合日常吹干头发和整理发型。先用毛巾吸去多余水分，再按发束分区。按吹整进度调节温度和风速，搭配集风嘴将气流集中在正在处理的发束上。整理时留意发根和后颈位置，用冷风完成定型。用完关机并待其冷却后再收纳。清洁后网前先参照说明书，平时可将吹风机和风嘴放在一起，方便下次使用。'
};

export const exampleDescriptionMX = {
  text: 'Antes de usar la secadora, retira el exceso de agua con una toalla y separa el cabello en secciones. De esa manera podrás dirigir el aire a la parte que quieres secar sin volver a mojar las zonas que ya terminaste. Elige los ajustes de acuerdo con el peinado que buscas y con la forma en que responde tu cabello. Empieza por la nuca si te resulta más cómodo y mueve la secadora a lo largo de cada mechón. Si utilizas una boquilla, colócala como indican las instrucciones del aparato y dirige el aire hacia donde necesitas trabajar. Para dar forma a las puntas, sujeta una sección con el cepillo y cambia la dirección del aire poco a poco. Revisa el resultado en el espejo antes de continuar con la siguiente sección. Cuando termines, apaga la secadora y deja que se enfríe antes de guardarla. Consulta las indicaciones del fabricante para saber cómo limpiar la entrada de aire y cómo retirar los accesorios que utilices. Guarda las piezas juntas en un lugar seco para tenerlas a la mano la próxima vez. Antes de comprar, comprueba en la ficha que el voltaje y los accesorios de la presentación elegida correspondan a los que necesitas para tu rutina.',
  zh: '先用毛巾擦去多余水分，将头发分区。根据发丝反应选用设置，逐束移动吹风机。需要吹嘴时按说明安装，整理完一束再处理下一束。用后关机并冷却，按说明清洁进气口，把配件一起放在干燥处。购买前核对电压和随附配件。'
};

export function exampleMapping(feature, proof) {
  return { needType: '痛点', painpoint: '选购时难以判断' + feature + '是否适用',
    userQuestion: '如何确认' + feature + '？', questionSource: '归纳问题', decisionStage: '规格',
    evidenceType: '数据', proof, keywords: [], imageModule: '规格说明图，标注' + proof };
}

export async function createProjectWithListing(options) {
  const book = await createProject(options);
  const checked = {status:'confirmed',inputs:[]};
  const row = (text,zh) => ({id:'current',text,zh});
  return commitProject(book.file,{expectedRevision:book.revision,
    stages:{keywords:checked,title:checked,selling:checked,points:checked,description:checked},
    append:{标题:[row(options.name,options.name)],五点:[row('Uso do produto','商品使用')],
      详细描述:[row('Informações do produto','商品介绍')]}});
}
