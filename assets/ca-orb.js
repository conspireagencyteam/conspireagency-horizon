/**
 * The glowing globe at the start of the address bars (snippets/ca-orb.liquid): a dark sphere with
 * points of light, turning slowly, and faster while its field has the focus. Decorative only.
 * It draws only while on screen, so on phones, where it is hidden, it never runs. With reduced
 * motion it is drawn once and stays still.
 */
const REST = 0.35; // radians a second
const ACTIVE = 1.6;
const COUNT = 230;

// Points spread evenly over a sphere, thinned into bands so the turning shows.
const POINTS = [];
for (let i = 0; i < COUNT; i++) {
  const y = 1 - (2 * (i + 0.5)) / COUNT;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.39996;
  if (Math.sin(a * 3 + y * 5) > -0.1) POINTS.push([Math.cos(a) * r, y, Math.sin(a) * r]);
}

class CaOrb extends HTMLElement {
  connectedCallback() {
    if (this.canvas) return;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    if (!this.ctx) return;
    this.replaceChildren(this.canvas);
    this.angle = 0.6;
    this.speed = REST;
    this.field = this.closest('form')?.querySelector('input[type="text"]');
    this.still = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.tick = this.tick.bind(this);
    this.watch = new IntersectionObserver((entries) => {
      this.shown = entries[entries.length - 1].isIntersecting;
      if (this.shown) this.start();
      else this.stop();
    });
    this.watch.observe(this);
    this.onMotion = () => this.shown && this.start();
    this.still.addEventListener('change', this.onMotion);
  }

  disconnectedCallback() {
    this.stop();
    this.watch?.disconnect();
    this.still?.removeEventListener('change', this.onMotion);
    this.canvas = null;
  }

  start() {
    this.stop();
    this.size = this.clientWidth;
    const scale = Math.max(2, window.devicePixelRatio || 1);
    this.canvas.width = this.canvas.height = Math.round(this.size * scale);
    this.ctx.scale(scale, scale);
    this.draw();
    this.last = 0;
    if (!this.still.matches) this.frame = requestAnimationFrame(this.tick);
  }

  stop() {
    cancelAnimationFrame(this.frame);
  }

  tick(now) {
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0;
    this.last = now;
    const target = this.field && document.activeElement === this.field ? ACTIVE : REST;
    this.speed += (target - this.speed) * Math.min(1, dt * 3);
    this.angle += this.speed * dt;
    this.draw();
    this.frame = requestAnimationFrame(this.tick);
  }

  draw() {
    const { ctx, size } = this;
    const c = size / 2;
    const unit = size / 38;
    const R = c - 4 * unit;
    ctx.clearRect(0, 0, size, size);

    const glow = ctx.createRadialGradient(c, c, R * 0.8, c, c, c);
    glow.addColorStop(0, 'rgba(98, 80, 255, 0.6)');
    glow.addColorStop(1, 'rgba(98, 80, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, size, size);

    const body = ctx.createRadialGradient(c - R * 0.35, c - R * 0.4, 0, c, c, R);
    body.addColorStop(0, '#2b3fae');
    body.addColorStop(0.65, '#0c0f3d');
    body.addColorStop(1, '#8f6bff');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(c, c, R, 0, Math.PI * 2);
    ctx.fill();

    const cos = Math.cos(this.angle);
    const sin = Math.sin(this.angle);
    for (const [x, y, z] of POINTS) {
      const depth = z * cos - x * sin;
      if (depth < 0) continue;
      const across = x * cos + z * sin;
      ctx.fillStyle = `rgba(170, ${Math.round(215 + 40 * depth)}, 255, ${0.25 + 0.75 * depth})`;
      ctx.beginPath();
      ctx.arc(c + across * R * 0.94, c + y * R * 0.94, (0.4 + 0.45 * depth) * unit, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

if (!customElements.get('ca-orb')) customElements.define('ca-orb', CaOrb);
