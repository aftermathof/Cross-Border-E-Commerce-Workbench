const amazonCdn = /(?:^|\.)(?:media-amazon|(?:ssl-)?images-amazon)\.com$/i;
const mercadoCdn = /(?:^|\.)mlstatic\.com$/i;

export function galleryImagePlatform(url) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
  if (mercadoCdn.test(url.hostname)) return 'mercadolibre';
  if (amazonCdn.test(url.hostname)) return 'amazon-us';
  return '';
}

function imageKey(value) {
  const url = new URL(value);
  if (amazonCdn.test(url.hostname)) {
    const asset = url.pathname.match(/\/images\/I\/([^/._]+)(?:\.(?:_[^/]+_|[^/]*PKplay-button[^/]*))?\.(?:jpe?g|png|webp|avif)$/i);
    if (asset) return 'amazon:' + asset[1];
  }
  if (mercadoCdn.test(url.hostname)) {
    const asset = url.pathname.match(/(?:^|[_/])(\d+-ML[A-Z]\d+_\d{6})[-.]/i);
    if (asset) return 'mercado:' + asset[1];
  }
  return url.href;
}

function isVideoItem(item) {
  if (!item || typeof item !== 'object') return false;
  return item.isVideo===true || item.isVideo==='true' || [item.type,item.mediaType,item.media_type,item.mimeType,item.role,item.kind]
    .some(type=>/video|poster|视频/iu.test(type || '')) || Boolean(item.videoUrl || item.video_url);
}

export function staticImageUrl(item) {
  if (isVideoItem(item)) return '';
  const value = typeof item==='string' ? item : item?.source || item?.url || item?.src;
  if (typeof value!=='string' || !URL.canParse(value) || !/^https?:\/\//iu.test(value)) return '';
  const path = new URL(value).pathname;
  if (/PKplay-button|\.(?:mp4|mov|webm|m3u8|avi|m4v|mpd)$/iu.test(path) ||
      /\/(?:video(?:s|[-_](?:thumbnails?|covers?|posters?))?|videoplayback)\//iu.test(path)) return '';
  return value;
}

export function uniqueGalleryImages(items, excluded=[]) {
  const videos=items.filter(isVideoItem).flatMap(item=>[item.poster,item.thumbnail,item.thumb,item.url,item.src,item.source]);
  const overlays=items.filter(url=>typeof url==='string' && /PKplay-button/iu.test(url));
  const seen=new Set([...excluded,...videos,...overlays].filter(url=>typeof url==='string' && URL.canParse(url)).map(imageKey));
  return items.map(staticImageUrl).filter(url => {
    if (!url) return false;
    const key = imageKey(url);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
