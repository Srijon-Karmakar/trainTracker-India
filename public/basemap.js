// Satellite imagery under the street map's own place names and borders, with a switch between the two.
const STYLE = 'https://tiles.openfreemap.org/styles/positron';
const IMAGERY = {
  type: 'raster',
  tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
  tileSize: 256,
  maxzoom: 17,
  attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community',
};

const isBorder = (layer) => layer.type === 'line' && layer['source-layer'] === 'boundary';
const isLabel = (layer) => layer.type === 'symbol' && Boolean(layer.layout?.['text-field']);

// What each street-map layer looks like over imagery; null hides it.
function overImagery(layer) {
  if (isLabel(layer)) return { 'text-color': '#fff', 'text-halo-color': 'rgba(0,0,0,.75)', 'text-halo-width': 1.4, 'text-halo-blur': 0.4 };
  if (isBorder(layer)) return { 'line-color': 'rgba(255,255,255,.7)' };
  return null;
}

export class Basemap {
  #layers = [];
  #satellite = true;

  // Called before the map loads, so the street map never flashes up first.
  load(map) {
    this.map = map;
    map.setStyle(STYLE, { transformStyle: (_, style) => {
      this.#layers = style.layers;
      return {
        ...style,
        sources: { ...style.sources, satellite: IMAGERY },
        layers: [
          { id: 'satellite', type: 'raster', source: 'satellite' },
          ...style.layers.map((layer) => {
            const paint = overImagery(layer);
            return paint
              ? { ...layer, paint: { ...layer.paint, ...paint } }
              : { ...layer, layout: { ...layer.layout, visibility: 'none' } };
          }),
        ],
      };
    } });
  }

  show(satellite) {
    this.#satellite = satellite;
    this.map.setLayoutProperty('satellite', 'visibility', satellite ? 'visible' : 'none');
    for (const layer of this.#layers) {
      const paint = overImagery(layer);
      if (!paint) {
        this.map.setLayoutProperty(layer.id, 'visibility', satellite ? 'none' : layer.layout?.visibility ?? 'visible');
      } else {
        for (const [name, value] of Object.entries(paint)) this.map.setPaintProperty(layer.id, name, satellite ? value : layer.paint?.[name]);
      }
    }
  }

  // MapLibre control interface.
  onAdd() {
    this.element = document.createElement('div');
    this.element.className = 'maplibregl-ctrl basemap';
    this.element.setAttribute('role', 'group');
    this.element.setAttribute('aria-label', 'Map style');
    const buttons = [['Satellite', true], ['Map', false]].map(([text, satellite]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.setAttribute('aria-pressed', String(satellite === this.#satellite));
      button.onclick = () => {
        if (!this.map.getLayer('satellite')) return; // style still loading
        this.show(satellite);
        for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
      };
      return button;
    });
    this.element.append(...buttons);
    return this.element;
  }

  onRemove() { this.element.remove(); }
}
