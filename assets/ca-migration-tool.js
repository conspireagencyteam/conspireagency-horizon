// ca-migration-tool.js — <ca-migration-tool>, the tool that leads the migration page
// (sections/ca-migration-tool.liquid).
//
//   address -> reading the store -> seven short questions, one at a time, all skippable
//   -> the plan -> your details -> the whole plan
//
// The brain reads the store and writes the plan (<api>/api/public/estimate/*, path "migration";
// wireframes docs/ESTIMATE-FLOW.md, "The migration path"). This file only shows it. It never
// receives a price, so it can never show one. Text from the brain is set with textContent.

const KEY = 'ca-migration:v1';
const KEEP_DAYS = 14;
const POLL_MS = 900;
const GIVE_UP_MS = 45000;
/** Long enough to read what was found, short enough not to be a wait. */
const FOUND_MS = 1400;

const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const number = (n) => Number(n).toLocaleString('en-US');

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

function remember(value) {
  try {
    if (value) window.localStorage.setItem(KEY, JSON.stringify({ ...value, at: Date.now() }));
    else window.localStorage.removeItem(KEY);
  } catch (e) {
    // private mode: it still works, it just cannot resume
  }
}

function remembered() {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) || 'null');
    return v && v.token && Date.now() - (v.at || 0) < KEEP_DAYS * 86400000 ? v : null;
  } catch (e) {
    return null;
  }
}

function utm() {
  const q = new URLSearchParams(window.location.search);
  const out = {};
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid']) if (q.get(k)) out[k] = q.get(k);
  return Object.keys(out).length ? out : undefined;
}

class CaMigrationTool extends HTMLElement {
  connectedCallback() {
    if (this.started) return;
    this.started = true;
    this.api = (this.dataset.api || '').replace(/\/$/, '');
    // Local testing only: ?api=http://localhost:3125 points the tool at a local brain. Ignored on the live site.
    const host = window.location.hostname;
    const override = new URLSearchParams(window.location.search).get('api');
    if (override && (host === '127.0.0.1' || host === 'localhost')) this.api = override.replace(/\/$/, '');
    this.form = this.querySelector('[data-start]');
    this.panel = this.querySelector('[data-panel]');
    this.statusEl = this.querySelector('[data-status]');
    this.answers = {};
    this.at = 0;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.start();
    });
    this.resume();
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
  }

  async call(method, path, body) {
    let res;
    try {
      res = await fetch(this.api + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' });
    } catch (e) {
      return { ok: false, status: 0, data: { error: "We couldn't reach our server. Check your connection and try again." } };
    }
    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      data = {};
    }
    return { ok: res.ok, status: res.status, data };
  }

  say(text) {
    this.statusEl.textContent = text || '';
  }

  track(step) {
    if (window.gtag) window.gtag('event', 'migration_step', { step });
  }

  // ── The address ──────────────────────────────────────────────────────────

  fieldError(text) {
    const error = this.form.querySelector('[data-error]');
    const input = this.form.querySelector('input[name="storeUrl"]');
    error.textContent = text || '';
    error.hidden = !text;
    if (text) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    if (text) input.focus();
  }

  busy(button, on) {
    button.disabled = on;
    button.classList.toggle('is-busy', on);
  }

  async start() {
    const input = this.form.querySelector('input[name="storeUrl"]');
    const button = this.form.querySelector('button[type="submit"]');
    this.fieldError('');
    if (!input.value.trim()) return this.fieldError('Enter your store address, like yourbrand.com.');
    this.busy(button, true);
    const res = await this.call('POST', '/api/public/estimate/requests', {
      path: 'migration',
      answers: { storeUrl: input.value },
      website: this.form.querySelector('input[name="website"]').value,
      referrer: document.referrer || undefined,
      utm: utm(),
    });
    this.busy(button, false);
    if (!res.ok || !res.data.request) {
      const errors = res.data.errors || {};
      return this.fieldError(errors.storeUrl || res.data.error || 'Something went wrong on our end. Try again in a minute.');
    }
    this.token = res.data.token;
    this.answers = {};
    this.at = 0;
    remember({ token: this.token });
    this.take(res.data.request);
    this.track('start');
    this.reading();
  }

  async resume() {
    const saved = remembered();
    if (!saved) return;
    const res = await this.call('GET', `/api/public/estimate/requests/${saved.token}`);
    if (!res.ok || !res.data.request || res.data.request.path !== 'migration') return remember(null);
    // Somebody may have typed a new address while the saved one loaded.
    if (this.token) return;
    this.token = saved.token;
    this.take(res.data.request);
    if (this.request.scan.state === 'running') this.reading({ quiet: true });
    else this.next({ quiet: true });
  }

  take(request) {
    this.request = request;
    this.answers = { ...(request.answers || {}), ...this.answers };
  }

  get host() {
    try {
      return new URL(this.request.answers.storeUrl).hostname.replace(/^www\./, '');
    } catch (e) {
      return 'Your store';
    }
  }

  restart() {
    remember(null);
    clearTimeout(this.timer);
    this.token = null;
    this.request = null;
    this.answers = {};
    this.panel.replaceChildren();
    this.panel.hidden = true;
    this.form.hidden = false;
    this.say('');
    this.form.querySelector('input[name="storeUrl"]').focus();
  }

  show(node, { quiet = false, focus = null } = {}) {
    this.form.hidden = true;
    this.panel.hidden = false;
    this.panel.replaceChildren(node);
    if (quiet) return;
    const top = this.panel.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.6) this.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
    const el = focus ? this.panel.querySelector(focus) : null;
    if (el) el.focus({ preventScroll: true });
  }

  again() {
    return h('button', { type: 'button', class: 'ca-mt__link', text: 'Try another store', onclick: () => this.restart() });
  }

  // ── Reading the store ────────────────────────────────────────────────────

  reading({ quiet = false } = {}) {
    this.readingSince = Date.now();
    this.lines = {};
    const line = (key, label) => {
      const value = h('span', { class: 'ca-mt__found', text: '' });
      const row = h('li', { class: 'ca-mt__line' }, h('span', { class: 'ca-mt__line-label', text: label }), value);
      this.lines[key] = { row, value };
      return row;
    };
    this.show(
      h(
        'div',
        { class: 'ca-mt__reading' },
        h('p', { class: 'ca-eyebrow', text: 'Reading your store' }),
        h('h2', { class: 'ca-mt__title', tabindex: '-1', text: this.host }),
        h('ul', { class: 'ca-mt__lines' }, line('platform', 'Platform'), line('size', 'Size'), line('tools', 'Tools'), line('products', 'Product pages')),
      ),
      { quiet, focus: '.ca-mt__title' },
    );
    this.say('Reading your store.');
    this.poll();
  }

  found(key, text) {
    const l = this.lines && this.lines[key];
    if (!l || l.row.classList.contains('is-found')) return;
    l.value.textContent = text;
    l.row.classList.add('is-found');
  }

  async poll() {
    const { scan, plan } = this.request;
    if (scan.platform === 'other') this.found('platform', scan.platformName || 'Not Shopify');
    if (scan.platform === 'shopify') this.found('platform', 'Shopify');
    if (scan.state === 'done' || scan.state === 'failed') {
      if (plan) {
        const c = plan.counts;
        this.found('size', c.products ? `${c.partial ? 'At least ' : ''}${number(c.products)} products` : c.addresses ? `${number(c.addresses)} web addresses` : 'Not visible from outside');
        const tools = plan.rows.length - 2;
        this.found('tools', tools > 0 ? `${tools} we could see` : 'None we could see');
        this.found('products', plan.productPages ? `${plan.productPages.read} read` : 'Not visible from outside');
      }
      this.say('');
      this.timer = setTimeout(() => this.next(), plan && !reduceMotion() ? FOUND_MS : 0);
      return;
    }
    if (Date.now() - this.readingSince > GIVE_UP_MS) {
      this.request.scan.state = 'failed';
      this.next();
      return;
    }
    this.timer = setTimeout(async () => {
      const res = await this.call('GET', `/api/public/estimate/requests/${this.token}`);
      if (res.ok && res.data.request) this.take(res.data.request);
      this.poll();
    }, POLL_MS);
  }

  /** What comes after the store is read, or on coming back: the questions until they are done, then the plan. */
  async next(opts = {}) {
    if (this.request.scan.platform === 'shopify') return this.onShopify(opts);
    const complete = this.request.complete || [];
    if (complete.includes('move')) return this.plan(opts);
    if (!this.questions) {
      const cfg = await this.call('GET', '/api/public/estimate/config');
      const step = cfg.ok && (cfg.data.migrationSteps || []).find((s) => s.id === 'move');
      const details = cfg.ok && (cfg.data.migrationSteps || []).find((s) => s.id === 'details');
      this.allQuestions = step ? step.questions : [];
      this.detailQuestions = details ? details.questions : [];
      this.questions = this.allQuestions.filter((q) => !(q.showIf && q.showIf.scan === 'no_count') || typeof this.request.scan.productCount !== 'number');
    }
    if (!this.questions.length) return this.plan(opts);
    this.ask(opts);
  }

  // ── The questions ────────────────────────────────────────────────────────

  ask(opts = {}) {
    const q = this.questions[this.at];
    const many = q.kind === 'multi';
    // A store that keeps us out has no plan to skip to: its answers go to us instead.
    const plan = Boolean(this.request.plan);
    const current = this.answers[q.id];
    const choices = h('div', { class: 'ca-estimate__choices' });
    const form = h(
      'form',
      { class: 'ca-mt__ask', novalidate: true },
      h('p', { class: 'ca-eyebrow', text: `Question ${this.at + 1} of ${this.questions.length}` }),
      !plan && this.at === 0 ? h('p', { class: 'ca-mt__help', text: "We couldn't read your store from outside, so we'll ask instead." }) : null,
      h(
        'fieldset',
        { class: 'ca-estimate__q', 'aria-describedby': q.help ? 'ca-mt-help' : null },
        h('legend', { class: 'ca-mt__title', tabindex: '-1', text: q.label }),
        q.help || many ? h('p', { class: 'ca-mt__help', id: 'ca-mt-help', text: [q.help, many ? 'Pick as many as you like.' : ''].filter(Boolean).join(' ') }) : null,
        choices,
      ),
    );
    q.options.forEach((o, i) => {
      const checked = many ? Array.isArray(current) && current.includes(o.value) : current === o.value;
      choices.append(h('label', { class: 'ca-estimate__choice' }, h('input', { type: many ? 'checkbox' : 'radio', name: q.id, value: o.value, id: `ca-mt-${q.id}-${i}`, checked }), h('span', { text: o.label })));
    });
    const button = h('button', { type: 'submit', class: 'ca-button', text: this.at === this.questions.length - 1 ? (plan ? 'See the plan' : 'Finish') : 'Next' });
    form.append(
      h(
        'div',
        { class: 'ca-mt__nav' },
        h('div', { class: 'ca-mt__nav-side' }, this.at > 0 ? h('button', { type: 'button', class: 'ca-mt__link', text: 'Back', onclick: () => this.step(-1) }) : null, h('button', { type: 'button', class: 'ca-mt__link', text: plan ? 'Skip to the plan' : 'Skip the questions', onclick: (e) => this.saveMove(e.currentTarget) })),
        button,
      ),
    );
    form.addEventListener('change', () => {
      const picked = [...form.querySelectorAll('input:checked')].map((i) => i.value);
      if (many) {
        // "None of these" and a pick say opposite things: the later one wins.
        const last = picked.includes('none') && picked.length > 1;
        if (last) {
          const keep = Array.isArray(this.answers[q.id]) && this.answers[q.id].includes('none') ? picked.filter((v) => v !== 'none') : ['none'];
          form.querySelectorAll('input').forEach((i) => {
            i.checked = keep.includes(i.value);
          });
          this.answers[q.id] = keep;
        } else if (picked.length) this.answers[q.id] = picked;
        else delete this.answers[q.id];
      } else this.answers[q.id] = picked[0];
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (this.at === this.questions.length - 1) this.saveMove(button);
      else this.step(1);
    });
    this.show(form, { ...opts, focus: 'legend' });
  }

  step(by) {
    this.at += by;
    this.ask();
  }

  async saveMove(button) {
    this.busy(button, true);
    const body = {};
    for (const q of this.questions) if (this.answers[q.id] !== undefined) body[q.id] = this.answers[q.id];
    const res = await this.call('PATCH', `/api/public/estimate/requests/${this.token}`, { step: 'move', answers: body });
    this.busy(button, false);
    if (!res.ok || !res.data.request) return this.say(res.data.error || 'Something went wrong on our end. Try again in a minute.');
    this.say('');
    this.take(res.data.request);
    this.track('plan');
    this.plan();
  }

  // ── The plan ─────────────────────────────────────────────────────────────

  bookLink(text = 'Book a call') {
    return h('a', { class: 'button size-style', href: this.dataset.book || '#book-a-call', text });
  }

  head(eyebrow, title, text) {
    return h('header', { class: 'ca-mt__head' }, h('p', { class: 'ca-eyebrow', text: eyebrow }), h('h2', { class: 'ca-mt__title ca-mt__title--lg', tabindex: '-1', text: title }), text ? h('p', { class: 'ca-mt__lede', text }) : null);
  }

  onShopify(opts) {
    this.track('on_shopify');
    this.show(h('div', { class: 'ca-mt__plain' }, this.head(this.host, "You're already on Shopify.", "There's nothing to move. If your question is about the store itself, we can talk it through on a call."), h('div', { class: 'ca-mt__nav' }, this.again(), this.bookLink())), { ...opts, focus: '.ca-mt__title' });
  }

  async plan(opts = {}) {
    const { plan } = this.request;
    const whole = (this.request.complete || []).includes('details');
    if (!this.detailQuestions) {
      const cfg = await this.call('GET', '/api/public/estimate/config');
      const details = cfg.ok && (cfg.data.migrationSteps || []).find((s) => s.id === 'details');
      this.detailQuestions = details ? details.questions : [];
    }
    if (!plan) {
      const text = whole ? "Thank you. We'll review your store ourselves and come prepared for the call." : "Some stores block readers like ours. That's fine. Leave your details and we'll review your store ourselves.";
      this.show(h('div', { class: 'ca-mt__plain' }, this.head(this.host, "We couldn't read your store from outside.", text), whole ? null : this.details('Send us your store'), h('div', { class: 'ca-mt__nav' }, this.again(), this.bookLink())), { ...opts, focus: '.ca-mt__title' });
      return;
    }
    const c = plan.counts;
    const facts = [
      ['Today', this.request.scan.platformName || 'Another platform'],
      c.products ? ['Products', `${c.partial ? 'At least ' : ''}${number(c.products)}`] : null,
      c.categories ? ['Categories', number(c.categories)] : null,
      c.addresses ? ['Web addresses', number(c.addresses)] : null,
    ].filter(Boolean);
    const root = h(
      'div',
      { class: 'ca-mt__plan' },
      this.head('Your move to Shopify', this.host),
      h('dl', { class: 'ca-mt__facts' }, facts.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v })))),
      plan.weeks ? this.block('Timeline', h('p', { class: 'ca-mt__weeks', text: plan.weeks }), plan.weeksNote ? h('p', { class: 'ca-mt__note', text: plan.weeksNote }) : null) : null,
      this.block('What each part becomes', this.table(plan.rows), h('p', { class: 'ca-mt__note', text: "Here's what we could see from outside. We'll cover anything else you run on the call." })),
      plan.productPages ? this.block('Your product pages', h('p', { class: 'ca-mt__text', text: plan.productPages.text }), plan.productPages.found.length ? this.signals(plan.productPages) : null) : null,
      this.block(whole ? 'What to watch for' : `${plan.watch.length} things to watch for`, h('ol', { class: 'ca-mt__watch' }, plan.watch.map((w) => h('li', {}, h('h4', { class: 'ca-mt__watch-title', text: w.title }), h('p', { class: 'ca-mt__text', text: w.text }))))),
      whole ? null : this.block('The whole plan', h('p', { class: 'ca-mt__text', text: this.moreText(plan) }), this.details('See the whole plan')),
      h('div', { class: 'ca-mt__nav ca-mt__nav--end' }, this.again(), this.bookLink()),
    );
    this.show(root, { ...opts, focus: '.ca-mt__title' });
  }

  moreText(plan) {
    const n = plan.moreToWatch;
    const parts = [];
    if (n > 0) parts.push(`${n} more ${n === 1 ? 'thing' : 'things'} to watch for`);
    if (plan.productPages) parts.push('what we found on each product page');
    return parts.length ? `There ${n === 1 || !n ? 'is' : 'are'} ${parts.join(', and ')}.` : "Tell us who you are and we'll go through it with you.";
  }

  block(title, ...children) {
    return h('section', { class: 'ca-mt__block' }, h('h3', { class: 'ca-eyebrow ca-mt__block-title', text: title }), h('div', { class: 'ca-mt__block-body' }, children));
  }

  table(rows) {
    return h(
      'table',
      { class: 'ca-mt__table' },
      h('thead', {}, h('tr', {}, ['Job', 'Today', 'On Shopify'].map((t) => h('th', { scope: 'col', text: t })))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('th', { scope: 'row', text: r.job }), h('td', { 'data-label': 'Today', text: r.today }), h('td', { 'data-label': 'On Shopify' }, h('span', { class: `ca-mt__outcome ca-mt__outcome--${r.outcome}`, text: r.outcomeLabel }), h('span', { class: 'ca-mt__row-note', text: r.note }))))),
    );
  }

  signals(p) {
    return h('div', {}, h('ul', { class: 'ca-mt__signals' }, p.found.map((f) => h('li', {}, h('span', { text: f.label }), h('span', { text: `${f.count} of ${p.read}` })))), p.note ? h('p', { class: 'ca-mt__note', text: p.note }) : null);
  }

  // ── The details ──────────────────────────────────────────────────────────

  details(label) {
    const form = h('form', { class: 'ca-mt__details ca-form', novalidate: true });
    for (const q of this.detailQuestions || []) {
      const id = `ca-mt-${q.id}`;
      const error = h('p', { class: 'ca-mt__error', id: `${id}-error`, hidden: true });
      const name = q.label + (q.optional ? ' (optional)' : '');
      let control;
      if (q.kind === 'single') {
        control = h('select', { class: 'ca-field__input', id, name: q.id, 'aria-describedby': `${id}-error` }, h('option', { value: '', text: 'Choose one' }), q.options.map((o) => h('option', { value: o.value, text: o.label })));
      } else {
        control = h('input', { class: 'ca-field__input', id, name: q.id, type: q.kind === 'email' ? 'email' : 'text', autocomplete: q.kind === 'email' ? 'email' : 'name', placeholder: q.placeholder, maxlength: q.maxLength, 'aria-describedby': `${id}-error` });
      }
      if (typeof this.answers[q.id] === 'string') control.value = this.answers[q.id];
      form.append(h('div', { class: 'ca-field ca-mt__field', 'data-q': q.id }, h('label', { class: 'ca-field__label', for: id, text: name }), q.kind === 'single' ? h('span', { class: 'ca-field__select' }, control) : control, error));
    }
    const button = h('button', { type: 'submit', class: 'ca-button', text: label });
    const status = h('p', { class: 'ca-mt__error ca-mt__field--full', role: 'alert', hidden: true });
    form.append(status, h('div', { class: 'ca-mt__field--full' }, button));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {};
      for (const q of this.detailQuestions) {
        const v = form.elements[q.id].value.trim();
        if (v) body[q.id] = v;
        this.answers[q.id] = v || undefined;
      }
      this.busy(button, true);
      const res = await this.call('PATCH', `/api/public/estimate/requests/${this.token}`, { step: 'details', answers: body });
      this.busy(button, false);
      const errors = res.data.errors || {};
      let first = null;
      for (const q of this.detailQuestions) {
        const error = form.querySelector(`[id="ca-mt-${q.id}-error"]`);
        error.textContent = errors[q.id] || '';
        error.hidden = !errors[q.id];
        const control = form.elements[q.id];
        if (errors[q.id]) {
          control.setAttribute('aria-invalid', 'true');
          first = first || control;
        } else control.removeAttribute('aria-invalid');
      }
      if (first) return first.focus();
      if (!res.ok || !res.data.request) {
        status.textContent = res.data.error || 'Something went wrong on our end. Try again in a minute.';
        status.hidden = false;
        return;
      }
      this.take(res.data.request);
      this.track('details');
      this.plan();
    });
    return form;
  }
}

if (!customElements.get('ca-migration-tool')) customElements.define('ca-migration-tool', CaMigrationTool);
