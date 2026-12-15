// Only explicit H/V combinations in the selected reference define the target.
export function planeModes(category, observation='') {
  if(category!=='产品对比') return [];
  const modes=observation.toUpperCase().replaceAll('＋','+').match(/(?<![A-Z+])[HV](?:\s*\+\s*[HV])+(?![A-Z+])/g)||[];
  return [...new Set(modes.map(s=>s.replace(/\s/g,'')))];
}
export function planeGuide(modes) {
  if(!modes.length) return '';
  return '组合区逐格按主参考顺序对照 '+modes.join('、')+'。H 是一张水平面，两个 H 必须上下分离且平行。V 是一张竖面，两个 V 的地面交迹成直角，两个竖面沿竖直轴相交。房间示意图中，先固定房间，再从房间的三个基准面平移得到光面。七窗统一用正交轴测投影，镜头沿房间两条水平轴的角平分线斜俯视，俯角 28°，画面竖直方向与墙角竖棱平行。两堵墙的墙脚线分别定义两个斜向，整个场景只用这两个斜向和竖直方向。每个水平面都是地板整体竖直平移的完整菱形，四个顶点为后墙角、左右等高端点和朝向观众的前角。前角与后角分处设备两侧。叠加竖面时保留水平面前半片和后半片，四边斜率、长短对角线比例及高低层位置与纯水平窗一致。缺前角、只有后半个三角、扁成窄条均不通过。水平面是地板沿竖直方向平移到出光高度的副本，四边分别平行于地板对应边。第一竖面从左墙平移到仪器，第二竖面从右墙平移到仪器，各自上下边与对应墙脚线平行，两侧边与墙角竖棱平行。两条地面交迹分别平行于两条墙脚线，在三维空间正交，图上随轴测投影形成斜交。光面裁切于同一房间边界，接缝准确相接。各窗只切换光面，房间、相机、机身和出光位置不动。双竖面必须相互贯穿。公共竖轴穿过两张完整矩形的内部，不能作为边框。每张面沿自己的方向越过中心继续延伸到对侧边界。上下截面均为完整 X，四条外竖边分开可见，四个方向都有连续面内填色。机身遮挡处检查机顶上方的四臂。固定相机和机位，逐层叠加，前后半面连续，不能用换视角代替增加光面。核对本品资料是否明确支持各组合，16 条线或全向 360° 单独不能证明这些模式。';
}
export function planeSchema(schema,modes) {
  if(!modes.length) return schema;
  const fields={horizontal:'integer',vertical:'integer',arms:'integer',fullHorizontal:'integer',geometryOK:'boolean',labelOK:'boolean',visible:'string'};
  return {...schema,required:[...schema.required,'planes'],properties:{...schema.properties,
    planes:{type:'array',items:{type:'object',additionalProperties:false,
      required:Object.keys(fields),properties:Object.fromEntries(Object.entries(fields).map(([k,type])=>[k,{type}]))}}}};
}
export function planeAudit(modes) {
  return modes.length ? planeGuide(modes)+' 只核对画面与参考图的对应关系。planes 按组合区从左到右逐格填写，先忽略文字数实际可见的独立水平面 horizontal 和竖面 vertical，提示词阶段只数该格明确要求的面。fullHorizontal 只数前后半面齐全、与地板同向同形的完整水平面，三角形和扁条不算。arms 只数机顶上方从公共轴实际向外延伸的竖面分支，双竖面应为四臂，折角只有两臂。visible 具体描述高度、方向和交线。geometryOK 逐格核对水平面边与地板对应边、竖面底边与各自墙脚线、竖边与墙角竖棱是否同向。visible 写出比对结果。轴测图中任一方向偏斜、悬空错接，或遮挡填色不符都判 false。labelOK 核对标注和画面。不要把预期数量照填为实际数量。' : '';
}
export function planeErrors(result,modes) {
  if(!modes.length) return [];
  if(!Array.isArray(result?.planes)) throw Error('审核员未提交逐格光面记录。');
  const errors=[];
  if(result.planes.length!==modes.length) errors.push('组合区应有 '+modes.length+' 格，实际记录 '+result.planes.length+' 格');
  modes.forEach((mode,i)=>{
    const row=result.planes[i];
    const h=mode.split('H').length-1,v=mode.split('V').length-1;
    if(h && row?.fullHorizontal!==h) errors.push('第 '+(i+1)+' 格应有 '+h+' 张与地板同形的完整水平面，检查前后角和四条边');
    if(v===2 && row?.arms!==4) errors.push('第 '+(i+1)+' 格双竖面未证实四向贯穿，须补足交轴两侧的四个分支');
    if(row && (row.horizontal!==h||row.vertical!==v||row.geometryOK!==true||row.labelOK!==true||!row.visible?.trim()))
      errors.push('第 '+(i+1)+' 格 '+mode+' 应为 '+h+' 横面 '+v+' 竖面，实际 '+row.horizontal+' 横面 '+row.vertical+' 竖面。核对几何与标注。'+(row.visible||''));
  });
  return errors;
}
