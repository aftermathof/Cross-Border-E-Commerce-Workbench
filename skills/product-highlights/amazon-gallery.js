// Runs in the product page. ImageBlockATF describes the whole gallery, including
// photos hidden behind the last thumbnail. Each slot can have several asset IDs.
export async function readAmazonGallery(expectedAsin) {
  const asin = document.querySelector('input#ASIN')?.value || expectedAsin;
  if (!asin || asin !== expectedAsin) return {images:[], note:'图库规格与目标 ASIN 不符'};
  const source = (...urls) => urls.find(url => typeof url === 'string' &&
    /^https:\/\/(?:[\w-]+\.)*(?:media-amazon|(?:ssl-)?images-amazon)\.com\/(?:[^?#]*\/)?images\/I\//i.test(url));
  const excluded = new Set();
  const poster = url => {
    if (typeof url === 'string' && /^https?:\/\//iu.test(url)) excluded.add(url);
  };
  const videoMarker = 'video,[poster],.videoThumbnail,.videoBlockIngress,.videoBlock,.vse-player,' +
    '[data-media-type="video" i],[data-type="video" i],img[alt="Product Video" i]';
  const isVideoSlot = el => Boolean(el && (el.matches(videoMarker) || el.querySelector(videoMarker)));
  const gallerySlots = document.querySelectorAll('#altImages li, #main-image-container li');
  for (const el of gallerySlots) {
    if (!isVideoSlot(el)) continue;
    for (const img of el.querySelectorAll('img'))
      [img.getAttribute('data-old-hires'),img.dataset.src,img.currentSrc,img.src].forEach(poster);
    for (const player of el.querySelectorAll('video[poster]')) poster(player.poster);
  }
  const result = (images,note) => ({images:images.filter(url=>!excluded.has(url)),note,
    ...(excluded.size ? {excluded:[...excluded]} : {})});
  const loader = window.P?.when?.('ImageBlockATF');
  const block = loader && await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 2500);
    loader.execute(data => { clearTimeout(timer); resolve(data); });
  });
  const slots = block?.colorImages?.initial;
  if (block?.asin === asin && Array.isArray(slots) && slots.length) {
    const photos = slots.filter(slot => {
      if (!slot) return false;
      const video = slot.isVideo===true || slot.isVideo===1 || slot.isVideo==='true' || slot.videoUrl ||
        /video|360view|spinview/iu.test([slot.mediaType,slot.type,slot.variant].join(' '));
      if (video) [slot.poster,slot.thumb,slot.lowRes,slot.large,slot.hiRes,...Object.keys(slot.main || {})].forEach(poster);
      return !video;
    });
    if (!photos.length) return result([],'当前规格的完整图库没有静态图');
    const images = photos.map(slot => {
      const sizes = Object.entries(slot.main || {}).sort(([,a],[,b]) => b[0]*b[1] - a[0]*a[1]);
      return source(slot.hiRes, ...sizes.map(([url]) => url), slot.large, slot.thumb);
    });
    if (images.some(Boolean)) return result(images.filter(Boolean),images.every(Boolean) ? '' : '完整图库有图片缺少可用地址');
  }

  // Associate the hero and each thumbnail by its gallery position, even when
  // Amazon serves the thumbnail under a different asset ID.
  const byPosition = new Map();
  const urlOf = img => source(img?.getAttribute('data-old-hires'),img?.dataset.src,img?.currentSrc,img?.src);
  const add = (position, img) => {
    const url = urlOf(img);
    if (url && !byPosition.has(position)) byPosition.set(position,url);
  };
  const hero=document.querySelector('#landingImage');
  if (!isVideoSlot(hero?.closest('li') || hero)) add(0,hero);
  for (const selector of ['#main-image-container li.image.item','#altImages li.imageThumbnail']) {
    const items = [...document.querySelectorAll(selector)].filter(el => el.querySelector('img') && !el.matches('.template,.swatchHoverExp'));
    for (const [index,el] of items.entries()) {
      if (isVideoSlot(el)) continue;
      const number = el.className.match(/\bitemNo(\d+)\b/);
      add(number ? Number(number[1]) : index,el.querySelector('img'));
    }
  }
  return result([...byPosition].sort(([a],[b]) => a-b).map(([,url]) => url),'已读取可见图库，完整张数及尾图待核实');
}
