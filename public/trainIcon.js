// One train badge for the map, the panel and the followed train: the colour is the category,
// a yellow clock means late.
import { PATHS } from './icons.js';
import { TYPES } from './trainTypes.js';
const SIZE = 32;

function iconUrl(type, late) {
  const body = TYPES[type].colour;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE * 2}" height="${SIZE * 2}" viewBox="0 0 32 32">
    <rect x="3" y="3" width="26" height="26" rx="7.8" fill="${body}" stroke="#fff" stroke-width="2"/>
    <svg x="7" y="7" width="18" height="18" viewBox="0 0 24 24" color="#fff">${PATHS.tram}</svg>
    ${late ? `<circle cx="25.5" cy="6.5" r="6.5" fill="#ffd21f"/><svg x="19.5" y="0.5" width="12" height="12" viewBox="0 0 24 24" color="#17191c">${PATHS.clock}</svg>` : ''}
  </svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function trainIcon(type, className) {
  const img = new Image();
  img.src = iconUrl(type, false);
  img.alt = '';
  img.className = className;
  return img;
}

export async function addTrainIcons(map) {
  await Promise.all(Object.keys(TYPES).flatMap((type) => [false, true].map(async (late) => {
    const img = new Image(SIZE * 2, SIZE * 2);
    img.src = iconUrl(type, late);
    await img.decode();
    map.addImage(`train-${type}${late ? '-late' : ''}`, img, { pixelRatio: 2 });
  })));
}
