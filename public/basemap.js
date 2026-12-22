// Satellite imagery under the street map's own place names and borders, with a switch between the two.
import { icon } from './icons.js';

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

  // MapLibre control interface: map style, tilt reset and zoom.
  onAdd(map) {
    this.element = document.createElement('div');
    this.element.className = 'maplibregl-ctrl controls';
    const add = (name, label, act) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', label);
      button.title = label;
      button.append(icon(name));
      button.onclick = () => act(button);
      this.element.append(button);
      return button;
    };
    const style = add('map', 'Switch to street map', (button) => {
      if (!map.getLayer('satellite')) return; // style still loading
      this.show(!this.#satellite);
      button.replaceChildren(icon(this.#satellite ? 'map' : 'satellite'));
      button.title = this.#satellite ? 'Switch to street map' : 'Switch to satellite';
      button.setAttribute('aria-label', button.title);
    });
    style.dataset.keepsRide = '';
    const compass = add('compass', 'Face north, look straight down', () => map.easeTo({ bearing: 0, pitch: 0 }));
    const turn = () => {
      compass.hidden = Math.abs(map.getBearing()) < 1 && map.getPitch() < 1;
      compass.firstChild.style.transform = `rotate(${-map.getBearing()}deg)`;
    };
    map.on('move', turn);
    turn();
    add('plus', 'Zoom in', () => map.zoomIn()).className = 'zoom';
    add('minus', 'Zoom out', () => map.zoomOut()).className = 'zoom';
    return this.element;
  }

  onRemove() { this.element.remove(); }
}
