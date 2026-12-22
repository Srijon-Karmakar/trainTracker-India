// Railway lines taken from the street map's own tiles, so trains can run along real track between
// reports without asking the train data service for anything more. Distances are in metres.
const CELL = 1000;
const JOIN = 45; // tiles cut and simplify lines, so ends that belong together don't quite meet

const angle = (ax, ay, bx, by) => (ax * bx + ay * by) / ((Math.hypot(ax, ay) * Math.hypot(bx, by)) || 1); // cosine

export class Rails {
  constructor(lines, lat) {
    this.kx = 111_320 * Math.cos(lat * Math.PI / 180);
    this.ky = 110_570;
    this.lines = lines.map((line) => line.map(([lng, y]) => [lng * this.kx, y * this.ky]));
    this.cells = new Map();
    this.lines.forEach((line, l) => {
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        for (let x = Math.floor(Math.min(a[0], b[0]) / CELL); x <= Math.floor(Math.max(a[0], b[0]) / CELL); x++) {
          for (let y = Math.floor(Math.min(a[1], b[1]) / CELL); y <= Math.floor(Math.max(a[1], b[1]) / CELL); y++) {
            const key = `${x},${y}`;
            if (!this.cells.has(key)) this.cells.set(key, []);
            this.cells.get(key).push([l, i]);
          }
        }
      }
    });
  }

  // Best piece of track within reach that runs roughly along (dx, dy).
  #find([x, y], dx, dy, reach, minCos, skip) {
    let best = null;
    const r = Math.ceil(reach / CELL);
    for (let cx = Math.floor(x / CELL) - r; cx <= Math.floor(x / CELL) + r; cx++) {
      for (let cy = Math.floor(y / CELL) - r; cy <= Math.floor(y / CELL) + r; cy++) {
        for (const [l, i] of this.cells.get(`${cx},${cy}`) ?? []) {
          if (skip?.has(l)) continue;
          const a = this.lines[l][i - 1], b = this.lines[l][i];
          const sx = b[0] - a[0], sy = b[1] - a[1];
          const cos = angle(sx, sy, dx, dy);
          if (Math.abs(cos) < minCos) continue;
          const f = Math.min(1, Math.max(0, ((x - a[0]) * sx + (y - a[1]) * sy) / (sx * sx + sy * sy || 1)));
          const at = [a[0] + sx * f, a[1] + sy * f];
          const away = Math.hypot(at[0] - x, at[1] - y);
          if (away > reach) continue;
          const step = cos > 0 ? 1 : -1;
          // An overlapping piece that stops right here leads nowhere.
          const end = step > 0 ? this.lines[l].at(-1) : this.lines[l][0];
          if (skip && Math.hypot(end[0] - at[0], end[1] - at[1]) < 5) continue;
          const score = away + (1 - Math.abs(cos)) * reach;
          if (!best || score < best.score) best = { l, i, step, at, score };
        }
      }
    }
    return best;
  }

  #walk(start, length) {
    const points = [start.at];
    const used = new Set();
    let { l, i, step } = start, done = 0;
    const [from, to] = [this.lines[l][i - 1], this.lines[l][i]];
    let dir = [(to[0] - from[0]) * step, (to[1] - from[1]) * step]; // a train may stand at the very end of a piece
    while (done < length) {
      used.add(l);
      const line = this.lines[l];
      for (let n = step > 0 ? i : i - 1; n >= 0 && n < line.length && done < length; n += step) {
        const from = points.at(-1), hop = Math.hypot(line[n][0] - from[0], line[n][1] - from[1]);
        if (hop < 0.5) continue;
        dir = [line[n][0] - from[0], line[n][1] - from[1]];
        points.push(line[n]);
        done += hop;
      }
      if (done >= length) break;
      const next = this.#find(points.at(-1), ...dir, JOIN, 0.8, used);
      if (!next) return { points, whole: false };
      ({ l, i, step } = next);
    }
    return { points, whole: true };
  }

  // The track around a train: `behind` metres back, `ahead` metres on. Same shape as a route track (km),
  // with `start` the train's own place on it. Null when no line runs that way nearby.
  path([lng, lat], bearing, behind, ahead) {
    const s = Math.sin(bearing * Math.PI / 180), c = Math.cos(bearing * Math.PI / 180);
    const start = this.#find([lng * this.kx, lat * this.ky], s, c, 700, 0.5);
    if (!start) return null;
    const front = this.#walk(start, ahead);
    const back = this.#walk({ ...start, step: -start.step }, behind);
    const points = [...back.points.slice(1).reverse(), ...front.points];
    const along = [0];
    for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]) / 1000);
    if (points.length < 2) return null;
    return { coords: points.map(([x, y]) => [x / this.kx, y / this.ky]), along, start: along[back.points.length - 1], whole: front.whole };
  }
}

export function railsInView(map) {
  if (!map.getSource('openmaptiles')) return null;
  const features = map.querySourceFeatures('openmaptiles', {
    sourceLayer: 'transportation', filter: ['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']]],
  });
  const lines = features.flatMap(({ geometry: g }) => (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []));
  return lines.length ? new Rails(lines, map.getCenter().lat) : null;
}
