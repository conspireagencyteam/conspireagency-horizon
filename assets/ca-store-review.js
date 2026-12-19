// ca-store-review.js: <ca-store-review>, the store review (sections/ca-store-review.liquid).
//
//   address -> watching it work (the steps, the store's own pages as they are opened, findings as
//   they arrive) -> the score and the findings, each on a picture of the page, with Right, Wrong and
//   a note -> what did we miss
//
// The page is live and unlisted so our team can test the review (Danny, 2026-12-17). The brain reviews
// the store (<api>/api/public/store-review; wireframes docs/STORE-REVIEW.md) and keeps the feedback.
// The address field stays where it is, whatever is shown below it, and an earlier review is only ever
// offered as a link. Text from the brain is set with textContent.

const KEY = 'ca-store-review:v1';
const KEEP_DAYS = 14;
const POLL_MS = 900;
const GIVE_UP_MS = 80000;
// The browser takes about a minute, longer when other reviews are ahead of this one.
const BROWSER_GIVE_UP_MS = 7 * 60000;
const PATH = '/api/public/store-review';
// What the review opened and pressed, said on both views.
const WHAT_WE_DID = 'We opened your homepage, a collection and your best seller on a phone and a laptop, then your menu, your collection list, a made-up address and your blog. We pressed two things once each: your menu and the buy button on your best seller. If a pop-up or cookie bar covered the button, we closed or declined it first. If the button opened a chooser, we took the first option. We never type anything and never go to checkout. Not yet checked: how your store behaves for visitors outside the United States.';

const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** Only an ordinary web address is ever linked. */
const safe = (url) => (/^https?:\/\//i.test(url) ? url : null);

function remembered() {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) || 'null');
    return v && /^[a-f0-9]{64}$/.test(v.token) && v.host && Date.now() - (v.at || 0) < KEEP_DAYS * 86400000 ? v : null;
  } catch (e) {
    return null;
  }
}

function remember(token, host) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ token, host, at: Date.now() }));
  } catch (e) {
    // private mode: it works, it just cannot be picked up later
  }
}

class CaStoreReview extends HTMLElement {
  connectedCallback() {
    if (this.started) return;
    this.started = true;
    this.api = (this.dataset.api || '').replace(/\/$/, '');
    this.form = this.querySelector('[data-start]');
    this.input = this.form.elements.storeUrl;
    this.button = this.form.querySelector('button[type="submit"]');
    this.panel = this.querySelector('[data-panel]');
    this.statusEl = this.querySelector('[data-status]');
    // The whole bar is the field: a click on the globe or on https:// starts typing too.
    this.form.querySelector('.ca-sr__bar').addEventListener('click', (e) => {
      if (!e.target.closest('button')) this.input.focus();
    });
    // The bar already says https://, so a pasted address loses its own.
    this.input.addEventListener('input', () => {
      const bare = this.input.value.replace(/^\s*https?:\/\//i, '');
      if (bare !== this.input.value) this.input.value = bare;
    });
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.start();
    });
    // The public view. `?show=public` previews it while the team's page is still the default (not `view`: Shopify reads
    // that as another template); a link from the email carries the review and its key, which shows every finding.
    // Which view a visitor gets is decided by the brain.
    const query = new URLSearchParams(window.location.search);
    this.view = query.get('show') === 'public' ? 'public' : null;
    // The team's link (`?team=<key>`): the key is kept on this device and sent with every start, read and mark, and
    // it leaves the address bar so a copied link does not carry it. What it opens is decided by the brain.
    this.team = null;
    try {
      const given = query.get('team');
      if (given && /^[a-f0-9]{32}$/.test(given)) {
        window.localStorage.setItem('ca-sr-team', given);
        query.delete('team');
        const rest = query.toString();
        window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : ''));
      }
      const kept = window.localStorage.getItem('ca-sr-team');
      this.team = kept && /^[a-f0-9]{32}$/.test(kept) ? kept : null;
    } catch (e) {
      this.team = null;
    }
    const linked = query.get('review');
    const key = query.get('key');
    if (linked && /^[a-f0-9]{64}$/.test(linked)) {
      this.key = key && /^[a-f0-9]{32}$/.test(key) ? key : null;
      // The page is presenting a review that is already done, so it does not ask for an address (Danny, 2026-12-18).
      this.linked = true;
      this.classList.add('ca-sr--presented');
      this.open({ token: linked });
      return;
    }
    // An address passed in (`?store=`, from the field on the homepage): the review starts on arrival.
    const store = (query.get('store') || '').replace(/^\s*https?:\/\//i, '').trim().slice(0, 300);
    if (store) return this.arrive(store, query);
    this.offerLast();
  }

  /**
   * The visitor already typed the address somewhere else, so the page does not ask for it again: it presents the
   * review as it runs. The address leaves the page's own address at once, so a reload or the back button cannot run
   * the review a second time. If the address cannot be read as one, the heading and the address bar come back with
   * the error under them.
   */
  async arrive(store, query) {
    query.delete('store');
    const rest = query.toString();
    window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : ''));
    this.input.value = store;
    this.arrived = true;
    this.linked = true;
    this.classList.add('ca-sr--presented');
    await this.start();
    if (!this.token) {
      this.unpresent();
      this.input.focus();
    }
  }

  unpresent() {
    this.arrived = false;
    this.linked = false;
    this.classList.remove('ca-sr--presented');
  }

  /** What every read asks for: the public view when previewed, and the key from an emailed link. */
  query() {
    const p = new URLSearchParams();
    if (this.view) p.set('view', this.view);
    if (this.key) p.set('key', this.key);
    if (this.team) p.set('team', this.team);
    const q = p.toString();
    return q ? `?${q}` : '';
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
    this.reviewing(false);
  }

  async call(method, path, body) {
    let res;
    try {
      res = await fetch(this.api + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' });
    } catch (e) {
      return { ok: false, data: { error: "We couldn't reach our server. Check your connection and try again." } };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  }

  offerLast() {
    const last = remembered();
    const slot = this.querySelector('[data-last]');
    if (!last || !slot) return;
    slot.replaceChildren(h('button', { type: 'button', class: 'ca-sr__link', text: `Back to the review of ${last.host}`, onclick: () => this.open(last) }));
    slot.hidden = false;
  }

  error(text) {
    const el = this.form.querySelector('[data-error]');
    el.textContent = text || '';
    el.hidden = !text;
    if (text) {
      this.input.setAttribute('aria-invalid', 'true');
      this.input.focus();
    } else this.input.removeAttribute('aria-invalid');
  }

  busy(button, on) {
    button.disabled = on;
    button.classList.toggle('is-busy', on);
  }

  say(text) {
    this.statusEl.textContent = text || '';
  }

  async start() {
    this.error('');
    if (!this.input.value.trim()) return this.error('Enter your store address, like yourbrand.com.');
    clearTimeout(this.timer);
    const run = (this.run = {});
    this.busy(this.button, true);
    // The last store's findings must not sit under a new store's address, even for a second.
    this.panel.hidden = true;
    this.panel.replaceChildren();
    this.reviewing(false);
    const res = await this.call('POST', PATH, { storeUrl: this.input.value, website: this.form.elements.website.value, team: this.team || undefined });
    if (this.run !== run) return;
    if (!res.ok || !res.data.review) {
      this.busy(this.button, false);
      return this.error(res.data.error || 'Something went wrong on our end. Try again in a minute.');
    }
    this.token = res.data.token;
    this.review = res.data.review;
    remember(this.token, this.review.host);
    this.querySelector('[data-last]').hidden = true;
    this.wait(run);
  }

  async open(last) {
    clearTimeout(this.timer);
    const run = (this.run = {});
    const res = await this.call('GET', `${PATH}/${last.token}${this.query()}`);
    if (this.run !== run) return;
    if (!res.ok || !res.data.review) {
      // Nothing to present after all: the page is its usual self again, with the address bar.
      this.linked = false;
      this.classList.remove('ca-sr--presented');
      return this.error('That review has expired. Enter the store again.');
    }
    this.token = last.token;
    this.review = res.data.review;
    this.querySelector('[data-last]').hidden = true;
    this.wait(run);
  }

  /** Still at work: the code is being read, or the browser is waiting its turn or opening pages. */
  working() {
    const r = this.review;
    if (r.state === 'running') return true;
    return r.state === 'done' && r.browser && (r.browser.state === 'queued' || r.browser.state === 'running');
  }

  wait(run) {
    const since = Date.now();
    this.live = null;
    this.watch();
    this.say(`Reading ${this.review.host}.`);
    const tick = async () => {
      if (this.run !== run) return;
      if (!this.working()) return this.result();
      if (Date.now() - since > (this.review.state === 'running' ? GIVE_UP_MS : BROWSER_GIVE_UP_MS)) {
        if (this.review.state === 'running') this.review.state = 'failed';
        else this.review.browser.state = 'failed';
        return this.result();
      }
      const res = await this.call('GET', `${PATH}/${this.token}${this.query()}`);
      if (this.run !== run) return;
      if (res.ok && res.data.review) this.review = res.data.review;
      if (this.working()) this.watch();
      this.timer = setTimeout(tick, this.working() ? POLL_MS : 0);
    };
    tick();
  }

  // ── Watching it work ─────────────────────────────────────────────────────

  /** One picture of the store's own page, in a phone or a laptop frame, with a box where a finding is. */
  picture(shot, box, note) {
    const where = shot.device === 'phone' ? 'on a phone' : 'on a laptop';
    const names = { home: 'homepage', collection: 'collection page', product: 'product page', menu: 'menu', collections: 'collection list', missing: 'page for a missing address', blog: 'blog', article: 'blog post', cart: 'cart' };
    const img = h('img', { src: shot.src, width: shot.w, height: shot.h, loading: 'lazy', decoding: 'async', alt: `${this.review.host} ${names[shot.page] || 'page'} ${where}` });
    const frame = h('span', { class: `ca-sr__frame ca-sr__frame--${shot.device}` }, img);
    if (box) {
      const pct = (n, of) => `${Math.max(0, Math.min(100, (n / of) * 100)).toFixed(2)}%`;
      const mark = h('span', { class: 'ca-sr__mark', 'aria-hidden': 'true' });
      mark.style.left = pct(box.x, shot.w);
      mark.style.top = pct(box.y, shot.h);
      mark.style.width = pct(box.w, shot.w);
      mark.style.height = pct(box.h, shot.h);
      frame.append(mark);
    }
    const caption = [`${(names[shot.page] || 'page').replace(/^./, (c) => c.toUpperCase())}, ${where}`, note].filter(Boolean).join('. ');
    return h('figure', { class: `ca-sr__picture ca-sr__picture--${shot.device}` }, frame, h('figcaption', { class: 'ca-sr__small', text: caption }));
  }

  watch() {
    const r = this.review;
    if (!this.live) {
      const steps = h('ol', { class: 'ca-sr__steps' });
      const shots = h('div', { class: 'ca-sr__shots' });
      const found = h('ul', { class: 'ca-sr__arriving' });
      const line = h('p', { class: 'ca-sr__text' });
      this.live = { steps, shots, found, line, seen: new Map(), ids: new Set() };
      this.show(
        h(
          'div',
          { class: 'ca-sr__live' },
          h('header', {}, h('p', { class: 'ca-eyebrow', text: r.host }), h('h2', { class: 'ca-sr__title', tabindex: '-1', text: `Reading ${r.host}` }), line),
          h('div', { class: 'ca-sr__live-cols' }, h('div', {}, steps, found), shots),
        ),
        true,
      );
    }
    const live = this.live;
    const b = r.browser;
    const list = b ? b.steps : [{ key: 'code', label: "Reading your store's code", state: 'looking', note: null }];
    live.steps.replaceChildren(...list.map((s) => h('li', { class: `ca-sr__step is-${s.state}` }, h('span', { class: 'ca-sr__dot', 'aria-hidden': 'true' }), h('span', { class: 'ca-sr__step-text' }, h('span', { text: s.label }), s.note ? h('span', { class: 'ca-sr__small', text: s.note }) : null))));
    live.line.textContent = !b
      ? 'It takes a few seconds to read the code, then we open your pages in a real browser.'
      : b.state === 'queued'
        ? b.ahead > 0
          ? `${b.ahead === 1 ? 'One review is' : `${b.ahead} reviews are`} ahead of yours. Each takes about a minute.`
          : 'Starting a browser on your store.'
        : 'We open your pages on a phone and a laptop as a visitor would. We add your best seller to the cart once, and never go to checkout.';
    let added = false;
    for (const shot of b ? b.shots : []) {
      if (live.seen.get(shot.key) === shot.src) continue;
      const node = this.picture(shot, null, null);
      node.dataset.key = shot.key;
      const old = live.shots.querySelector(`[data-key="${shot.key}"]`);
      if (old) old.replaceWith(node);
      else {
        live.shots.append(node);
        added = true;
      }
      live.seen.set(shot.key, shot.src);
    }
    // On a phone the pictures are one row that scrolls sideways: the newest is brought into view.
    if (added && live.shots.scrollWidth > live.shots.clientWidth) live.shots.scrollTo({ left: live.shots.scrollWidth, behavior: reduceMotion() ? 'auto' : 'smooth' });
    for (const f of r.findings) {
      if (live.ids.has(f.id)) continue;
      live.ids.add(f.id);
      live.found.append(h('li', { class: 'ca-sr__arrived', text: f.title }));
    }
    const done = list.filter((s) => s.state === 'done').length;
    this.say(`${done} of ${list.length} steps done. ${r.findings.length} ${r.findings.length === 1 ? 'finding' : 'findings'} so far.`);
  }

  /**
   * On a phone the header's floating "Get in touch" pill sits over the bottom right of the screen: over the scores,
   * the steps as they tick, the email button and the booking times. While a review is on the page, at work or
   * finished, it steps aside (the section's CSS hides it on phones). A finished review ends in its own booking module.
   */
  reviewing(on) {
    document.body.toggleAttribute('data-ca-sr-review', on);
  }

  show(node, focus) {
    this.panel.hidden = false;
    this.panel.replaceChildren(node);
    this.reviewing(node.matches('.ca-sr__live, .ca-sr__done'));
    if (!focus) return;
    const title = this.panel.querySelector('.ca-sr__title');
    if (this.panel.getBoundingClientRect().top > window.innerHeight * 0.7) this.panel.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
    if (title) title.focus({ preventScroll: true });
  }

  result() {
    this.busy(this.button, false);
    this.say('');
    this.live = null;
    const { state, host } = this.review;
    const title = (text) => h('header', {}, h('p', { class: 'ca-eyebrow', text: host }), h('h2', { class: 'ca-sr__title', tabindex: '-1', text }));
    if (state === 'done') return this.show(this.review.mode === 'public' ? this.donePublic(title) : this.done(title), true);
    const plain = {
      // The address goes with the link, so the migration plan starts without asking for it again.
      not_shopify: ["This store isn't on Shopify.", h('p', { class: 'ca-sr__text' }, "If you're considering a move, ", h('a', { href: `/products/shopify-migration?store=${encodeURIComponent(host)}`, text: 'we can show you what that looks like' }), '.')],
      refused: ["This store blocks readers like ours, so there's nothing to review.", null],
      password: ["This store is behind a password page, so there's nothing to review yet.", h('p', { class: 'ca-sr__text', text: 'Run it again once the store is open.' })],
      failed: ["We couldn't read this store.", h('p', { class: 'ca-sr__text', text: 'Check the address or try again in a minute.' })],
    }[state] || ["We couldn't read this store.", null];
    // Arrived with an address and nothing to present: the address bar is not on the page, so a link leads back to it.
    const again = this.arrived ? h('p', { class: 'ca-sr__small ca-sr__another' }, h('a', { href: window.location.pathname, text: 'Review another store' })) : null;
    this.show(h('div', { class: 'ca-sr__plain' }, title(plain[0]), plain[1], again), true);
  }

  /** The number, and under it each area with what cost it points. */
  score(score, covered) {
    const row = (a) =>
      h(
        'li',
        { class: 'ca-sr__area' },
        h('span', { class: 'ca-sr__area-name', text: a.label }),
        h('span', { class: 'ca-sr__area-score', text: a.score === null ? (a.thin ? 'One check' : 'Not measured') : String(a.score) }),
        h('span', { class: 'ca-sr__track', 'aria-hidden': 'true' }, a.score === null ? null : h('span', { class: 'ca-sr__fill', style: `width:${Math.max(0, Math.min(100, Number(a.score) || 0))}%` })),
        // Before the email the public view counts what cost an area its points; the names come with the full review.
        h('span', { class: 'ca-sr__small ca-sr__area-lost', text: a.lost.length ? a.lost.map((l) => l.text).join('. ') + '.' : a.found ? `${a.found} ${a.found === 1 ? 'finding' : 'findings'}.` : a.score === null && !a.thin ? '' : a.checked && a.checks && a.checked < a.checks ? `No issues found in the ${a.checked} of ${a.checks} checks we could run.` : 'No issues found.' }),
      );
    return h(
      'section',
      { class: 'ca-sr__block ca-sr__score' },
      h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'Score' }),
      h(
        'div',
        { class: 'ca-sr__main' },
        score.total === null
          ? h('p', { class: 'ca-sr__text', text: "We couldn't measure enough of this store to stand behind a number." })
          : covered
            ? null
            : h('p', { class: 'ca-sr__total' }, h('span', { class: 'ca-sr__total-n', text: String(score.total) }), h('span', { class: 'ca-sr__total-of', text: ' of 100' })),
        score.total === null ? null : h('ul', { class: 'ca-sr__areas' }, score.areas.map(row)),
        score.notMeasured.map((line) => h('p', { class: 'ca-sr__small', text: line })),
        h('p', { class: 'ca-sr__small', text: this.review.gate && !this.review.gate.unlocked && this.review.gate.more ? "Every point comes from what we measured on your pages. The three findings we'd look at first are below." : 'Every point is based on what we measured on your pages. The list is below.' }),
      ),
    );
  }

  /** Speed as we timed it: the pages on a slowed phone, then what the homepage weighs. Numbers, each with Google's word for it. */
  speed(speed) {
    const word = { good: 'Good', needs_work: 'Needs work', poor: 'Poor' };
    const line = (name, value, rating) => h('li', { class: 'ca-sr__speed-row' }, h('span', { class: 'ca-sr__area-name', text: name }), h('span', { class: 'ca-sr__area-score', text: value }), h('span', { class: 'ca-sr__small', text: rating ? word[rating] || '' : '' }));
    const rows = (speed.rows || []).map((r) => line(r.label, r.value, r.rating));
    if (!rows.length) return null;
    return h('section', { class: 'ca-sr__block' }, h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'Speed, as we timed it' }), h('div', { class: 'ca-sr__main' }, h('ul', { class: 'ca-sr__areas ca-sr__speed' }, rows), h('p', { class: 'ca-sr__small', text: speed.how })));
  }

  done(title) {
    const r = this.review;
    const b = r.browser;
    const n = r.findings.length;
    const form = h('form', { class: 'ca-sr__feedback ca-form', novalidate: true });
    const saved = r.feedback || { findings: {} };
    const list = h('ol', { class: 'ca-sr__findings' }, r.findings.map((f) => this.finding(f, saved.findings[f.id] || {})));
    const missed = h('textarea', { class: 'ca-field__input ca-sr__missed', id: 'ca-sr-missed', name: 'missed', rows: '4', maxlength: '3000' });
    missed.value = saved.missed || '';
    const name = h('input', { class: 'ca-field__input', id: 'ca-sr-name', name: 'name', type: 'text', maxlength: '80', autocomplete: 'name', value: saved.name || '' });
    const note = h('p', { class: 'ca-sr__saved', role: 'status', 'aria-live': 'polite' });
    const button = h('button', { type: 'submit', class: 'ca-button', text: 'Save feedback' });
    form.append(
      h(
        'section',
        { class: 'ca-sr__block' },
        h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'Your feedback' }),
        h(
          'div',
          { class: 'ca-sr__main ca-sr__fields' },
          h('p', { class: 'ca-sr__text', text: 'Tell us what we got right, what we got wrong and what we missed. It helps us improve this.' }),
          h('div', { class: 'ca-field' }, h('label', { class: 'ca-field__label', for: 'ca-sr-missed', text: 'What did we miss?' }), missed),
          h('div', { class: 'ca-field' }, h('label', { class: 'ca-field__label', for: 'ca-sr-name', text: 'Your name' }), name),
          h('div', { class: 'ca-sr__save' }, button, note),
        ),
      ),
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const findings = {};
      for (const f of r.findings) {
        const at = list.querySelector(`[data-finding="${f.id}"]`);
        const picked = at.querySelector('input:checked');
        findings[f.id] = { verdict: picked ? picked.value : null, note: at.querySelector('.ca-sr__note').value };
      }
      this.busy(button, true);
      const res = await this.call('PATCH', `${PATH}/${this.token}${this.query()}`, { findings, missed: missed.value, name: name.value });
      this.busy(button, false);
      note.classList.toggle('ca-sr__error', !res.ok);
      note.textContent = res.ok ? 'Your feedback is saved. You can edit it and save it again.' : res.data.error || 'Something went wrong on our end. Try again in a minute.';
    });
    const opened = b && b.shots.length ? b.shots.filter((s) => /^(home|collection|product|menu|collections|missing|blog|article|cart)-(phone|desktop)(-drawer)?$/.test(s.key)) : [];
    const browsed = b && b.state === 'done';
    return h(
      'div',
      { class: 'ca-sr__done' },
      title(n ? `${n} ${n === 1 ? 'thing' : 'things'} we'd look at first` : browsed ? 'We found nothing to fix on the pages we opened.' : 'We found nothing on the pages we read.'),
      b && b.note ? h('p', { class: 'ca-sr__text ca-sr__notice', text: b.note }) : null,
      r.score ? this.score(r.score) : null,
      n ? list : h('p', { class: 'ca-sr__text', text: "A few checks don't give the store a clean bill of health." }),
      b && b.speed ? this.speed(b.speed) : null,
      b && b.passed.length
        ? h('section', { class: 'ca-sr__block' }, h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'What we checked and found in order' }), h('ul', { class: 'ca-sr__main ca-sr__passed' }, b.passed.map((line) => h('li', { text: line }))))
        : null,
      opened.length ? h('section', { class: 'ca-sr__block' }, h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'The pages we opened' }), h('div', { class: 'ca-sr__main ca-sr__shots' }, opened.map((s) => this.picture(s, null, null)))) : null,
      h(
        'section',
        { class: 'ca-sr__block' },
        h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'What we read' }),
        h(
          'div',
          { class: 'ca-sr__main' },
          h('p', { class: 'ca-sr__text' }, r.pages.flatMap((p, i) => [i ? ', ' : '', safe(p.url) ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: p.page }) : p.page])),
          h('p', { class: 'ca-sr__small', text: browsed ? WHAT_WE_DID : 'Not yet checked: the first mobile screen, pop-ups, the cart, speed, and whether tracking waits for consent. These need a real browser.' }),
        ),
      ),
      form,
      h('p', { class: 'ca-sr__small ca-sr__book' }, h('a', { href: '/pages/contact#book-a-call', text: 'Book a call' })),
    );
  }

  /** The parts both views end their findings with: what was in order, the pages opened and what was read. */
  readings() {
    const r = this.review;
    const b = r.browser;
    const opened = b && b.shots.length ? b.shots.filter((s) => /^(home|collection|product|menu|collections|missing|blog|article|cart)-(phone|desktop)(-drawer)?$/.test(s.key)) : [];
    const browsed = b && b.state === 'done';
    return [
      b && b.speed ? this.speed(b.speed) : null,
      b && b.passed.length
        ? h('section', { class: 'ca-sr__block' }, h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'What we checked and found in order' }), h('ul', { class: 'ca-sr__main ca-sr__passed' }, b.passed.map((line) => h('li', { text: line }))))
        : null,
      opened.length ? h('section', { class: 'ca-sr__block' }, h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'The pages we opened' }), h('div', { class: 'ca-sr__main ca-sr__shots' }, opened.map((s) => this.picture(s, null, null)))) : null,
      h(
        'section',
        { class: 'ca-sr__block' },
        h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'What we read' }),
        h(
          'div',
          { class: 'ca-sr__main' },
          h('p', { class: 'ca-sr__text' }, r.pages.flatMap((p, i) => [i ? ', ' : '', safe(p.url) ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: p.page }) : p.page])),
          h('p', { class: 'ca-sr__small', text: browsed ? WHAT_WE_DID : 'Not yet checked: the first mobile screen, pop-ups, the cart, speed, and whether tracking waits for consent. These need a real browser.' }),
        ),
      ),
    ];
  }

  /** The address that the rest of the review is sent to: one field, and what became of the last one sent. */
  gate() {
    const r = this.review;
    const g = r.gate;
    const said = (ask) =>
      ask.state === 'sent'
        ? `The full review is on its way to ${ask.email}.`
        : ask.state === 'held'
          ? `We'll send the full review to ${ask.email} shortly.`
          : `The full review goes to an address at ${r.host}. Enter one and we'll send it.`;
    const input = h('input', { class: 'ca-field__input', id: 'ca-sr-email', name: 'email', type: 'email', autocomplete: 'email', maxlength: '200', placeholder: `you@${r.host}`, 'aria-describedby': 'ca-sr-email-note' });
    const trap = h('input', { id: 'ca-sr-email-website', name: 'website', type: 'text', tabindex: '-1', autocomplete: 'off' });
    const button = h('button', { type: 'submit', class: 'ca-button', text: 'Send me the full review' });
    const note = h('p', { class: 'ca-sr__saved', id: 'ca-sr-email-note', role: 'status', 'aria-live': 'polite', text: g.ask ? said(g.ask) : '' });
    const form = h(
      'form',
      { class: 'ca-sr__gate ca-form', novalidate: true },
      h('div', { class: 'ca-field' }, h('label', { class: 'ca-field__label', for: 'ca-sr-email', text: 'Work email' }), input),
      h('div', { class: 'ca-form__trap', 'aria-hidden': 'true' }, h('label', { for: 'ca-sr-email-website', text: 'Website' }), trap),
      h('div', { class: 'ca-sr__save' }, button, note),
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      note.classList.remove('ca-sr__error');
      if (!/^\S+@\S+\.\S+$/.test(input.value.trim())) {
        note.classList.add('ca-sr__error');
        note.textContent = 'Enter a work email address.';
        return input.focus();
      }
      this.busy(button, true);
      const res = await this.call('POST', `${PATH}/${this.token}/email`, { email: input.value.trim(), website: trap.value });
      this.busy(button, false);
      note.classList.toggle('ca-sr__error', !res.ok || !res.data.ask);
      note.textContent = res.ok && res.data.ask ? said(res.data.ask) : res.data.error || 'Something went wrong on our end. Try again in a minute.';
      if (res.ok && res.data.ask && res.data.ask.state !== 'other_domain') input.value = '';
    });
    return h(
      'section',
      { class: 'ca-sr__block' },
      h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'The rest' }),
      h(
        'div',
        { class: 'ca-sr__main ca-sr__fields' },
        h('h3', { class: 'ca-sr__finding', text: `${g.more} more ${g.more === 1 ? 'finding' : 'findings'}` }),
        h('p', { class: 'ca-sr__text', text: `The rest comes by email. We send the full review to a work address at ${r.host} so it reaches the brand we reviewed.` }),
        form,
      ),
    );
  }

  /** The site's own booking module, as the contact page has it. Its script is loaded once, when a review reaches its end. */
  book() {
    const src = this.dataset.bookSrc;
    const event = this.dataset.bookEvent;
    if (!src || !event) return h('p', { class: 'ca-sr__text' }, h('a', { href: '/pages/contact#book-a-call', text: 'Pick a time to talk it through' }));
    if (!document.querySelector('script[data-ca-book]')) document.head.append(h('script', { src, defer: true, 'data-ca-book': '' }));
    return h('ca-book', { class: 'ca-book', 'data-title': 'Pick a time to talk it through', 'data-api': this.api, 'data-event': event, 'data-fallback': event, 'data-fallback-height': this.dataset.bookHeight || '700', 'data-section': 'ca-store-review' }, h('div', { class: 'ca-book__body' }, h('p', { class: 'ca-book__muted', text: 'Finding open times…' })));
  }

  /** How the review ends: the three we'd fix first, what Month One is, and one thing to do. */
  ending() {
    const first = (this.review.gate && this.review.gate.fixFirst) || [];
    return h(
      'section',
      { class: 'ca-sr__block ca-sr__ending' },
      h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'Where we would start' }),
      h(
        'div',
        { class: 'ca-sr__main' },
        first.length ? h('h3', { class: 'ca-sr__finding', text: first.length === 3 ? "The three we'd fix first" : first.length === 2 ? "The two we'd fix first" : "The one we'd fix first" }) : null,
        first.length ? h('ol', { class: 'ca-sr__first' }, first.map((f) => h('li', {}, h('span', { class: 'ca-sr__first-title', text: f.title }), f.change ? h('span', { class: 'ca-sr__small', text: f.change }) : null))) : null,
        h('p', { class: 'ca-sr__text', text: `${first.length ? "That's what Month One is for. " : ''}We connect your store and tools, audit everything and make the first fixes. You end the month with a six-month roadmap and the monthly price. Month One is $6,000. If either of us thinks it isn't a fit, we stop there.` }),
        this.book(),
      ),
    );
  }

  /**
   * The top of the public view: the store's own homepage as the review saw it, on a laptop with the phone beside it,
   * next to the store's name, the count and the score. Null when the browser took no picture of the homepage.
   */
  cover(title, text, note) {
    const r = this.review;
    const shots = (r.browser && r.browser.shots) || [];
    // The first screen without a pop-up over it where the review has one, else as it opened.
    const shot = (device) => shots.find((s) => s.key === `home-${device}-clear`) || shots.find((s) => s.key === `home-${device}`);
    const desk = shot('desktop');
    const phone = shot('phone');
    if (!desk && !phone) return null;
    const frame = (s) => {
      const where = s.device === 'phone' ? 'on a phone' : 'on a laptop';
      return h('span', { class: `ca-sr__frame ca-sr__frame--${s.device}` }, h('img', { src: s.src, width: s.w, height: s.h, decoding: 'async', alt: `The homepage of ${r.host} ${where}, as our review opened it` }));
    };
    return h(
      'div',
      { class: 'ca-sr__cover' },
      h(
        'div',
        { class: 'ca-sr__cover-text' },
        title(text),
        note ? h('p', { class: 'ca-sr__text', text: note }) : null,
        r.score && r.score.total !== null ? h('p', { class: 'ca-sr__total' }, h('span', { class: 'ca-sr__total-n', text: String(r.score.total) }), h('span', { class: 'ca-sr__total-of', text: ' of 100' })) : null,
      ),
      h('div', { class: `ca-sr__cover-shots${desk && phone ? '' : ' ca-sr__cover-shots--one'}` }, desk ? frame(desk) : null, phone ? frame(phone) : null),
    );
  }

  /** The public view: the score, the findings in order of what they cost (three before the email, all of them from its link), and the ending. */
  donePublic(title) {
    const r = this.review;
    const b = r.browser;
    const g = r.gate || { unlocked: true, total: r.findings.length, more: 0, fixFirst: [], ask: null };
    const n = g.total;
    const heading = n ? `${n} ${n === 1 ? 'thing' : 'things'} we'd look at first` : b && b.state === 'done' ? 'We found nothing to fix on the pages we opened.' : 'We found nothing on the pages we read.';
    const full = g.unlocked && n ? `The full review of ${r.host}, with every finding ranked by what we'd fix first.` : null;
    const cover = this.cover(title, heading, full);
    return h(
      'div',
      { class: 'ca-sr__done ca-sr__done--public' },
      cover || title(heading),
      !cover && full ? h('p', { class: 'ca-sr__text', text: full }) : null,
      b && b.note ? h('p', { class: 'ca-sr__text ca-sr__notice', text: b.note }) : null,
      r.score ? this.score(r.score, Boolean(cover)) : null,
      n ? h('ol', { class: 'ca-sr__findings' }, r.findings.map((f, i) => this.finding(f, null, i + 1))) : h('p', { class: 'ca-sr__text', text: "A few checks don't give the store a clean bill of health." }),
      g.more > 0 ? this.gate() : null,
      this.readings(),
      this.ending(),
      // A review opened from its link has no address bar above it: the way to another store is here, at the very end.
      this.linked ? h('p', { class: 'ca-sr__small ca-sr__another' }, h('a', { href: window.location.pathname, text: 'Review another store' })) : null,
    );
  }

  finding(f, saved, number) {
    if (number) saved = {};
    const pick = (value, label) => h('label', { class: 'ca-sr__pick' }, h('input', { type: 'radio', name: `verdict-${f.id}`, value, checked: saved.verdict === value }), h('span', { text: label }));
    const id = `ca-sr-note-${f.id}`;
    const note = h('input', { class: 'ca-field__input ca-sr__note', id, type: 'text', maxlength: '1000', placeholder: 'Why? (optional)', value: saved.note || '' });
    return h(
      'li',
      { class: 'ca-sr__block', 'data-finding': f.id },
      // The team's page asks Right or Wrong beside each finding; the public view numbers them.
      number
        ? h('p', { class: 'ca-eyebrow ca-sr__side', text: String(number).padStart(2, '0') })
        : h(
            'div',
            { class: 'ca-sr__side' },
            h('fieldset', { class: 'ca-sr__picks' }, h('legend', { class: 'ca-sr-only', text: `Is this right? ${f.title}` }), pick('right', 'Right'), pick('wrong', 'Wrong')),
            h('div', { class: 'ca-form ca-sr__note-wrap' }, h('label', { class: 'ca-sr-only', for: id, text: `A note on: ${f.title}` }), note),
          ),
      h(
        'div',
        { class: 'ca-sr__main' },
        h('h3', { class: 'ca-sr__finding', text: f.title }),
        h('p', { class: 'ca-sr__text', text: f.why }),
        h('p', { class: 'ca-sr__text', text: f.change }),
        h('ul', { class: 'ca-sr__evidence' }, f.evidence.map((e) => h('li', {}, safe(e.url) ? h('a', { href: e.url, target: '_blank', rel: 'noopener noreferrer', text: e.page }) : e.page, h('span', { text: e.text })))),
        f.seen && f.seen.shot ? this.picture(f.seen.shot, f.seen.box, f.seen.how === 'cleared' ? 'With the pop-up hidden so the page under it shows' : f.seen.hidden ? 'Scrolled to where it sits, with any pop-up or cookie bar hidden so it shows' : null) : null,
      ),
    );
  }
}

if (!customElements.get('ca-store-review')) customElements.define('ca-store-review', CaStoreReview);
