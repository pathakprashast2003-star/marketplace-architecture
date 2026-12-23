/*
 * Kinlo public pages (phase 3D): shared code for /explore, /c/<slug>, /pricing and the home page.
 * Load after js/kinlo-app.js (and js/auth-guard.js where a form posts, for the Turnstile token).
 *
 *   KinloPublic.CATEGORIES            -> [[slug, label]] in the backend CATEGORIES order (schemas.ts).
 *   KinloPublic.categoryLabel(slug)
 *   KinloPublic.me()                  -> Promise<me|null>; null when signed out or /api/me fails.
 *   KinloPublic.loginUrl(hash)        -> /login?redirect=<this page + hash>
 *   KinloPublic.price(c)              -> "From $1,500" | "Price on request"
 *   KinloPublic.navUser()             -> fills every [data-nav-user] with the name + home link, or "Log in".
 *   KinloPublic.saves                 -> heart/save state: signed in = POST /api/saves, signed out = localStorage.
 *   KinloPublic.openInquiry(creator, {service})   -> the request form (sign-in + 18+ + Terms rules, decision 1).
 *   KinloPublic.resumeInquiry(find)   -> reopens a draft after sign-in when the URL ends in #inquire.
 *   KinloPublic.showContact(creator, host)        -> GET /api/creators/<slug>/contact into host.
 *   KinloPublic.report(creator)       -> POST /api/reports (signed in) or a sign-in prompt.
 *   KinloPublic.founding()            -> Promise<{open,total}> from GET /api/founding (rejects on failure).
 */
(function () {
  'use strict';

  var CATEGORIES = [
    ['film', 'Film & video'], ['aerial', 'Drone & aerial'], ['photo', 'Photography'], ['art', 'Art & illustration'],
    ['d3', '3D & virtual'], ['other', 'Other crafts'], ['class', 'Classes'], ['pottery', 'Pottery'],
    ['crochet', 'Crochet'], ['painting', 'Painting'], ['cooking', 'Cooking'], ['music', 'Music']
  ];
  var LABEL = {};
  CATEGORIES.forEach(function (c) { LABEL[c[0]] = c[1]; });

  var BUDGETS = ['Under $500', '$500 to $1,500', '$1,500 to $5,000', '$5,000+'];
  var DRAFT_KEY = 'kinlo_inquiry_draft';
  var SL_KEY = 'nexus_shortlist_v1';
  var SL_CARDS_KEY = 'nexus_shortlist_cards_v1';

  function App() { return window.KinloApp; }
  // A creator who contacts another creator reads the conversation in the creator inbox (seller/messages).
  function inboxPath(who) {
    return who && App() && App().inboxFor ? App().inboxFor(who) : '/seeker/messages';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'className') n.className = attrs[k];
      else if (k === 'html') n.innerHTML = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    if (text != null) n.textContent = text;
    return n;
  }
  function here() { return location.pathname + location.search; }
  // Today on this device's calendar (YYYY-MM-DD), for date pickers.
  function localToday() {
    var d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 10);
  }
  function loginUrl(hash) { return '/login?redirect=' + encodeURIComponent(here() + (hash || '')); }

  function money(cents) {
    var n = cents / 100;
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  function price(c) {
    if (!c || c.price_on_request || c.starting_price_cents == null) return 'Price on request';
    return 'From ' + money(c.starting_price_cents);
  }

  var mePromise = null;
  function me() {
    if (!mePromise) {
      mePromise = App() ? App().me().catch(function () { return null; }) : Promise.resolve(null);
    }
    return mePromise;
  }
  function firstName(m) {
    var n = (m && m.profile && m.profile.display_name) || (m && m.creator && m.creator.display_name) || '';
    return n;
  }

  // ------------------------------------------------------------------ nav user

  function navUser() {
    var hosts = document.querySelectorAll('[data-nav-user]');
    if (!hosts.length) return Promise.resolve(null);
    return me().then(function (m) {
      hosts.forEach(function (h) {
        if (!m) {
          h.innerHTML = '<a class="' + esc(h.getAttribute('data-nav-class') || 'kp-nav-login') + '" href="' +
            esc(loginUrl()) + '">Log in</a>';
          return;
        }
        var name = firstName(m) || 'My account';
        h.innerHTML = '<a class="kp-nav-user" href="' + esc(App().homeFor(m)) + '" title="Go to your Kinlo home">' +
          '<span class="kp-nav-avatar" aria-hidden="true">' + esc(name.trim().charAt(0).toUpperCase() || 'K') + '</span>' +
          '<span class="kp-nav-name">' + esc(name) + '</span></a>';
      });
      return m;
    });
  }

  // ------------------------------------------------------------------ saves

  function readJSON(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function writeJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode */ } }

  var saves = {
    signedIn: false,
    known: false,       // signed in and GET /api/saves answered
    ids: {},            // creator_id -> true (signed in)
    total: null,
    ready: null,
    init: function () {
      if (saves.ready) return saves.ready;
      saves.ready = me().then(function (m) {
        saves.signedIn = !!m;
        if (!m || !App()) return;
        // ids_only=1: every saved creator id (up to 1000), so every heart on the page is right, not just
        // the first page of 24. An older server answers with cards instead; use their ids then.
        return App().api('GET', '/api/saves?ids_only=1').then(function (d) {
          var ids = d && Array.isArray(d.ids) ? d.ids : (d && d.items || []).map(function (it) { return it && it.id; });
          ids.forEach(function (id) { if (typeof id === 'string' && id) saves.ids[id] = true; });
          saves.total = d && typeof d.total === 'number' ? d.total : null;
          saves.known = true;
        }).catch(function () { saves.known = false; });
      });
      return saves.ready;
    },
    local: function () { var a = readJSON(SL_KEY, []); return Array.isArray(a) ? a : []; },
    localCards: function () { var o = readJSON(SL_CARDS_KEY, {}); return o && typeof o === 'object' ? o : {}; },
    isSaved: function (c) {
      if (saves.signedIn && !c.sample) return !!saves.ids[c.id];
      return saves.local().indexOf(c.slug) !== -1;
    },
    // Number for the nav badge, or null when it is not known (then the badge hides).
    count: function () {
      if (saves.signedIn) return saves.known ? saves.total : null;
      return saves.local().length;
    },
    toggle: function (c) {
      var on = !saves.isSaved(c);
      if (saves.signedIn && !c.sample) {
        return App().api('POST', '/api/saves', { creator_id: c.id, on: on }).then(function () {
          if (on) saves.ids[c.id] = true; else delete saves.ids[c.id];
          if (saves.known && typeof saves.total === 'number') saves.total = Math.max(0, saves.total + (on ? 1 : -1));
          return on;
        });
      }
      var list = saves.local().filter(function (s) { return s !== c.slug; });
      var cards = saves.localCards();
      if (on) {
        list.push(c.slug);
        cards[c.slug] = { slug: c.slug, name: c.display_name, line: c.line || '', src: c.src || null, sample: !!c.sample };
      } else {
        delete cards[c.slug];
      }
      writeJSON(SL_KEY, list);
      writeJSON(SL_CARDS_KEY, cards);
      return Promise.resolve(on);
    },
    paintBadge: function () {
      document.querySelectorAll('[data-saved-badge]').forEach(function (b) {
        var n = saves.count();
        b.hidden = n == null;
        b.textContent = n == null ? '' : String(n);
      });
    }
  };

  // ------------------------------------------------------------------ small modal on the page's own styles

  function overlay(title, sub) {
    var back = el('div', { className: 'nx-modal-backdrop kp-modal', 'aria-hidden': 'false' });
    var box = el('div', { className: 'nx-modal-box kp-modal-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'kpModalTitle' });
    var close = el('button', { type: 'button', className: 'nx-modal-close', 'aria-label': 'Close' }, '\u00d7');
    var head = el('div', { className: 'nx-modal-header' });
    head.appendChild(el('h3', { className: 'nx-modal-title', id: 'kpModalTitle' }, title));
    if (sub) head.appendChild(el('p', { className: 'nx-modal-sub' }, sub));
    var body = el('div', { className: 'kp-modal-body' });
    box.appendChild(close); box.appendChild(head); box.appendChild(body);
    back.appendChild(box);
    var lastFocus = document.activeElement;
    function shut() {
      back.remove();
      document.body.classList.remove('kp-modal-open');
      document.removeEventListener('keydown', onKey);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    function onKey(e) { if (e.key === 'Escape') shut(); }
    close.addEventListener('click', shut);
    back.addEventListener('mousedown', function (e) { if (e.target === back) shut(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    document.body.classList.add('kp-modal-open');
    requestAnimationFrame(function () { back.classList.add('is-open'); });
    return { back: back, box: box, body: body, close: shut, head: head };
  }

  function signInPrompt(title, why, hash) {
    var m = overlay(title, null);
    m.box.setAttribute('data-kp', 'signin');
    m.body.appendChild(el('p', { className: 'kp-p' }, why));
    var a = el('a', { className: 'nx-modal-submit-btn kp-btn-link', href: loginUrl(hash) }, 'Sign in with an email code');
    m.body.appendChild(a);
    m.body.appendChild(el('p', { className: 'nx-form-note' }, 'Free for clients. No password: we email you a one-time code.'));
    a.focus();
    return m;
  }

  // ------------------------------------------------------------------ inquiry form

  function readDraft() {
    try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { return null; }
  }
  function writeDraft(d) { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (e) { /* ignore */ } }
  function clearDraft() { try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ } }

  function field(label, input, opt) {
    var f = el('div', { className: 'nx-form-field' });
    var l = el('label', { for: input.id });
    l.textContent = label;
    if (opt) l.appendChild(el('span', { className: 'nx-opt' }, ' (optional)'));
    f.appendChild(l); f.appendChild(input);
    return f;
  }

  function errorFor(err) {
    var code = err && err.code;
    var A = App();
    if (code === 'bot_check_failed') return "We couldn't confirm you're a person. Please try again.";
    if (code === 'email_not_verified') return 'Please confirm your email address first, then try again.';
    if (code === 'forbidden') return "You can't send a request to this creator.";
    if (code === 'not_found') return 'This creator is no longer taking requests on Kinlo.';
    if (code === 'invalid_input') {
      var f = (err.fields || []).join(', ');
      if (/message/.test(f)) return 'Please write at least 20 characters about what you need.';
      return 'Please check what you entered and try again.';
    }
    return A ? A.message(err) : 'Something went wrong. Please try again.';
  }

  function openInquiry(creator, opts) {
    opts = opts || {};
    var name = creator.display_name || 'this creator';
    var m = overlay('Send a request to ' + name, creator.line || null);
    m.box.setAttribute('data-kp', 'inquiry');
    m.box.id = 'inquiryModal';

    if (creator.sample) {
      m.body.appendChild(el('p', { className: 'kp-p' }, 'This is a sample profile. Real creators appear at launch.'));
      m.body.appendChild(el('a', { className: 'nx-modal-submit-btn kp-btn-link', href: '/#join' }, 'Get an email when matching creators are live'));
      return m;
    }

    var loading = el('p', { className: 'kp-p kp-muted' }, 'Loading\u2026');
    m.body.appendChild(loading);

    me().then(function (who) {
      loading.remove();
      if (who && who.creator && who.creator.slug === creator.slug) {
        m.body.appendChild(el('p', { className: 'kp-p' }, 'This is your own profile, so you cannot send it a request.'));
        return;
      }
      buildForm(m, creator, who, opts);
    });
    return m;
  }

  function buildForm(m, creator, who, opts) {
    var form = el('form', { className: 'nx-modal-form kp-inq-form', id: 'inquiryForm', novalidate: '' });
    var draft = readDraft();
    if (!draft || draft.slug !== creator.slug) draft = null;

    var nameIn = el('input', { type: 'text', id: 'inqName', className: 'nx-form-input', maxlength: '80', required: '', autocomplete: 'name' });
    nameIn.value = (draft && draft.name) || firstName(who) || '';
    var msgIn = el('textarea', { id: 'inqMessage', className: 'nx-form-textarea', minlength: '20', maxlength: '4000', required: '',
      placeholder: 'What you need, where, and anything ' + (creator.display_name || 'they') + ' should know.' });
    msgIn.value = (draft && draft.message) || (opts.service ? opts.service + ': ' : '');
    var dateIn = el('input', { type: 'date', id: 'inqDate', className: 'nx-form-input', min: localToday() });
    dateIn.value = (draft && draft.event_date) || '';
    var flexIn = el('input', { type: 'checkbox', id: 'inqFlexible' });
    flexIn.checked = !!(draft && draft.date_flexible);
    var peopleIn = el('input', { type: 'number', id: 'inqPeople', className: 'nx-form-input', min: '1', max: '10000', inputmode: 'numeric' });
    peopleIn.value = (draft && draft.people) || '';
    var budgetIn = el('select', { id: 'inqBudget', className: 'nx-form-input' });
    budgetIn.appendChild(el('option', { value: '' }, 'Not sure yet'));
    BUDGETS.forEach(function (b) { budgetIn.appendChild(el('option', { value: b }, b)); });
    budgetIn.value = (draft && draft.budget) || '';
    var phoneIn = el('input', { type: 'tel', id: 'inqPhone', className: 'nx-form-input', maxlength: '40', autocomplete: 'tel' });
    phoneIn.value = (draft && draft.phone) || '';

    form.appendChild(field('Your name', nameIn));
    form.appendChild(field('Your message', msgIn));
    var row = el('div', { className: 'nx-form-row2' });
    row.appendChild(field('Date', dateIn, true));
    row.appendChild(field('People', peopleIn, true));
    form.appendChild(row);
    var flexLab = el('label', { className: 'kp-check', for: 'inqFlexible' });
    flexLab.appendChild(flexIn); flexLab.appendChild(el('span', null, 'My date is flexible'));
    form.appendChild(flexLab);
    var row2 = el('div', { className: 'nx-form-row2' });
    row2.appendChild(field('Budget', budgetIn));
    row2.appendChild(field('Phone', phoneIn, true));
    form.appendChild(row2);

    var consent = el('div', { className: 'kp-consent' });
    form.appendChild(consent);
    var needAdult = !!who && !who.adult_confirmed;
    var needTerms = !!who && !(who.terms && who.terms.accepted);
    function paintConsent() {
      consent.innerHTML = '';
      if (needAdult) {
        var a = el('label', { className: 'kp-check', for: 'inqAdult' });
        a.appendChild(el('input', { type: 'checkbox', id: 'inqAdult', required: '' }));
        a.appendChild(el('span', null, "I'm 18 or older"));
        consent.appendChild(a);
      }
      if (needTerms) {
        var t = el('label', { className: 'kp-check', for: 'inqTerms' });
        t.appendChild(el('input', { type: 'checkbox', id: 'inqTerms', required: '' }));
        t.appendChild(el('span', { html: 'I agree to the <a href="/terms" target="_blank" rel="noopener">Terms of Service</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>' }));
        consent.appendChild(t);
      }
      consent.hidden = !needAdult && !needTerms;
    }
    paintConsent();

    var note = el('p', { className: 'nx-form-note kp-inq-note' });
    note.textContent = who
      ? 'Free to ask. Your request goes to ' + (creator.display_name || 'the creator') + "'s Kinlo inbox; replies appear in yours."
      : 'Free to ask. Sign in with a one-time email code to send this.';
    form.appendChild(note);
    var ts = el('div', { className: 'kp-turnstile', 'aria-hidden': 'true' });
    form.appendChild(ts);
    var submit = el('button', { type: 'submit', className: 'nx-modal-submit-btn', id: 'inquirySubmitBtn' },
      who ? 'Send request' : 'Sign in to send');
    form.appendChild(submit);
    var errEl = el('p', { className: 'nx-form-error kp-error', id: 'inquiryError', role: 'alert', hidden: '' });
    form.appendChild(errEl);
    m.body.appendChild(form);
    if (!matchMedia('(max-width: 820px)').matches) setTimeout(function () {
      // don't pull focus away if the person already started typing in the form
      if (!form.contains(document.activeElement)) (nameIn.value ? msgIn : nameIn).focus();
    }, 60);

    function snapshot() {
      return {
        slug: creator.slug, id: creator.id, display_name: creator.display_name, line: creator.line || '',
        name: nameIn.value, message: msgIn.value, event_date: dateIn.value, date_flexible: flexIn.checked,
        people: peopleIn.value, budget: budgetIn.value, phone: phoneIn.value
      };
    }
    function showError(text, link) {
      errEl.innerHTML = '';
      errEl.appendChild(document.createTextNode(text));
      if (link) {
        errEl.appendChild(document.createTextNode(' '));
        errEl.appendChild(el('a', { href: link.href }, link.text));
      }
      errEl.hidden = false;
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      errEl.hidden = true;
      if (!who) {
        writeDraft(snapshot());
        // ?redirect= plus the stored copy, so the hand-off survives a Google sign-in round trip.
        if (window.KinloAuth && window.KinloAuth.rememberRedirect) window.KinloAuth.rememberRedirect(here() + '#inquire');
        location.assign(loginUrl('#inquire'));
        return;
      }
      var message = msgIn.value.trim();
      if (!nameIn.value.trim()) { showError('Please add your name.'); nameIn.focus(); return; }
      if (message.length < 20) { showError('Please write at least 20 characters about what you need.'); msgIn.focus(); return; }
      if (dateIn.value && dateIn.value < dateIn.min) { showError('Pick an event date from today on.'); dateIn.focus(); return; }
      var people = peopleIn.value ? parseInt(peopleIn.value, 10) : null;
      if (people != null && (!(people >= 1) || people > 10000)) { showError('People must be a number from 1 to 10,000.'); peopleIn.focus(); return; }
      var adultBox = document.getElementById('inqAdult');
      var termsBox = document.getElementById('inqTerms');
      if (adultBox && !adultBox.checked) { showError('Please confirm you are 18 or older.'); adultBox.focus(); return; }
      if (termsBox && !termsBox.checked) { showError('Please accept the Terms of Service and Privacy Policy.'); termsBox.focus(); return; }

      var body = {
        creator_id: creator.id,
        name: nameIn.value.trim(),
        message: message,
        event_date: dateIn.value || null,
        date_flexible: flexIn.checked,
        budget: budgetIn.value || null,
        people: people,
        phone: phoneIn.value.trim() || null
      };
      if (adultBox) body.confirm_adult = true;
      if (termsBox) body.terms_version = who.terms && who.terms.current_version;
      submit.disabled = true;
      submit.setAttribute('aria-busy', 'true');
      submit.textContent = 'Sending\u2026';
      var tokenP = window.KinloAuth && window.KinloAuth.token ? window.KinloAuth.token(ts) : Promise.resolve(undefined);
      tokenP.then(function (t) {
        body.turnstileToken = t;
        return App().api('POST', '/api/inquiries', body);
      }).then(function (res) {
        clearDraft();
        var done = el('div', { className: 'kp-sent', 'data-kp-sent': '' });
        done.appendChild(el('p', { className: 'kp-sent-title' }, 'Sent \u2014 replies appear in your inbox'));
        done.appendChild(el('p', { className: 'kp-p' }, (creator.display_name || 'The creator') + ' gets an email now. You will get one when they reply.'));
        done.appendChild(el('a', { className: 'nx-modal-submit-btn kp-btn-link', href: inboxPath(who) + '?i=' + encodeURIComponent((res && res.id) || '') }, 'Open your inbox'));
        form.replaceWith(done);
      }).catch(function (err) {
        var code = err && err.code;
        if (code === 'adult_confirmation_required') { needAdult = true; paintConsent(); }
        if (code === 'terms_required' || code === 'terms_outdated') { needTerms = true; paintConsent(); }
        // The Terms changed after this page loaded: fetch the new version so the next tick accepts it (the text stays).
        if (code === 'terms_outdated' && App()) App().me({ fresh: true }).then(function (m) { if (m) who = m; }, function () { /* keep the old one */ });
        if (code === 'age_gate_required') {
          showError('Please add your date of birth first.', { href: '/seeker/dashboard', text: 'Add it on your dashboard' });
        } else if (code === 'unauthenticated') {
          writeDraft(snapshot());
          showError('Your session has expired.', { href: loginUrl('#inquire'), text: 'Sign in again' });
        } else if (code === 'adult_confirmation_required') {
          showError("Please tick \u201cI'm 18 or older\u201d to contact creators.");
        } else if (code === 'terms_outdated') {
          showError('Our Terms were just updated. Please read them and tick the box again to send your request.');
        } else if (code === 'terms_required') {
          showError('Please accept the Terms of Service and Privacy Policy to continue.');
        } else {
          showError(errorFor(err));
        }
      }).then(function () {
        if (!submit.isConnected) return;
        submit.disabled = false;
        submit.removeAttribute('aria-busy');
        submit.textContent = 'Send request';
      });
    });
  }

  // After sign-in the person comes back to <page>#inquire: reopen their draft.
  // find(draft) -> creator object (or a Promise of one) for draft.slug.
  function resumeInquiry(find) {
    if (location.hash !== '#inquire') return;
    var draft = readDraft();
    history.replaceState(null, '', here());
    if (!draft || !draft.slug) return;
    Promise.resolve(find(draft)).then(function (c) {
      if (c) openInquiry(c);
    });
  }

  // ------------------------------------------------------------------ contact details

  function showContact(creator, host) {
    return me().then(function (who) {
      if (!who) {
        signInPrompt('See contact details', 'Sign in with a one-time email code to see ' + (creator.display_name || 'this creator') + "'s email and phone.", '');
        return;
      }
      host.innerHTML = '<p class="kp-muted">Loading\u2026</p>';
      host.hidden = false;
      function load(retried) {
        return App().api('GET', '/api/creators/' + encodeURIComponent(creator.slug) + '/contact').then(function (d) {
          host.innerHTML = '';
          host.setAttribute('data-kp-contact', 'shown');
          if (!d || (!d.email && !d.phone)) {
            host.appendChild(el('p', { className: 'kp-p' }, (creator.display_name || 'This creator') + " hasn't added contact details. Send a request instead."));
            return;
          }
          if (d.email) {
            var p = el('p', { className: 'kp-contact-line' });
            p.appendChild(el('span', null, 'Email '));
            p.appendChild(el('a', { href: 'mailto:' + d.email }, d.email));
            host.appendChild(p);
          }
          if (d.phone) {
            var q = el('p', { className: 'kp-contact-line' });
            q.appendChild(el('span', null, 'Phone '));
            q.appendChild(el('a', { href: 'tel:' + String(d.phone).replace(/[^\d+]/g, '') }, d.phone));
            host.appendChild(q);
          }
        }).catch(function (err) {
          var code = err && err.code;
          var C = window.KinloConsent;
          if (!retried && code === 'adult_confirmation_required' && C && C.ensureAdult) {
            return C.ensureAdult(who).then(function (ok) { if (ok) return load(true); fail(err); });
          }
          if (!retried && code === 'terms_required' && typeof window.KinloConsentGate === 'function') {
            who.terms = who.terms || {};
            who.terms.accepted = false;
            return Promise.resolve(window.KinloConsentGate(who)).then(function () { return load(true); });
          }
          fail(err);
        });
      }
      function fail(err) {
        var code = err && err.code;
        host.innerHTML = '';
        var p = el('p', { className: 'kp-error', role: 'alert' });
        if (code === 'age_gate_required') {
          p.appendChild(document.createTextNode('Please add your date of birth first. '));
          p.appendChild(el('a', { href: '/seeker/dashboard' }, 'Add it on your dashboard'));
        } else if (code === 'unauthenticated') {
          p.appendChild(document.createTextNode('Your session has expired. '));
          p.appendChild(el('a', { href: loginUrl('') }, 'Sign in again'));
        } else if (code === 'adult_confirmation_required') {
          p.textContent = 'Please confirm you are 18 or older to see contact details. The request form has the box.';
        } else {
          p.textContent = errorFor(err);
        }
        host.appendChild(p);
      }
      return load(false);
    });
  }

  // ------------------------------------------------------------------ report

  function report(creator) {
    return me().then(function (who) {
      if (!who) {
        signInPrompt('Report this profile', 'Sign in with a one-time email code to report a profile. A person at Kinlo reads every report.', '');
        return;
      }
      var m = overlay('Report this profile', 'A person at Kinlo reads every report. ' + (creator.display_name || 'The creator') + ' is not told who sent it.');
      m.box.setAttribute('data-kp', 'report');
      var form = el('form', { className: 'nx-modal-form', novalidate: '' });
      var ta = el('textarea', { id: 'kpReportReason', className: 'nx-form-textarea', minlength: '5', maxlength: '1000', required: '',
        placeholder: 'What is wrong with this profile?' });
      form.appendChild(field('Reason', ta));
      var btn = el('button', { type: 'submit', className: 'nx-modal-submit-btn' }, 'Send report');
      var err = el('p', { className: 'nx-form-error kp-error', role: 'alert', hidden: '' });
      form.appendChild(btn); form.appendChild(err);
      m.body.appendChild(form);
      ta.focus();
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        err.hidden = true;
        var reason = ta.value.trim();
        if (reason.length < 5) { err.textContent = 'Please say a little more (at least 5 characters).'; err.hidden = false; return; }
        btn.disabled = true; btn.textContent = 'Sending\u2026';
        App().api('POST', '/api/reports', { target_type: 'creator', target_id: creator.id, reason: reason }).then(function () {
          m.body.innerHTML = '';
          m.body.appendChild(el('p', { className: 'kp-sent-title', 'data-kp-sent': '' }, 'Thanks. Your report was sent.'));
          m.body.appendChild(el('p', { className: 'kp-p' }, 'A person at Kinlo will look at it.'));
        }).catch(function (e2) {
          err.textContent = errorFor(e2);
          err.hidden = false;
          btn.disabled = false; btn.textContent = 'Send report';
        });
      });
    });
  }

  // ------------------------------------------------------------------ founding counter

  function founding() {
    return fetch('/api/founding', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) {
      // always read the body (an unread body keeps the request open)
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok) throw new Error('founding ' + r.status);
        return d;
      });
    }).then(function (d) {
      if (!d || typeof d.open !== 'number' || typeof d.total !== 'number' || d.total <= 0) throw new Error('founding shape');
      return { open: Math.max(0, Math.min(d.open, d.total)), total: d.total };
    });
  }

  window.KinloPublic = {
    CATEGORIES: CATEGORIES,
    categoryLabel: function (slug) { return LABEL[slug] || 'Creator'; },
    me: me,
    loginUrl: loginUrl,
    money: money,
    price: price,
    esc: esc,
    navUser: navUser,
    saves: saves,
    overlay: overlay,
    signInPrompt: signInPrompt,
    openInquiry: openInquiry,
    resumeInquiry: resumeInquiry,
    readDraft: readDraft,
    showContact: showContact,
    report: report,
    founding: founding
  };
})();
