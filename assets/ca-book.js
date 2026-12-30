/*
  ca-book.js: the booking module in sections/ca-booking.liquid (Danny, 2026-12-16).

  The calendar comes first: a day from the next two weeks of open days ("More dates" shows the
  weeks after), then a time, then the questions one small step at a time, exactly as the contact
  form asks them, then "Book the call". The brain books it through Calendly's API
  (projects.conspireagency.com /api/public/booking/{times,start,book}; wireframes
  src/lib/sales/booking-module), so a visitor never meets Calendly's form or its robot check.
  Every submit books; the brain only flags a poor fit for a person.

  - The times and the questions come from the brain (GET times), which answers at once with the last
    known times and their age. When those are over two minutes old the live ones are asked for
    behind them (fresh=1) and swapped in, so nobody waits on Calendly (Danny, 2026-12-21: 5 to 10
    seconds on the contact page). If the first request fails, the section falls
    back to the Calendly embed it used to show (<ca-calendly>, defined in the section's script).
  - Once the email and name are in, the brain makes the lead (POST start), so a visitor who leaves
    before booking is still a lead.
  - A booked call fires `ca:booking-scheduled` on document (snippets/ca-lead-tracking reports it)
    and, when the section's setting is on, shows "what to expect" (window.caBookingShowBooked).
  - JSON is posted as text/plain, so the browser sends it without asking first (as the contact form).
*/
(function () {
  if (window.customElements.get('ca-book')) return;

  var DAY_MS = 86400000;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function visitorZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'; } catch (e) { return 'America/New_York'; }
  }

  function fmt(iso, tz, opts) {
    try { return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: tz }, opts)).format(new Date(iso)); } catch (e) { return iso; }
  }

  function dayKey(iso, tz) {
    // The visitor's own calendar day, as a key for grouping (equality only).
    return fmt(iso, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/[^\d-]/g, '-');
  }

  function zoneLabel(tz) {
    try {
      var parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'long' }).formatToParts(new Date());
      var name = parts.filter(function (p) { return p.type === 'timeZoneName'; })[0];
      return name ? name.value : tz;
    } catch (e) { return tz; }
  }

  function firstTouch() {
    try {
      var t = JSON.parse(localStorage.getItem('ca_first_touch') || 'null');
      if (t) return { source: t.source || '', medium: t.medium || '', campaign: t.campaign || '', landing: t.landing || '', referrer: t.referrer || '' };
    } catch (e) { /* none */ }
    return null;
  }

  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; }); });
  }

  var EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[a-z]{2,}$/i;
  var HOST_RE = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/?#].*)?$/i;

  function budgetGroup(lookingFor) {
    var v = String(lookingFor || '').toLowerCase();
    if (/ongoing|fractional/.test(v)) return 'team';
    if (/build|migrat/.test(v)) return 'build';
    if (/project/.test(v)) return 'project';
    return null;
  }

  class CaBook extends HTMLElement {
    connectedCallback() {
      if (this.dataset.ready) return;
      if (!('IntersectionObserver' in window) || (window.Shopify && window.Shopify.designMode)) return this.init();
      // Where the calendar is what they came for, it loads straight away.
      if (/^\/pages\/contact\/?$/.test(window.location.pathname) || window.location.hash === '#book-a-call') return this.init();
      var self = this;
      this._io = new IntersectionObserver(function (entries) {
        if (!entries.some(function (e) { return e.isIntersecting; })) return;
        self._io.disconnect();
        self.init();
      }, { rootMargin: '1600px 0px' });
      this._io.observe(this);
      // The times also load once the page has finished loading and the browser is idle, so they
      // are ready before anyone scrolls down (one small JSON request, after everything else; a
      // cold one can take a few seconds). Skipped when the visitor asked to save data: then the
      // scroll trigger above is the only one.
      var conn = navigator.connection;
      if (conn && conn.saveData) return;
      var start = function () {
        self._idle = (window.requestIdleCallback || function (fn) { return setTimeout(fn, 1); })(function () {
          if (self._io) self._io.disconnect();
          self.init();
        }, { timeout: 4000 });
      };
      var later = function () { self._wait = setTimeout(start, 1500); };
      if (document.readyState === 'complete') later();
      else window.addEventListener('load', later, { once: true });
    }

    disconnectedCallback() {
      if (this._io) this._io.disconnect();
      if (this._wait) clearTimeout(this._wait);
      if (this._idle && window.cancelIdleCallback) window.cancelIdleCallback(this._idle);
    }

    init() {
      if (this.dataset.ready) return;
      this.dataset.ready = '1';
      this.api = (this.dataset.api || 'https://projects.conspireagency.com').replace(/\/$/, '');
      this.tz = visitorZone();
      this.state = { step: 'day', day: null, slot: null, shownDays: 14, answers: {}, errors: {}, notice: '', busy: false, started: false };
      this.innerHTML = this.skeleton();
      var self = this;
      var url = this.api + '/api/public/booking/times?event=' + encodeURIComponent(this.dataset.event || '');
      fetch(url)
        .then(function (r) { if (!r.ok) throw new Error('times ' + r.status); return r.json(); })
        .then(function (data) {
          if (!data || !data.form || !Array.isArray(data.slots)) throw new Error('times shape');
          self.data = data;
          self.data.slots = self.upcoming(data.slots);
          self.render();
          if (data.asOf && Date.now() - Date.parse(data.asOf) > 120000) self.refresh(url);
        })
        .catch(function () { self.fallback(); });
    }

    upcoming(slots) {
      var now = Date.now();
      return slots.filter(function (iso) { return Date.parse(iso) > now; });
    }

    // The live times, behind the ones already showing. Someone answering the questions is not
    // interrupted: a time that has gone is caught when they book. If this fails, what shows stays.
    refresh(url) {
      var self = this;
      fetch(url + '&fresh=1')
        .then(function (r) { if (!r.ok) throw new Error('times ' + r.status); return r.json(); })
        .then(function (data) {
          var s = self.state;
          if (!data || !Array.isArray(data.slots) || s.busy || s.step === 'done') return;
          var slots = self.upcoming(data.slots);
          if (slots.join() === self.data.slots.join()) return;
          self.data.slots = slots;
          if (s.step !== 'day') return;
          if (s.slot && slots.indexOf(s.slot) === -1) {
            s.slot = null;
            s.notice = 'That time was just taken. Pick another.';
          }
          var el = self.contains(document.activeElement) ? document.activeElement : null;
          var key = el && ['day', 'slot', 'act'].filter(function (k) { return el.dataset[k]; })[0];
          var again = key && '[data-' + key + '="' + el.dataset[key] + '"]';
          self.render(false);
          var target = again && self.querySelector(again);
          if (el && !target) target = self.querySelector('[data-ca-book-focus]');
          if (target) target.focus({ preventScroll: true });
        })
        .catch(function () { /* the times already showing stay */ });
    }

    // While the times load (all four weeks come in one request, so More dates and switching days
    // never wait): placeholders in the real layout, a day row and two rows of times.
    skeleton() {
      var chips = '';
      var pills = '';
      for (var i = 0; i < 6; i++) chips += '<li><span class="ca-book__sk ca-book__sk--day"></span></li>';
      for (var j = 0; j < 12; j++) pills += '<li><span class="ca-book__sk ca-book__sk--time"></span></li>';
      return '<div class="ca-book__body" aria-busy="true">' +
        '<div class="ca-book__head"><h3 class="ca-book__title">' + esc(this.dataset.title || 'Book a call') + '</h3>' +
        '<p class="ca-book__muted" role="status">Finding open times\u2026</p></div>' +
        '<ul class="ca-book__days ca-book__days--sk" aria-hidden="true">' + chips + '</ul>' +
        '<span class="ca-book__sk ca-book__sk--label" aria-hidden="true"></span>' +
        '<ul class="ca-book__times" aria-hidden="true">' + pills + '</ul></div>';
    }

    // The brain could not be reached: show the Calendly embed the section used to show.
    fallback() {
      var url = this.dataset.fallback;
      if (!url) {
        this.innerHTML = '<div class="ca-book__body"><p class="ca-book__muted">The calendar could not load. Email <a href="mailto:hello@conspireagency.com">hello@conspireagency.com</a> and we will find a time.</p></div>';
        return;
      }
      var el = document.createElement('ca-calendly');
      el.className = 'ca-booking__embed';
      el.setAttribute('data-url', url);
      el.style.minWidth = '320px';
      el.style.height = (this.dataset.fallbackHeight || 700) + 'px';
      this.replaceChildren(el);
      this.classList.add('ca-book--fallback');
    }

    days() {
      var tz = this.tz;
      var map = {};
      var order = [];
      this.data.slots.forEach(function (iso) {
        var k = dayKey(iso, tz);
        if (!map[k]) { map[k] = []; order.push(k); }
        map[k].push(iso);
      });
      return order.map(function (k) { return { key: k, slots: map[k] }; });
    }

    // ----- rendering ---------------------------------------------------------

    render(focus) {
      var s = this.state;
      var html;
      if (s.step === 'day') html = this.dayStep();
      else if (s.step === 'time') html = this.timeStep();
      else if (s.step === 'done') html = this.doneStep();
      else html = this.questionStep();
      this.innerHTML = '<div class="ca-book__body">' + html + '</div><p class="visually-hidden" role="status" data-ca-book-live></p>';
      this.bind();
      if (focus !== false) {
        var h = this.querySelector('[data-ca-book-focus]');
        if (h && this._rendered) h.focus({ preventScroll: true });
      }
      this._rendered = true;
    }

    header(title, sub) {
      return '<div class="ca-book__head"><h3 class="ca-book__title" tabindex="-1" data-ca-book-focus>' + esc(title) + '</h3>' + (sub ? '<p class="ca-book__muted">' + sub + '</p>' : '') + '</div>';
    }

    picked() {
      var s = this.state;
      if (!s.slot) return '';
      return '<p class="ca-book__picked"><span>' + esc(fmt(s.slot, this.tz, { weekday: 'short', month: 'short', day: 'numeric' })) + ' at ' + esc(fmt(s.slot, this.tz, { hour: 'numeric', minute: '2-digit' })) +
        '</span><button type="button" class="ca-book__link" data-act="change">Change</button></p>';
    }

    notice() {
      return this.state.notice ? '<p class="ca-book__notice" role="alert">' + esc(this.state.notice) + '</p>' : '';
    }

    // The first screen: the days as chips with the soonest selected, its times showing, and once a
    // time is chosen a full-width "Continue with ..." button (Danny, 2026-12-16: it must look like
    // something you tap, not page text).
    dayStep() {
      var days = this.days();
      var d = this.data;
      var s = this.state;
      var tz = this.tz;
      var title = this.dataset.title || 'Book a ' + (d.duration || 30) + '-minute call';
      if (!days.length) {
        return this.header(title) + '<p class="ca-book__muted">There are no open times in the next four weeks. Email <a href="mailto:hello@conspireagency.com">hello@conspireagency.com</a> and we will find one.</p>';
      }
      if (!s.day || !days.some(function (x) { return x.key === s.day; })) s.day = days[0].key;
      var limit = Date.now() + s.shownDays * DAY_MS;
      var shown = days.filter(function (day, i) { return i < 5 || Date.parse(day.slots[0]) < limit || day.key === s.day; });
      var more = shown.length < days.length;
      var chips = shown.map(function (day, i) {
        var first = day.slots[0];
        var on = day.key === s.day;
        return '<li><button type="button" class="ca-book__day' + (on ? ' is-on' : '') + '" data-day="' + esc(day.key) + '" aria-pressed="' + on + '">' +
          '<span class="ca-book__day-name">' + esc(fmt(first, tz, { weekday: 'short' })) + '</span>' +
          '<span class="ca-book__day-date">' + esc(fmt(first, tz, { month: 'short', day: 'numeric' })) + '</span>' +
          (i === 0 ? '<span class="ca-book__soonest">Soonest</span>' : '') + '</button></li>';
      }).join('') + (more ? '<li><button type="button" class="ca-book__day ca-book__day--more" data-act="more">More dates</button></li>' : '');
      var day = days.filter(function (x) { return x.key === s.day; })[0];
      // Morning and afternoon on their own rows (Danny, 2026-12-17), by the hour in the visitor's zone.
      var pill = function (iso) {
        var on = iso === s.slot;
        return '<li><button type="button" class="ca-book__time' + (on ? ' is-on' : '') + '" data-slot="' + esc(iso) + '" aria-pressed="' + on + '">' + esc(fmt(iso, tz, { hour: 'numeric', minute: '2-digit' })) + '</button></li>';
      };
      var hourOf = function (iso) { var h = Number(fmt(iso, tz, { hour: 'numeric', hourCycle: 'h23' })); return isNaN(h) ? new Date(iso).getHours() : h % 24; };
      var periods = [['Morning', day.slots.filter(function (iso) { return hourOf(iso) < 12; })], ['Afternoon', day.slots.filter(function (iso) { return hourOf(iso) >= 12; })]];
      var times = periods.filter(function (p) { return p[1].length; }).map(function (p) {
        return '<div class="ca-book__period"><p class="ca-book__period-label">' + p[0] + '</p>' +
          '<ul class="ca-book__times" aria-label="' + p[0] + ' times">' + p[1].map(pill).join('') + '</ul></div>';
      }).join('');
      var onContact = /^\/pages\/contact\/?$/.test(window.location.pathname);
      var write = '<p class="ca-book__write">Prefer to write? <a href="' + (onContact ? '#send-a-message' : '/pages/contact') + '">Send us a message</a> instead.</p>';
      var chosen = s.slot && day.slots.indexOf(s.slot) !== -1;
      return this.header(title, 'Times are in ' + esc(zoneLabel(tz)) + '.') + this.notice() +
        '<ul class="ca-book__days" aria-label="Days with open times">' + chips + '</ul>' +
        '<p class="ca-book__times-label">' + esc(fmt(day.slots[0], tz, { weekday: 'long', month: 'long', day: 'numeric' })) + '</p>' +
        times +
        (chosen ? '<button type="button" class="ca-book__go" data-act="go">Continue with ' + esc(fmt(s.slot, tz, { weekday: 'short', month: 'short', day: 'numeric' })) + ', ' + esc(fmt(s.slot, tz, { hour: 'numeric', minute: '2-digit' })) + '</button>' : '') +
        write;
    }

    timeStep() {
      this.state.step = 'day';
      return this.dayStep();
    }

    questionStep() {
      var s = this.state;
      var steps = this.data.form.steps;
      var i = steps.map(function (x) { return x.key; }).indexOf(s.step);
      var step = steps[i];
      var last = i === steps.length - 1;
      var self = this;
      var fields = step.fields.map(function (f) { return self.field(f); }).join('');
      var titles = { you: 'Where should we send the invite?', store: 'Which store is it for?', need: 'Your project', size: 'About the business' };
      return this.picked() +
        this.header(titles[step.key] || 'A few quick questions', 'Step ' + (i + 1) + ' of ' + steps.length) + this.notice() +
        '<form class="ca-form ca-book__form" novalidate data-step="' + esc(step.key) + '">' +
        '<div class="ca-book__hp" aria-hidden="true"><label>Leave this empty <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>' +
        fields +
        '<div class="ca-book__actions">' +
        (i > 0 ? '<button type="button" class="ca-book__link" data-act="prev">Back</button>' : '<span></span>') +
        '<button type="submit" class="button ca-book__next"' + (s.busy ? ' disabled' : '') + '>' + (last ? (s.busy ? 'Booking' : 'Book the call') : 'Continue') + '</button>' +
        '</div></form>';
    }

    field(f) {
      var s = this.state;
      var v = s.answers[f.key] || '';
      var err = s.errors[f.key];
      var id = 'cabk-' + f.key + '-' + (this.dataset.section || '');
      var errHtml = err ? '<p class="ca-book__error" id="' + id + '-err">' + esc(err) + '</p>' : '';
      var describe = err ? ' aria-describedby="' + id + '-err" aria-invalid="true"' : '';
      if (f.kind === 'budget') {
        var group = budgetGroup(s.answers.lookingFor);
        if (!group) return '';
        var b = this.data.form.budgets[group];
        if (b.range) return this.range(b, s.answers.budget, id, err);
        return this.pills('budget', b.label, b.options, s.answers.budget, err, f.required);
      }
      if (f.kind === 'select') return this.pills(f.key, f.label, f.options, v, err, f.required);
      if (f.kind === 'textarea') {
        f = this.worded(f);
        return (f.hint ? '<p class="ca-book__muted" id="' + id + '-hint">' + esc(f.hint) + '</p>' : '') + '<div class="ca-field ca-field--full"><label class="ca-field__label" for="' + id + '">' + esc(f.label) + '</label>' +
          '<textarea class="ca-field__input ca-book__textarea" id="' + id + '" name="' + esc(f.key) + '" rows="3" maxlength="2000"' + (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '') + (f.required ? ' required' : '') + describe + '>' + esc(v) + '</textarea>' + errHtml + '</div>';
      }
      var type = f.kind === 'email' ? 'email' : 'text';
      var auto = f.key === 'email' ? 'email' : f.key === 'name' ? 'name' : f.key === 'store' ? 'url' : 'off';
      return '<div class="ca-field ca-field--full"><label class="ca-field__label" for="' + id + '">' + esc(f.label) + '</label>' +
        '<input class="ca-field__input" id="' + id + '" name="' + esc(f.key) + '" type="' + type + '" autocomplete="' + auto + '"' +
        (f.key === 'store' ? ' inputmode="url" autocapitalize="off"' : '') + (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '') +
        ' value="' + esc(v) + '"' + (f.required ? ' required' : '') + describe + '>' + errHtml + '</div>';
    }

    // A text question can read differently for one answer to "What are you looking for?" (f.project, f.migration).
    worded(f) {
      var need = this.state.answers.lookingFor;
      var own = f[/migrat/i.test(need || '') ? 'migration' : budgetGroup(need)];
      return own ? Object.assign({}, f, own) : f;
    }

    // The budget as a range with two handles, drawn as the contact form's (snippets/ca-budget-range),
    // with "Not sure yet" beside it. Nothing is sent until a handle moves, and it says so.
    range(b, value, id, err) {
      var r = b.range;
      var m = String(value || '').match(/^\$([\d.]+)K to \$([\d.]+)K/);
      var input = function (which, v) {
        return '<input class="ca-range__input" type="range" data-ca-' + which + ' min="' + r.min + '" max="' + r.max + '" step="' + r.step + '" value="' + v + '" aria-label="' + esc(b.label) + (which === 'lo' ? ', low end' : ', high end') + '">';
      };
      return '<div class="ca-field ca-field--full ca-range" data-ca-book-range>' +
        '<div class="ca-range__head"><span class="ca-field__label">' + esc(b.label) + '</span><output class="ca-range__value" aria-live="polite"></output></div>' +
        '<div class="ca-range__track"><span class="ca-range__fill" aria-hidden="true"></span>' + input('lo', m ? m[1] : r.min) + input('hi', m ? m[2] : r.max) + '</div>' +
        '<div class="ca-range__scale" aria-hidden="true"><span>$' + r.min + 'K</span><span>$' + r.max + 'K+</span></div>' +
        '<input type="hidden" name="budget" value="' + esc(value || '') + '">' +
        '<div class="ca-book__pills"><label class="ca-book__pill"><input type="checkbox" data-ca-unsure' + (value === 'Not sure yet' ? ' checked' : '') + '><span>Not sure yet</span></label></div>' +
        (err ? '<p class="ca-book__error" id="' + id + '-err" role="alert">' + esc(err) + '</p>' : '') + '</div>';
    }

    bindRange(el) {
      var r = this.data.form.budgets[budgetGroup(this.state.answers.lookingFor)].range;
      var lo = el.querySelector('[data-ca-lo]'), hi = el.querySelector('[data-ca-hi]'), unsure = el.querySelector('[data-ca-unsure]');
      var out = el.querySelector('output'), fill = el.querySelector('.ca-range__fill'), field = el.querySelector('[name="budget"]');
      var k = function (v) { return '$' + v + 'K' + (v >= r.max ? '+' : ''); };
      var draw = function (which) {
        var a = +lo.value, z = +hi.value, span = r.max - r.min;
        fill.style.left = ((a - r.min) / span * 100) + '%';
        fill.style.right = ((r.max - z) / span * 100) + '%';
        // The handle last moved stays on top, so two handles near the end can still be pulled apart.
        lo.style.zIndex = which === lo || a > r.max - r.step * 2 ? 3 : 2;
        lo.setAttribute('aria-valuetext', k(a) + r.suffix);
        hi.setAttribute('aria-valuetext', k(z) + r.suffix);
        out.textContent = field.value || 'Slide to set your range';
        var old = field.value && el.querySelector('.ca-book__error');
        if (old) old.remove();
      };
      var moved = function (which) {
        if (+hi.value - +lo.value < r.step) {
          if (which === lo) lo.value = +hi.value - r.step; else hi.value = +lo.value + r.step;
        }
        unsure.checked = false;
        field.value = k(+lo.value) + ' to ' + k(+hi.value) + r.suffix;
        draw(which);
      };
      lo.addEventListener('input', function () { moved(lo); });
      hi.addEventListener('input', function () { moved(hi); });
      unsure.addEventListener('change', function () { field.value = unsure.checked ? 'Not sure yet' : ''; draw(); });
      draw();
    }

    pills(key, label, options, value, err, required) {
      var name = esc(key);
      var items = options.map(function (o) {
        return '<label class="ca-book__pill"><input type="radio" name="' + name + '" value="' + esc(o) + '"' + (o === value ? ' checked' : '') + (required ? ' required' : '') + '><span>' + esc(o) + '</span></label>';
      }).join('');
      return '<fieldset class="ca-field ca-field--full ca-book__choice"><legend class="ca-field__label">' + esc(label) + '</legend>' +
        '<div class="ca-book__pills">' + items + '</div>' + (err ? '<p class="ca-book__error">' + esc(err) + '</p>' : '') + '</fieldset>';
    }

    doneStep() {
      var s = this.state;
      var r = this.result || {};
      return this.header('You\u2019re booked.', esc(fmt(s.slot, this.tz, { weekday: 'long', month: 'long', day: 'numeric' })) + ' at ' + esc(fmt(s.slot, this.tz, { hour: 'numeric', minute: '2-digit' })) + ' (' + esc(zoneLabel(this.tz)) + ').') +
        '<p class="ca-book__text">The invite is on its way to ' + esc(s.answers.email) + ', with the video call link.</p>' +
        (r.rescheduleUrl ? '<p class="ca-book__text">Need another time? <a href="' + esc(r.rescheduleUrl) + '" target="_blank" rel="noopener">Reschedule</a></p>' : '');
    }

    // ----- behaviour ---------------------------------------------------------

    bind() {
      var self = this;
      this.querySelectorAll('[data-day]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (self.state.day !== b.dataset.day) self.state.slot = null;
          self.state.day = b.dataset.day;
          self.state.step = 'day';
          self.state.notice = '';
          self.render(false);
          var again = self.querySelector('[data-day="' + b.dataset.day + '"]');
          if (again) again.focus({ preventScroll: true });
        });
      });
      this.querySelectorAll('[data-slot]').forEach(function (b) {
        b.addEventListener('click', function () {
          self.state.slot = b.dataset.slot;
          self.state.notice = '';
          self.render(false);
          var go = self.querySelector('.ca-book__go');
          var again = self.querySelector('[data-slot="' + b.dataset.slot + '"]');
          if (again) again.focus({ preventScroll: true });
          if (go && go.scrollIntoView && go.getBoundingClientRect().bottom > window.innerHeight) go.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
      });
      this.querySelectorAll('[data-act]').forEach(function (b) {
        b.addEventListener('click', function () { self.act(b.dataset.act); });
      });
      var form = this.querySelector('form.ca-book__form');
      if (form) {
        var range = form.querySelector('[data-ca-book-range]');
        if (range) this.bindRange(range);
        form.addEventListener('change', function (e) {
          self.collect(form);
          if (e.target && e.target.name === 'lookingFor') { self.state.answers.budget = ''; self.render(false); }
        });
        form.addEventListener('submit', function (e) { e.preventDefault(); self.next(form); });
      }
    }

    act(what) {
      var s = this.state;
      s.notice = '';
      if (what === 'more') { s.shownDays += 7; this.render(false); return; }
      if (what === 'days') { s.step = 'day'; this.render(); return; }
      if (what === 'go') {
        if (!s.slot) return;
        s.step = s.resume || this.data.form.steps[0].key;
        s.resume = null;
        this.render();
        return;
      }
      if (what === 'change') { s.resume = s.step; s.step = 'day'; this.render(); return; }
      if (what === 'prev') {
        this.collect(this.querySelector('form.ca-book__form'));
        var keys = this.data.form.steps.map(function (x) { return x.key; });
        var i = keys.indexOf(s.step);
        s.step = i > 0 ? keys[i - 1] : 'day';
        this.render();
      }
    }

    collect(form) {
      if (!form) return;
      var a = this.state.answers;
      if (form.website && form.website.value) this.state.honeypot = form.website.value;
      Array.prototype.forEach.call(form.elements, function (el) {
        if (!el.name || el.name === 'website') return;
        if (el.type === 'radio') { if (el.checked) a[el.name] = el.value; }
        else a[el.name] = el.value.trim();
      });
    }

    check(step) {
      var a = this.state.answers;
      var errors = {};
      var self = this;
      step.fields.forEach(function (f) {
        if (f.kind === 'textarea') f = self.worded(f);
        var v = a[f.key] || '';
        // Only asked once "What are you looking for?" has a budget question of its own.
        if (f.kind === 'budget') {
          if (f.required && !v && budgetGroup(a.lookingFor)) errors[f.key] = 'Set a range, or pick "Not sure yet".';
          return;
        }
        if (f.required && !v) errors[f.key] = f.kind === 'select' ? 'Pick one.' : f.kind === 'textarea' ? f.error || 'Add a sentence so we can prepare.' : 'Add this.';
        else if (f.minLength && v.length < f.minLength) errors[f.key] = f.error;
        else if (v && f.kind === 'email' && !EMAIL_RE.test(v)) errors[f.key] = 'Add a work email we can reach you at.';
        else if (v && f.kind === 'url' && !HOST_RE.test(v)) errors[f.key] = 'Add your store address, like yourbrand.com.';
        else if (v && f.kind === 'select' && f.options.indexOf(v) === -1) errors[f.key] = 'Pick one.';
      });
      return errors;
    }

    payload(extra) {
      return Object.assign({
        event: this.dataset.event || '',
        answers: this.state.answers,
        firstTouch: firstTouch(),
        page: window.location.pathname,
        website: this.state.honeypot || '',
      }, extra || {});
    }

    next(form) {
      var s = this.state;
      this.collect(form);
      var steps = this.data.form.steps;
      var keys = steps.map(function (x) { return x.key; });
      var i = keys.indexOf(s.step);
      s.errors = this.check(steps[i]);
      if (Object.keys(s.errors).length) { s.notice = ''; this.render(false); this.focusError(); return; }
      if (s.step === 'you' && !s.started) {
        s.started = true;
        post(this.api + '/api/public/booking/start', this.payload()).catch(function () { /* the booking itself still carries everything */ });
      }
      if (i < steps.length - 1) { s.step = keys[i + 1]; this.render(); return; }
      this.book();
    }

    focusError() {
      var el = this.querySelector('[aria-invalid="true"], .ca-book__choice .ca-book__error');
      if (el && el.focus) el.focus();
    }

    book() {
      var s = this.state;
      var self = this;
      s.busy = true;
      s.notice = '';
      this.render(false);
      post(this.api + '/api/public/booking/book', this.payload({ slot: s.slot, timezone: this.tz }))
        .then(function (res) {
          s.busy = false;
          var b = res.body || {};
          if (res.status === 200 && b.ok) {
            self.result = b;
            s.step = 'done';
            self.render();
            self.announce();
            return;
          }
          if (res.status === 409) {
            // That time was taken: drop it, keep the answers, offer the day's other times.
            var taken = s.slot;
            self.data.slots = self.data.slots.filter(function (x) { return x !== taken; });
            (b.slots || []).forEach(function (x) { if (self.data.slots.indexOf(x) === -1) self.data.slots.push(x); });
            self.data.slots.sort();
            s.resume = s.step;
            s.slot = null;
            s.step = 'day';
            s.notice = 'That time was just taken. Pick another and we will keep your answers.';
            self.render();
            return;
          }
          if (res.status === 400 && b.errors) {
            s.errors = b.errors;
            var keys = self.data.form.steps.map(function (x) { return x.key; });
            var first = self.data.form.steps.filter(function (st) { return st.fields.some(function (f) { return b.errors[f.key]; }); })[0];
            s.step = first ? first.key : keys[keys.length - 1];
            self.render();
            return;
          }
          s.notice = b.error || 'We could not book that time. Email hello@conspireagency.com and we will find one.';
          self.render(false);
        })
        .catch(function () {
          s.busy = false;
          s.notice = 'We could not reach the calendar. Email hello@conspireagency.com and we will find a time.';
          self.render(false);
        });
    }

    announce() {
      var live = this.querySelector('[data-ca-book-live]');
      if (live) live.textContent = 'Your call is booked.';
      if (this.dataset.announced) return;
      this.dataset.announced = '1';
      try {
        document.dispatchEvent(new CustomEvent('ca:booking-scheduled', { detail: { id: (this.result && this.result.startTime ? this.result.startTime : '') + '|' + (this.state.answers.email || ''), eventName: (this.data && this.data.eventName) || '', event: this.dataset.event || '', page: window.location.pathname } }));
      } catch (e) { /* old browsers */ }
      var root = this.closest('.ca-booking');
      if (root && root.hasAttribute('data-booked-enabled') && typeof window.caBookingShowBooked === 'function') window.caBookingShowBooked(root, false);
    }
  }

  window.customElements.define('ca-book', CaBook);
})();
