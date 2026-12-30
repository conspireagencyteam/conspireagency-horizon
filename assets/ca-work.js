// ca-work.js — <ca-work-list> media activation for the Conspire work list and
// client rows, on every device; nothing happens on hover. Same rules as the
// Our Work grid (ca-work-grid.js), and both watch the image, not the row:
// a row's site preview (the reveal) shows once REVEAL_RATIO of the image is in
// the viewport and stays until the image has left it, so a bare backdrop never
// fills the box. Only ONE video plays at a time: the most visible image, once
// half of it is in view (or it fills half the viewport); the others hold.

const REVEAL_RATIO = 0.15;
const THRESHOLDS = [0, 0.1, REVEAL_RATIO, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];

function inView(entry) {
  if (!entry.isIntersecting) return false;
  if (entry.intersectionRatio >= 0.5) return true;
  const root = entry.rootBounds;
  return !!root && entry.intersectionRect.height >= root.height * 0.5;
}

class CaWorkList extends HTMLElement {
  connectedCallback() {
    this.rows = Array.from(this.querySelectorAll('.ca-work__row'));
    if (!this.rows.length || !('IntersectionObserver' in window)) return;

    this.playingRow = null;
    this.ratios = new Map();
    this.io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          const row = e.target.closest('.ca-work__row');
          this.ratios.set(row, inView(e) ? e.intersectionRatio : 0);
          if (!e.isIntersecting) this.hide(row);
          else if (e.intersectionRatio >= REVEAL_RATIO) row.classList.add('is-active');
        });
        // The most visible qualifying row wins, so a phone never streams more
        // than one video at a time.
        let best = null;
        let bestRatio = 0;
        this.rows.forEach((row) => {
          const r = this.ratios.get(row) || 0;
          if (r > bestRatio) { bestRatio = r; best = row; }
        });
        if (best !== this.playingRow) {
          this.pause(this.playingRow);
          this.play(best);
        }
      },
      { threshold: THRESHOLDS }
    );
    this.rows.forEach((row) => this.io.observe(row.querySelector('.ca-work__media') || row));
  }

  disconnectedCallback() {
    this.io?.disconnect();
    this.io = null;
    this.pause(this.playingRow);
  }

  play(row) {
    this.playingRow = row;
    if (!row) return;
    row.classList.add('is-active');
    const video = row.querySelector('.ca-work__video');
    if (!video) return;
    // Reduced motion: reveal the layer but leave the poster frame still.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Chrome stalls play() on videos that were hidden at parse until load()
    // runs once.
    if (video.readyState === 0 && !video.dataset.loaded) {
      video.dataset.loaded = '1';
      video.load();
    }
    const p = video.play();
    if (p && p.catch) p.catch(() => {});
  }

  pause(row) {
    if (!row) return;
    row.querySelector('.ca-work__video')?.pause();
    if (this.playingRow === row) this.playingRow = null;
  }

  hide(row) {
    row.classList.remove('is-active');
    this.pause(row);
    // A paused video keeps its half-finished download open and starves the
    // next ones (see ca-work-grid.js); off screen, let it go.
    const video = row.querySelector('.ca-work__video');
    if (!video || !video.currentTime) return;
    delete video.dataset.loaded;
    video.preload = 'none';
    video.load();
  }
}

if (!customElements.get('ca-work-list')) {
  customElements.define('ca-work-list', CaWorkList);
}
