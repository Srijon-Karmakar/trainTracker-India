// The bottom sheet on phones: drag it, flick it, or tap its handle. On wide screens, and phones held
// sideways, it is a plain side card. Keep this query the same as the one in style.css.
export const wide = matchMedia('(min-width: 700px), (min-width: 560px) and (max-height: 500px)');
const ORDER = ['peek', 'half', 'full'];

export class Sheet {
  snap = 'peek';

  constructor({ panel, handle, content, onChange }) {
    Object.assign(this, { panel, handle, content, onChange });
    handle.addEventListener('click', () => {
      if (!wide.matches) { this.set({ peek: 'half', half: 'full', full: 'peek' }[this.snap]); return; }
      panel.classList.toggle('collapsed'); // side card: down to its heading and back
      content.scrollTop = 0;
      this.#describe();
    });
    panel.addEventListener('touchstart', (e) => this.#start(e), { passive: true });
    panel.addEventListener('touchmove', (e) => this.#move(e), { passive: false });
    for (const type of ['touchend', 'touchcancel']) panel.addEventListener(type, () => this.#end());
    const refresh = () => this.set(this.snap);
    addEventListener('resize', refresh);
    this.set('peek', { quiet: true });
  }

  heights() {
    const room = innerHeight;
    return { peek: Math.min(190, room * 0.42), half: Math.round(room * 0.5), full: room - 88 };
  }

  // Screen height the sheet covers; the map stays usable above it, so never count more than half.
  get covered() { return wide.matches ? 0 : Math.min(this.heights()[this.snap], this.heights().half); }

  set(snap, { quiet = false } = {}) {
    this.snap = snap;
    this.#height(this.heights()[snap]);
    this.#describe();
    if (snap === 'peek') this.content.scrollTop = 0;
    if (!quiet) this.onChange?.();
  }

  #describe() {
    const open = wide.matches ? !this.panel.classList.contains('collapsed') : this.snap !== 'peek';
    const shrinks = wide.matches ? open : this.snap === 'full';
    this.handle.setAttribute('aria-expanded', String(open));
    this.handle.setAttribute('aria-label', shrinks ? 'Collapse details' : 'Expand details');
  }

  #height(px) { document.documentElement.style.setProperty('--sheet', `${Math.round(px)}px`); }

  #start(e) {
    if (wide.matches || e.touches.length > 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    this.drag = { x, y, lastY: y, time: e.timeStamp, speed: 0, from: this.heights()[this.snap], mode: null };
  }

  #move(e) {
    const d = this.drag;
    if (!d) return;
    const { clientX: x, clientY: y } = e.touches[0];
    const dx = x - d.x, dy = y - d.y;
    if (!d.mode) {
      if (Math.hypot(dx, dy) < 6) return;
      const scrolls = this.snap === 'full' && !this.handle.contains(e.target) && (dy < 0 || this.content.scrollTop > 0);
      d.mode = Math.abs(dx) > Math.abs(dy) || scrolls ? 'leave' : 'drag'; // sideways belongs to the category row
      if (d.mode === 'drag') this.panel.classList.add('dragging');
    }
    if (d.mode !== 'drag') return;
    if (e.cancelable) e.preventDefault();
    d.speed = (y - d.lastY) / Math.max(1, e.timeStamp - d.time);
    d.lastY = y;
    d.time = e.timeStamp;
    const { peek, full } = this.heights();
    d.height = Math.min(full, Math.max(peek * 0.7, d.from - dy));
    this.#height(d.height);
  }

  #end() {
    const d = this.drag;
    this.drag = null;
    this.panel.classList.remove('dragging');
    if (d?.mode !== 'drag') return;
    const aim = d.height - d.speed * 220; // a flick carries on past the finger
    const heights = this.heights();
    this.set(ORDER.reduce((best, s) => (Math.abs(heights[s] - aim) < Math.abs(heights[best] - aim) ? s : best)));
  }
}
