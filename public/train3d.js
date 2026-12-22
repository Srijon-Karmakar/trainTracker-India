// 3D trains, drawn straight into the map's WebGL canvas. Models are toy-proportioned and never shrink
// below a readable size, so a train is far larger than life until you zoom right in.
import { pointAt } from './geo.js';
import { TYPES } from './trainTypes.js';

const RAD = Math.PI / 180;
const CAR = 14, STEP = 15; // model units: car length, and distance between car centres
const EARTH = 40_075_017;
const DARK = [0.09, 0.11, 0.14], LIGHT = [0.93, 0.94, 0.95], ROOF = [0.62, 0.65, 0.69], LAMP = [1, 0.93, 0.6];
const STREAMLINED = { vande: 5.5, premium: 2.6, express: 1.4, special: 1.4, passenger: 0.8, local: 0.8 }; // nose length
export const OTHERS_ZOOM = 11; // every train is 3D from here

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/* ---------- models: x forward, y left, z up; 9 floats a vertex (position, normal, colour) ---------- */
function face(out, points, colour, inside) {
  const [a, b, c] = points;
  const u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]);
  let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  const size = Math.hypot(...n) || 1;
  const outward = n.reduce((s, v, i) => s + v * (a[i] - inside[i]), 0) < 0 ? -1 : 1;
  n = n.map((v) => (v / size) * outward);
  for (let i = 1; i < points.length - 1; i++) for (const p of [a, points[i], points[i + 1]]) out.push(...p, ...n, ...colour);
}

function box(out, x0, x1, y, z0, z1, colour) {
  const p = (x, s, z) => [x, s * y, z];
  const mid = [(x0 + x1) / 2, 0, (z0 + z1) / 2];
  face(out, [p(x0, -1, z1), p(x1, -1, z1), p(x1, 1, z1), p(x0, 1, z1)], colour, mid);
  for (const s of [-1, 1]) face(out, [p(x0, s, z0), p(x1, s, z0), p(x1, s, z1), p(x0, s, z1)], colour, mid);
  for (const x of [x0, x1]) face(out, [p(x, -1, z0), p(x, 1, z0), p(x, 1, z1), p(x, -1, z1)], colour, mid);
}

// Half a cross-section, bottom to top: [half width, height].
const SECTION = [[2, 0.9], [2.1, 2.1], [2.1, 3.3], [2, 3.9], [1.45, 4.5], [0, 4.7]];

function carMesh(type, front) {
  const out = [];
  const body = rgb(TYPES[type].colour);
  const nose = front ? STREAMLINED[type] : 0;
  const loco = front && (type === 'express' || type === 'premium' || type === 'special');
  const half = CAR / 2;

  const cuts = [];
  for (let x = -half; x < half - nose - 0.01; x += (CAR - nose) / 13) cuts.push([x, 1, 1]);
  cuts.push([half - nose, 1, 1]);
  for (let i = 1; nose && i <= 5; i++) {
    const f = i / 5;
    const slope = type === 'vande' ? 0.62 : 0.28;
    cuts.push([half - nose + nose * f, 1 - 0.34 * f ** 2.2, 1 - slope * f ** 1.5]);
  }
  const at = ([x, wide, tall], k, side) => [x, SECTION[k][0] * wide * side, 0.9 + (SECTION[k][1] - 0.9) * tall];
  const bodyCuts = cuts.length - (nose ? 6 : 1);

  for (let i = 0; i < cuts.length - 1; i++) {
    const inNose = i >= bodyCuts;
    for (let k = 0; k < SECTION.length - 1; k++) {
      let colour = [body, body, LIGHT, front ? body : ROOF, front ? body : LIGHT][k];
      if (k === 1) colour = inNose || (loco ? i === bodyCuts - 1 : i % 2 === 1) ? DARK : loco ? LIGHT : body;
      if (inNose && k >= 2) colour = i >= bodyCuts + 1 && i < bodyCuts + 4 ? DARK : body;
      for (const side of [-1, 1]) {
        face(out, [at(cuts[i], k, side), at(cuts[i + 1], k, side), at(cuts[i + 1], k + 1, side), at(cuts[i], k + 1, side)], colour, [cuts[i][0], 0, 2.4]);
      }
    }
  }
  for (const cut of [cuts[0], cuts.at(-1)]) {
    const lower = [0, 1].map((k) => at(cut, k, 1)), upper = [1, 2, 3, 4, 5].map((k) => at(cut, k, 1));
    const mirror = (list) => list.map(([x, y, z]) => [x, -y, z]).reverse();
    face(out, [...lower, ...mirror(lower)], body, [0, 0, 2.4]);
    face(out, [...upper, ...mirror(upper.slice(0, -1))], front && cut === cuts.at(-1) && type !== 'vande' ? DARK : body, [0, 0, 2.4]);
  }
  for (const x of [-half + 3, half - Math.max(3, nose)]) box(out, x - 1.7, x + 1.7, 1.55, 0, 0.95, DARK);
  if (front) {
    const [x, wide] = cuts.at(-1);
    for (const y of [-1, 1]) {
      const lamp = [];
      box(lamp, x - 0.1, x + 0.12, 0.32, 1.2, 1.7, LAMP);
      for (let i = 0; i < lamp.length; i += 9) lamp[i + 1] += y * 1.35 * wide;
      out.push(...lamp);
    }
  }
  if (loco || (!front && type !== 'express' && type !== 'special')) box(out, -2.2, 1.6, 0.9, 4.6, 5.1, [0.36, 0.39, 0.43]);
  return out;
}

function shadowMesh() {
  const out = [];
  const x = CAR / 2 + 0.5;
  face(out, [[-x, -2.9, 0], [x, -2.9, 0], [x, 2.3, 0], [-x, 2.3, 0]], [0, 0, 0], [0, 0, -1]);
  return out;
}

/* ---------- shaders ---------- */
const VERTEX = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec3 a_colour;
uniform mat4 u_matrix; uniform vec2 u_heading; out vec3 v_colour;
void main() {
  gl_Position = u_matrix * vec4(a_pos, 1.0);
  vec3 n = vec3(a_normal.x * u_heading.x - a_normal.y * u_heading.y, a_normal.x * u_heading.y + a_normal.y * u_heading.x, a_normal.z);
  float light = 0.62 + 0.5 * max(0.0, dot(n, normalize(vec3(-0.5, 0.45, 0.8))));
  v_colour = min(a_colour * light, vec3(1.0));
}`;
const FRAGMENT = `#version 300 es
precision mediump float;
in vec3 v_colour; uniform float u_alpha; out vec4 colour;
void main() { colour = vec4(v_colour * u_alpha, u_alpha); }`;

function multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

export const bearingOf = ([lng1, lat1], [lng2, lat2]) => (Math.atan2((lng2 - lng1) * Math.cos((lat1 + lat2) / 2 * RAD), lat2 - lat1) / RAD + 360) % 360;

/* ---------- MapLibre custom layer ---------- */
export class Trains3D {
  id = 'trains-3d';
  type = 'custom';
  renderingMode = '3d';
  followed = null; // { track, along, type }: along is the front's distance on the track, km
  others = []; // the same, or { point, bearing, type } where no track is known

  onAdd(map, gl) {
    this.map = map;
    if (!(gl instanceof WebGL2RenderingContext)) return; // the flat icons still work
    const program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    ['a_pos', 'a_normal', 'a_colour'].forEach((name, i) => gl.bindAttribLocation(program, i, name));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.warn('3D trains are off:', gl.getProgramInfoLog(program)); return; }

    const upload = (vertices) => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
      for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 36, i * 12); }
      gl.bindVertexArray(null);
      return { vao, count: vertices.length / 9 };
    };
    this.meshes = { shadow: upload(shadowMesh()) };
    for (const type of Object.keys(TYPES)) this.meshes[type] = { front: upload(carMesh(type, true)), coach: upload(carMesh(type, false)) };
    this.uniforms = Object.fromEntries(['u_matrix', 'u_heading', 'u_alpha'].map((name) => [name, gl.getUniformLocation(program, name)]));
    this.program = program;
  }

  // Metres per model unit that make a car `pixels` long, but never smaller than life.
  scale(pixels, lat) {
    const metresPerPixel = EARTH * Math.cos(lat * RAD) / (512 * 2 ** this.map.getZoom());
    return Math.max(1.6, pixels * metresPerPixel / CAR);
  }

  cars() {
    const cars = [];
    const zoom = this.map.getZoom();
    const onTrack = ({ track, along, type }, pixels, count) => {
      const size = this.scale(pixels, pointAt(track, along)[1]);
      const unit = size / 1000; // km
      for (let i = 0; i < count; i++) {
        const middle = along - (CAR / 2 + i * STEP) * unit;
        if (i && middle < 0) break; // still inside the first station
        const back = pointAt(track, middle - CAR * 0.35 * unit), ahead = pointAt(track, middle + CAR * 0.35 * unit);
        cars.push({ point: [(back[0] + ahead[0]) / 2, (back[1] + ahead[1]) / 2], bearing: bearingOf(back, ahead), size, type, front: i === 0 });
      }
    };
    if (this.followed) onTrack(this.followed, Math.min(72, 24 + Math.max(0, zoom - 6) * 5), 6);
    if (zoom >= OTHERS_ZOOM) {
      const bounds = this.map.getBounds();
      for (const t of this.others) {
        if (!bounds.contains(t.point)) continue;
        const pixels = Math.min(48, 24 + (zoom - OTHERS_ZOOM) * 6);
        if (t.track) { onTrack(t, pixels, 4); continue; }
        if (t.bearing === null) continue;
        const size = this.scale(pixels, t.point[1]);
        const north = Math.cos(t.bearing * RAD) * size / 110_570, east = Math.sin(t.bearing * RAD) * size / (111_320 * Math.cos(t.point[1] * RAD));
        for (let i = 0; i < 3; i++) {
          const shift = (1 - i) * STEP;
          cars.push({ point: [t.point[0] + east * shift, t.point[1] + north * shift], bearing: t.bearing, size, type: t.type, front: i === 0 });
        }
      }
    }
    return cars;
  }

  render(gl, args) {
    if (!this.program) return;
    const cars = this.cars();
    if (!cars.length) return;
    const view = args.defaultProjectionData.mainMatrix;
    for (const car of cars) {
      const [lng, lat] = car.point;
      const k = car.size / (EARTH * Math.cos(lat * RAD));
      const s = Math.sin(car.bearing * RAD), c = Math.cos(car.bearing * RAD);
      car.heading = [s, c];
      car.matrix = multiply(view, [
        s * k, -c * k, 0, 0, -c * k, -s * k, 0, 0, 0, 0, k, 0,
        (lng + 180) / 360, (1 - Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) / Math.PI) / 2, 0, 1,
      ]);
    }
    const draw = (mesh, car) => {
      gl.uniformMatrix4fv(this.uniforms.u_matrix, false, car.matrix);
      gl.uniform2f(this.uniforms.u_heading, ...car.heading);
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    };
    gl.useProgram(this.program);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.uniform1f(this.uniforms.u_alpha, 0.35);
    for (const car of cars) draw(this.meshes.shadow, car);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.uniform1f(this.uniforms.u_alpha, 1);
    for (const car of cars) draw(this.meshes[car.type][car.front ? 'front' : 'coach'], car);
    gl.bindVertexArray(null);
  }
}
