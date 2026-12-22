// One locomotive drawing for the map, the panel and the followed train: the colour is the category,
// a yellow badge means late.
import { TYPES } from './trainTypes.js';
const SIZE = 32;

function iconUrl(type, late) {
  const body = TYPES[type].colour;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE * 2}" height="${SIZE * 2}" viewBox="0 0 32 32">
    <path d="m11 24-4 6m14-6 4 6M9 27.5h14" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
    <path d="m11 24-4 6m14-6 4 6M9 27.5h14" stroke="${body}" stroke-width="2" stroke-linecap="round"/>
    <path d="M12 2h8a6 6 0 0 1 6 6v13a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4V8a6 6 0 0 1 6-6Z" fill="${body}" stroke="#fff" stroke-width="2"/>
    <path d="M11 8h10a1.5 1.5 0 0 1 1.5 1.5V14a1.5 1.5 0 0 1-1.5 1.5H11A1.5 1.5 0 0 1 9.5 14V9.5A1.5 1.5 0 0 1 11 8Z" fill="#fff"/>
    <circle cx="11.5" cy="20" r="1.9" fill="#fff"/><circle cx="20.5" cy="20" r="1.9" fill="#fff"/>
    ${late ? '<circle cx="25" cy="7" r="6" fill="#ffd21f" stroke="#17191c" stroke-width="1.5"/><path d="M25 3.8v3.4l2 1.4" fill="none" stroke="#17191c" stroke-width="1.6"/>' : ''}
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
