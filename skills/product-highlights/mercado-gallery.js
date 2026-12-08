// Executed inside the product page for both marketplace detail and BlueWhale price collection.
export function readMercadoImages() {
  const video = 'video,[poster],[data-media-type="video" i],[data-type="video" i],.clip-wrapper,.clip-wrapper__thumbnail,' +
    '.ui-pdp-gallery__figure__clip,.ui-pdp-video,.ui-pdp-video-player,[class*="video-player"],[class*="video-thumbnail"],' +
    'iframe[src*="youtube.com"],iframe[src*="youtu.be"],iframe[src*="vimeo.com"]';
  const urls = img => [img.dataset.zoom, img.getAttribute('data-old-hires'), img.dataset.src, img.currentSrc, img.src]
    .filter(url=>typeof url==='string' && /^https?:\/\//iu.test(url));
  const scope = '.ui-pdp-gallery, .ui-pdp-gallery__wrapper, .ui-pdp-gallery__figure, .ui-pdp-description';
  const excluded = new Set();
  for (const media of document.querySelectorAll('video[poster],[data-poster]')) {
    if (media.closest(scope)) excluded.add(media.poster || media.dataset.poster);
  }
  const figureSelector = 'figure, .ui-pdp-gallery__figure';
  function inVideoPosition(img) {
    if (img.closest(video)) return true;
    const figure = img.closest(figureSelector);
    if (figure && !figure.querySelector(figureSelector)) return Boolean(figure.querySelector(video));
    // Some layouts wrap the entire gallery. Only associate a separate thumbnail
    // with a video when its wrapper contains exactly one product figure.
    const wrapper = img.closest('.ui-pdp-gallery__wrapper');
    if (!wrapper || wrapper.querySelector('.ui-pdp-gallery__wrapper')) return false;
    const figures = wrapper.querySelectorAll(figureSelector);
    return figures.length===1 && Boolean(figures[0].matches(video) || figures[0].querySelector(video));
  }
  for (const img of document.querySelectorAll('.ui-pdp-gallery__wrapper img, .ui-pdp-gallery img, .ui-pdp-description img'))
    if (inVideoPosition(img)) urls(img).forEach(url=>excluded.add(url));
  const photos = selector => [...document.querySelectorAll(selector)].flatMap(img => {
    const sources = urls(img);
    if (inVideoPosition(img)) {
      for (const url of sources) excluded.add(url);
      return [];
    }
    return sources.slice(0,1);
  });
  const figures = photos('.ui-pdp-gallery__figure img, .ui-pdp-gallery__wrapper img.ui-pdp-gallery__figure__image');
  const main = photos(document.querySelector('.ui-pdp-gallery') ? '.ui-pdp-gallery img.ui-pdp-image' : 'img.ui-pdp-image');
  const detailImages = photos('.ui-pdp-description img');
  return {images:figures.length ? figures : main,detailImages,excluded:[...excluded].filter(Boolean)};
}
