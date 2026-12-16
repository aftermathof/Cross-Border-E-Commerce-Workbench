export const imageCategories = ['主图', '产品展示', '产品对比', '用户体验'];

// One slot references at most 2 carefully chosen images: index 0 = primary, index 1 = secondary.
export const MAX_SLOT_REFERENCES = 2;

// The four coarse classes and what each one actually looks like in a gallery.
export const categoryGuide = {
  '主图': '每个商品原图库的第 1 张，固定为主图，不交给模型判断。',
  '产品展示': '展示商品本身：所有物品与配件在同一画面里的整体摆放陈列，或某个部位的细节放大特写。画面是单一主体（可带圆角/圆形放大窗），用来把东西看清楚。',
  '产品对比': '必须存在画面分割的多小图（左右/上下/多格/分栏），用它对照两方：使用前后、不同工况、不同配置或同指标两组数值。没有分割对照的整幅画面不属于本类。',
  '用户体验': '出现人物或人体局部（手、手臂、腿脚）在真实场景中实际使用商品，或清楚展示真实使用场景本身。'
};

// Nine fixed slots. The category here is the preset; unstarted slots always use it.
export const slotBlueprint = [
  { index: 1, title: '主图', category: '主图',
    summary: '货架主图：完整展示主机与全部随售配件及核心卖点，仅首图在合适角落放一次可核实本品 Logo' },
  { index: 2, title: '对比图', category: '产品对比',
    summary: '对比图：以分割多小图并列呈现有本品依据的使用前后效果、参数差异或不同工况/配置对照' },
  { index: 3, title: '产品细节展示', category: '产品展示',
    summary: '产品细节展示：聚焦外观做工、材质肌理、按键/接口/关键结构，用局部放大特写把细节看清' },
  { index: 4, title: '卖点展示', category: '产品展示',
    summary: '卖点展示：围绕第 1 个最具选购影响力的核心卖点，用可见动作或结果讲清解决的问题' },
  { index: 5, title: '另一个卖点展示', category: '产品展示',
    summary: '另一个卖点展示：围绕与第 4 张独立不重复的第 2 个核心卖点，展示清晰证据与效果' },
  { index: 6, title: '完整的产品和配件介绍', category: '产品展示',
    summary: '完整的产品和配件介绍：所有物品与配件整体摆放，逐件标注配件文字并配细节放大引出支线' },
  { index: 7, title: '场景展示', category: '用户体验',
    summary: '场景展示：展示真实应用场景，可采用多小图组合呈现多个不同用途与环境' },
  { index: 8, title: '模特使用体验', category: '用户体验',
    summary: '模特使用体验：真实模特演示上手操作、握持尺度、使用姿势与直观体验结果' },
  { index: 9, title: '完整的参数展示', category: '产品展示',
    summary: '完整的参数展示：集中列出已确认的品牌、核心规格参数与单位、使用注意事项等' }
];

export const categoryPurpose = {
  '主图':'首图完整同框展示主机与全部随售配件（逐件齐全、不漏件）及一个可见卖点，争取货架点击。主图无宣传叠字，背景按主体辨识度和卖点选择，白底可选。',
  '产品展示':'聚焦产品外观细节、核心卖点、完整产品与配件标注介绍或完整参数规格展示，让买家从真实部件、动作或结果看懂。',
  '产品对比':'比较一个有证据的属性。比较对象、状态和两边条件须有依据。同一属性的不同场景、说法、数值、测试方法和视觉设计仍属于同一个维度。',
  '用户体验':'展示商品在真实多场景中的应用（可采用多小图组合）或真实模特上手使用体验，画面动作与结果真实可信。'
};

export const isCustomSlot = index => Number.isSafeInteger(index) && index > slotBlueprint.length;

export function slotPreset(index, category) {
  if (isCustomSlot(index)) return {index, category:'产品展示', title:'自由创作',
    summary:'无需参考图。写下想要的画面，优化提示词会补全背景、构图和光线等细节。'};
  const preset = slotBlueprint.find(item => item.index === index) || slotBlueprint[0];
  if (!category || preset.category === category || !Object.hasOwn(categoryPurpose, category)) return preset;
  return {index, category, title:category, summary:categoryPurpose[category]};
}

export const designRefModes = [
  {value:'all_selected', label:'全部选中直传（至多 2 张）'},
  {value:'primary_only', label:'仅主参考直传'},
  {value:'text_blueprint', label:'仅文字蓝图（仅传本品实拍）'}
];

export const photoRoleLabels = {
  main_front:'主机正面',
  main_side:'主机侧面',
  main_top:'主机俯视',
  main_back:'主机背面',
  accessory_single:'关键配件单拍',
  kit_overview:'全套清单图',
  detail_macro:'局部细节/接口特写',
  brand_logo:'独立品牌 Logo'
};

export const photoRoles = Object.keys(photoRoleLabels);
export const mainUnitRoles = ['main_front','main_side','main_top','main_back'];

export function defaultSlotCategory(index) {
  return slotPreset(index).category;
}

export function referenceCategory(category) {
  if (imageCategories.includes(category)) return category;
  if (category === '产品对比图') return '产品对比';
  if (category === '模拟用户实际使用体验') return '用户体验';
  return '';
}

export function slotCategory(category, index) {
  if (index === 1) return '主图';
  if (category === '主图与产品展示' || category === '主图') return defaultSlotCategory(index);
  return referenceCategory(category) || defaultSlotCategory(index);
}

export const isLibraryReference = ref => Boolean(ref.archive || ref.archived || ref.libraryOnly);

// Stable gallery order only: library images first, then original gallery order.
export function orderReferences(refs, selectedIds = new Set()) {
  const seen = new Set();
  const keysOf = ref => [ref.id, ref.url, ref.archive?.sha256 || ref.archiveDigest].filter(Boolean);
  for (const ref of refs) {
    if (selectedIds.has(ref.id)) for (const key of keysOf(ref)) seen.add(key);
  }
  return [...refs]
    .sort((a, b) => {
      const lib = Number(isLibraryReference(b)) - Number(isLibraryReference(a));
      if (lib) return lib;
      return (a.galleryPosition || 0) - (b.galleryPosition || 0);
    })
    .filter(ref => {
      if (selectedIds.has(ref.id)) return true;
      const keys = keysOf(ref);
      if (keys.some(key => seen.has(key))) return false;
      for (const key of keys) seen.add(key);
      return true;
    });
}

// Resolve a slot's stored id list into the 1–2 real references, preserving user order.
export function slotReferences(slot = {}, refs = []) {
  const byId = new Map(refs.map(ref => [ref.id, ref]));
  const ids = Array.isArray(slot.selectedRefs) ? slot.selectedRefs : [];
  return ids.slice(0, MAX_SLOT_REFERENCES).map(id => byId.get(id)).filter(Boolean);
}

// Images already claimed by other slots. Each reference belongs to exactly one slot.
export function refsClaimedByOthers(slots = [], index) {
  const claimed = new Set();
  for (const slot of slots) {
    if (!slot || slot.index === index) continue;
    for (const id of slot.selectedRefs || []) claimed.add(id);
  }
  return claimed;
}

export function resolvePhotoRole(photoName, ownPhotoMeta = {}) {
  const raw = ownPhotoMeta?.[photoName]?.role ?? (typeof ownPhotoMeta?.[photoName] === 'string' ? ownPhotoMeta[photoName] : '');
  if (photoRoles.includes(raw)) return raw;
  return '';
}

export function detectLimitedViewpoints(ownPhotos = [], ownPhotoMeta = {}) {
  if (!ownPhotos.length) return false;
  const hasExplicitRoles = ownPhotos.some(name => Boolean(resolvePhotoRole(name, ownPhotoMeta)));
  if (!hasExplicitRoles) return ownPhotos.length <= 1;
  const mainViews = ownPhotos.filter(name => mainUnitRoles.includes(resolvePhotoRole(name, ownPhotoMeta)));
  return mainViews.length <= 1;
}

export function filterOwnPhotosForSlot(ownPhotos = [], ownPhotoMeta = {}, slot = {}) {
  if (!ownPhotos.length) return {selected:[], excluded:[], limitedViewpoints:false};
  const index = slot?.index ?? 1;
  const isCover = index === 1;
  const textHint = [slot?.topic, slot?.evidence, slot?.prompt].filter(Boolean).join(' ');
  const wantsKit = isCover || (index === 6 && (!slot.category || slot.category === '产品展示')) ||
    /全家福|配件清单|配件介绍|开箱|随售配件|全套配置/u.test(textHint);
  const explicitSelection = Array.isArray(slot?.selectedOwnPhotos) && slot.selectedOwnPhotos.length ? new Set(slot.selectedOwnPhotos) : null;

  const selected = [];
  const excluded = [];
  for (const name of ownPhotos) {
    const role = resolvePhotoRole(name, ownPhotoMeta);
    if (!isCover && role === 'brand_logo') {
      excluded.push({name, role, reason:'副图自动排除独立 Logo'});
      continue;
    }
    if (!wantsKit && role === 'kit_overview') {
      excluded.push({name, role, reason:'非清单图位自动排除全套清单图'});
      continue;
    }
    if (explicitSelection && !explicitSelection.has(name)) {
      excluded.push({name, role, reason:'当前图位未勾选'});
      continue;
    }
    selected.push({name, role});
  }

  const selectedNames = selected.map(item => item.name);
  return {
    selected: selectedNames,
    selectedRoles: selected.map(item => item.role),
    excluded,
    limitedViewpoints: detectLimitedViewpoints(selectedNames, ownPhotoMeta)
  };
}
