// ca-store-review.js: <ca-store-review>, the store review (sections/ca-store-review.liquid).
//
//   address -> reading -> the findings, each with Right, Wrong and a note -> what did we miss
//
// The page is live and unlisted so our team can test the review (Danny, 2026-12-17). The brain reviews
// the store (<api>/api/public/store-review; wireframes docs/STORE-REVIEW.md) and keeps the feedback.
// The address field stays where it is, whatever is shown below it, and an earlier review is only ever
// offered as a link. Text from the brain is set with textContent.

const KEY = 'ca-store-review:v1';
const KEEP_DAYS = 14;
const POLL_MS = 900;
const GIVE_UP_MS = 80000;
const PATH = '/api/public/store-review';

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
    this.offerLast();
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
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
    const res = await this.call('POST', PATH, { storeUrl: this.input.value, website: this.form.elements.website.value });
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
    const res = await this.call('GET', `${PATH}/${last.token}`);
    if (this.run !== run) return;
    if (!res.ok || !res.data.review) return this.error('That review has expired. Enter the store again.');
    this.token = last.token;
    this.review = res.data.review;
    this.querySelector('[data-last]').hidden = true;
    this.wait(run);
  }

  wait(run) {
    const since = Date.now();
    this.show(h('div', { class: 'ca-sr__reading' }, h('h2', { class: 'ca-sr__title', tabindex: '-1', text: `Reading ${this.review.host}` }), h('span', { class: 'ca-sr__scan', 'aria-hidden': 'true' })));
    this.say(`Reading ${this.review.host}.`);
    const tick = async () => {
      if (this.run !== run) return;
      if (this.review.state !== 'running') return this.result();
      if (Date.now() - since > GIVE_UP_MS) {
        this.review.state = 'failed';
        return this.result();
      }
      const res = await this.call('GET', `${PATH}/${this.token}`);
      if (this.run !== run) return;
      if (res.ok && res.data.review) this.review = res.data.review;
      this.timer = setTimeout(tick, this.review.state === 'running' ? POLL_MS : 0);
    };
    tick();
  }

  show(node, focus) {
    this.panel.hidden = false;
    this.panel.replaceChildren(node);
    if (!focus) return;
    const title = this.panel.querySelector('.ca-sr__title');
    if (this.panel.getBoundingClientRect().top > window.innerHeight * 0.7) this.panel.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
    if (title) title.focus({ preventScroll: true });
  }

  result() {
    this.busy(this.button, false);
    this.say('');
    const { state, host } = this.review;
    const title = (text) => h('header', {}, h('p', { class: 'ca-eyebrow', text: host }), h('h2', { class: 'ca-sr__title', tabindex: '-1', text }));
    if (state === 'done') return this.show(this.done(title), true);
    const plain = {
      not_shopify: ["This store isn't on Shopify.", h('p', { class: 'ca-sr__text' }, "If you're considering a move, ", h('a', { href: '/products/shopify-migration', text: 'we can show you what that looks like' }), '.')],
      refused: ["This store blocks readers like ours, so there's nothing to review.", null],
      failed: ["We couldn't read this store.", h('p', { class: 'ca-sr__text', text: 'Check the address or try again in a minute.' })],
    }[state] || ["We couldn't read this store.", null];
    this.show(h('div', { class: 'ca-sr__plain' }, title(plain[0]), plain[1]), true);
  }

  done(title) {
    const r = this.review;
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
      const res = await this.call('PATCH', `${PATH}/${this.token}`, { findings, missed: missed.value, name: name.value });
      this.busy(button, false);
      note.classList.toggle('ca-sr__error', !res.ok);
      note.textContent = res.ok ? 'Your feedback is saved. You can edit it and save it again.' : res.data.error || 'Something went wrong on our end. Try again in a minute.';
    });
    return h(
      'div',
      { class: 'ca-sr__done' },
      title(n ? `${n} ${n === 1 ? 'thing' : 'things'} we'd look at first` : 'We found nothing on the pages we read.'),
      n ? list : h('p', { class: 'ca-sr__text', text: "A few checks don't give the store a clean bill of health." }),
      h(
        'section',
        { class: 'ca-sr__block' },
        h('h3', { class: 'ca-eyebrow ca-sr__side', text: 'What we read' }),
        h(
          'div',
          { class: 'ca-sr__main' },
          h('p', { class: 'ca-sr__text' }, r.pages.flatMap((p, i) => [i ? ', ' : '', safe(p.url) ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: p.page }) : p.page])),
          h('p', { class: 'ca-sr__small', text: 'Not yet checked: the first mobile screen, pop-ups, the cart, speed, and whether tracking waits for consent. These need a real browser.' }),
        ),
      ),
      form,
      h('p', { class: 'ca-sr__small ca-sr__book' }, h('a', { href: '/pages/contact#book-a-call', text: 'Book a call' })),
    );
  }

  finding(f, saved) {
    const pick = (value, label) => h('label', { class: 'ca-sr__pick' }, h('input', { type: 'radio', name: `verdict-${f.id}`, value, checked: saved.verdict === value }), h('span', { text: label }));
    const id = `ca-sr-note-${f.id}`;
    const note = h('input', { class: 'ca-field__input ca-sr__note', id, type: 'text', maxlength: '1000', placeholder: 'Why? (optional)', value: saved.note || '' });
    return h(
      'li',
      { class: 'ca-sr__block', 'data-finding': f.id },
      h(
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
      ),
    );
  }
}

if (!customElements.get('ca-store-review')) customElements.define('ca-store-review', CaStoreReview);
