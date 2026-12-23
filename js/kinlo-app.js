/*
 * KinloApp: shared code for every signed-in page (seller/, seeker/, admin/, app.html).
 * Later phases only CALL these; Phase 1 owns this file.
 *
 *   KinloApp.api(method, path, body)  -> Promise<data>. Same-origin JSON. On a non-2xx answer or no network it
 *                                        throws an Error with {code, status, message, fields?}.
 *                                        mfa_required also sends the browser to /admin/mfa.
 *   KinloApp.me({fresh})              -> Promise<me|null>. GET /api/me, cached for the page. null = signed out.
 *   KinloApp.guard({role, statuses, consent}) -> Promise<me|null>. Signed out -> /login?redirect=<here>;
 *                                        wrong role/status -> that person's home; resolves me when allowed.
 *                                        Pages may put data-guard="pending" on <html> to stay hidden until then.
 *   KinloApp.homeFor(me)              -> path of the right home for this person (plan decision 4). An approval
 *                                        that expired (canceled + canceled_reason approval_expired) goes to
 *                                        /seller/onboarding to apply again; a client whose profile.signup_intent
 *                                        is 'creator' and who has no creator row goes there too.
 *   KinloApp.approvalExpired(me)      -> true for canceled + canceled_reason 'approval_expired'.
 *   KinloApp.inboxFor(me)             -> /seller/messages or /seeker/messages.
 *   KinloApp.creatorState(me)         -> 'none' | creator status ('hidden:payment' / 'hidden:admin' for hidden).
 *   KinloApp.signOut()                -> POST /api/auth/signout, then /login.
 *   KinloApp.navUser(el)              -> renders the name + Sign out menu into el (element or selector).
 *   KinloApp.toast(msg, {type})       -> small message at the bottom; type 'info' | 'success' | 'error'.
 *   KinloApp.consentGate(me)          -> Terms re-accept / birth-date gate (js/consent-gate.js, phase 3C).
 *   KinloApp.message(codeOrError)     -> a sentence for an error code.
 *   KinloApp.modal({title, body, actions}) / KinloApp.confirm({title, body, confirmText, danger})
 *   KinloApp.esc(text)                -> HTML-escaped text.
 *   KinloApp.shrinkImage(file)        -> Promise<File>. A JPEG/PNG/WebP over 2000px on the long edge comes back
 *                                        scaled down (same type and name, quality 0.85, EXIF rotation applied).
 *                                        Resolves the original file if it is small enough, the result is not
 *                                        smaller, or anything fails. Never rejects.
 *   KinloApp.MAX_ORIGINAL_BYTES       -> 30 MB: refuse a photo bigger than this before decoding it (phones choke on it).
 *   KinloApp.isImageBytes(file)       -> Promise<boolean>: the bytes really are a JPEG, PNG or WebP (a HEIC or PDF
 *                                        renamed .jpg is not). Check the file you are about to upload.
 *
 * A signed-in page (one that passed guard()) that gets 401 from any call goes to /login?redirect=<here>, and is
 * loaded again if the browser restores it from the back/forward cache (so nothing private shows after sign-out).
 * A 2xx answer that is not JSON, or a GET with an empty body, is treated as server_error (a proxy error page,
 * a cut-off body), never as "no data".
 */
(function () {
  'use strict';

  var GENERIC = 'Something went wrong. Please try again.';
  // Used when js/auth-guard.js (KinloAuth) is not on the page or has no sentence for the code.
  var FALLBACK = {
    network: "Can't reach Kinlo right now. Check your connection and try again.",
    unauthenticated: 'Your session has expired. Please sign in again.',
    forbidden: "You don't have access to that.",
    bad_origin: 'Please reload the page and try again.',
    mfa_required: 'Please confirm it is you with your authenticator app.',
    not_found: "We couldn't find that. It may have been removed.",
    rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
    invalid_input: 'Please check what you entered and try again.',
    conflict: 'This changed in the meantime. Please reload and try again.',
    server_error: 'Something went wrong on our side. Please try again in a moment.',
    not_mocked: 'This part is not available in the local preview yet.',
    terms_required: 'Please accept the Terms of Service and Privacy Policy to continue.',
    terms_outdated: 'Our Terms were just updated. Please reload the page and accept them again.',
    age_restricted: 'You must be at least 18 to continue.',
    age_gate_required: 'Please enter your date of birth to continue.',
    adult_confirmation_required: 'Please confirm you are 18 or older to contact creators.',
    billing_unavailable: 'We can\u2019t reach our payment provider right now. Please try again in a minute.',
    image_not_approved: 'Only your approved photos can be your profile photo or cover. Pick one from your gallery once a person has approved it.'
  };

  function message(codeOrError) {
    var code = codeOrError && typeof codeOrError === 'object' ? codeOrError.code : codeOrError;
    var fallback = FALLBACK[code] || GENERIC;
    if (window.KinloAuth && typeof window.KinloAuth.message === 'function' && code) {
      return window.KinloAuth.message({ error: code }, fallback);
    }
    return fallback;
  }

  function apiError(code, status, data) {
    var err = new Error(message(code));
    err.code = code;
    err.status = status;
    if (data && data.fields) err.fields = data.fields;
    return err;
  }

  var guarded = false; // this page passed guard(): it shows signed-in data

  function api(method, path, body) {
    var init = {
      method: (method || 'GET').toUpperCase(),
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    };
    if (body !== undefined && body !== null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return fetch(path, init).then(
      function (res) {
        return res.text().then(function (text) {
          var data = null;
          var broken = false;
          if (text) {
            try { data = JSON.parse(text); } catch (e) { broken = true; }
          }
          if (res.ok) {
            // not JSON, or a read with nothing in it: a proxy error page or a cut-off answer, not "no data"
            if (broken || (!text && init.method === 'GET')) throw apiError('server_error', res.status);
            return data;
          }
          var code = (data && data.error) || (res.status === 401 ? 'unauthenticated'
            : res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found'
              : res.status === 429 ? 'rate_limited' : res.status >= 500 ? 'server_error' : 'unknown');
          if (code === 'mfa_required' && location.pathname !== '/admin/mfa') {
            location.assign('/admin/mfa?redirect=' + encodeURIComponent(here()));
          }
          // The session ended while a signed-in page was open (expired, or signed out in another tab).
          if (res.status === 401 && guarded && path.indexOf('/api/auth/') !== 0) {
            location.replace('/login?redirect=' + encodeURIComponent(here()));
          }
          throw apiError(code, res.status, data);
        });
      },
      function () { throw apiError('network', 0); }
    );
  }

  // ---------------------------------------------------------------- who is this

  var mePromise = null;
  var cachedMe = null; // last /api/me answer, read by signOut()
  function me(opts) {
    if (!mePromise || (opts && opts.fresh)) {
      mePromise = api('GET', '/api/me').then(function (m) { cachedMe = m; return m; }, function (err) {
        if (err.status === 401) return null;
        mePromise = null; // let the next call try again
        throw err;
      });
    }
    return mePromise;
  }

  function creatorState(m) {
    var c = m && m.creator;
    if (!c) return 'none';
    if (c.status === 'hidden') return 'hidden:' + (c.hidden_reason || 'admin');
    return c.status;
  }

  function creatorIntent() {
    try { if (localStorage.getItem('kinlo_intent') === 'creator') return true; } catch (e) { /* private mode */ }
    return new URLSearchParams(location.search).get('intent') === 'creator';
  }

  var STATUS_HOME = {
    applied: '/seller/pending-review',
    rejected: '/seller/reapply',
    approved: '/seller/activate',
    canceled: '/seller/activate',
    'hidden:payment': '/seller/activate',
    trialing: '/seller/dashboard',
    active: '/seller/dashboard',
    past_due: '/seller/dashboard',
    'hidden:admin': '/seller/dashboard'
  };

  // Approval ran out before the creator turned the profile on: they may apply again (submit_application allows it).
  function approvalExpired(m) {
    var c = m && m.creator;
    return !!(c && c.status === 'canceled' && c.canceled_reason === 'approval_expired');
  }

  // What the person picked at sign-up: profile.signup_intent from the server ('creator' | 'client' | null).
  // Only when the server has no answer does this device's kinlo_intent (or ?intent=creator) count.
  function wantsToCreate(m) {
    var intent = m && m.profile ? m.profile.signup_intent : null;
    if (intent === 'creator') return true;
    if (intent === 'client') return false;
    return creatorIntent();
  }

  function homeFor(m) {
    if (!m) return '/login';
    if (m.role === 'admin') return '/admin/queue';
    if (approvalExpired(m)) return '/seller/onboarding';
    var state = creatorState(m);
    if (state !== 'none') return STATUS_HOME[state] || '/seller/dashboard';
    // Real accounts stay role 'client' until /api/apply succeeds, so a creator-to-be is a client with
    // signup_intent 'creator' and no creator row. (role 'creator' without a row is kept for safety.)
    if (m.role === 'creator' || wantsToCreate(m)) return '/seller/onboarding';
    return '/seeker/dashboard';
  }

  function inboxFor(m) {
    if (!m) return '/login';
    if (m.role === 'admin') return homeFor(m);
    if (m.creator || m.role === 'creator') return '/seller/messages';
    return '/seeker/messages';
  }

  function here() { return location.pathname + location.search; }
  function samePath(a, b) {
    var strip = function (p) { return (p.split('?')[0].replace(/\.html$/, '').replace(/\/+$/, '')) || '/'; };
    return strip(a) === strip(b);
  }

  function setGuard(state) { document.documentElement.setAttribute('data-guard', state); }

  function consentGate(m) {
    if (typeof window.KinloConsentGate === 'function') return Promise.resolve(window.KinloConsentGate(m));
    return Promise.resolve(true);
  }

  function guard(opts) {
    opts = opts || {};
    var roles = opts.role ? [].concat(opts.role) : null;
    var statuses = opts.statuses ? [].concat(opts.statuses) : null;
    return me().then(function (m) {
      if (!m) {
        location.replace('/login?redirect=' + encodeURIComponent(here()));
        return null;
      }
      guarded = true;
      var state = creatorState(m);
      var roleOk = !roles || roles.indexOf(m.role) !== -1;
      var statusOk = !statuses || statuses.indexOf(state) !== -1 ||
        (state.indexOf('hidden:') === 0 && statuses.indexOf('hidden') !== -1);
      if (!(roleOk && statusOk)) {
        var home = homeFor(m);
        if (!samePath(home, location.pathname)) {
          location.replace(home);
          return null;
        }
      }
      var gate = opts.consent === false ? Promise.resolve(true) : consentGate(m);
      return gate.then(function () {
        setGuard('ok');
        return m;
      });
    }).catch(function (err) {
      if (err && err.code === 'mfa_required') return null; // api() is already moving to /admin/mfa
      setGuard('error');
      fatal(err);
      return null;
    });
  }

  function fatal(err) {
    var box = document.createElement('div');
    box.className = 'app-fatal';
    box.setAttribute('role', 'alert');
    box.innerHTML = '<p class="app-fatal-title">We couldn\u2019t load this page.</p>' +
      '<p class="app-fatal-msg"></p><button type="button" class="app-btn app-btn-primary">Try again</button>';
    box.querySelector('.app-fatal-msg').textContent = message(err);
    box.querySelector('button').addEventListener('click', function () { location.reload(); });
    document.body.appendChild(box);
  }

  function signOut() {
    return api('POST', '/api/auth/signout', {}).then(
      function () { done(); },
      function (err) {
        if (err.status === 401) return done();
        toast(err, { type: 'error' });
        throw err;
      }
    );
    function done() {
      // Keep a creator's kinlo_intent (the fallback when the server has no signup_intent); forget it
      // only when this person signed up as a client.
      var wasClient = cachedMe && cachedMe.profile && cachedMe.profile.signup_intent === 'client';
      mePromise = null;
      cachedMe = null;
      if (wasClient) {
        try { localStorage.removeItem('kinlo_intent'); } catch (e) { /* ignore */ }
      }
      location.assign('/login');
    }
  }

  // ---------------------------------------------------------------- UI helpers

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function displayName(m) {
    return (m && ((m.profile && m.profile.display_name) || (m.creator && m.creator.display_name))) || 'Your account';
  }

  function navUser(el) {
    var host = typeof el === 'string' ? document.querySelector(el) : el;
    if (!host) return Promise.resolve(null);
    return me().then(function (m) {
      if (!m) {
        host.innerHTML = '<a class="app-btn app-btn-secondary app-btn-sm" href="/login?redirect=' +
          encodeURIComponent(here()) + '">Log in</a>';
        return null;
      }
      var name = displayName(m);
      host.innerHTML =
        '<div class="app-user">' +
        '<button type="button" class="app-user-btn" aria-haspopup="menu" aria-expanded="false">' +
        '<span class="app-avatar" aria-hidden="true">' + esc(name.trim().charAt(0).toUpperCase() || 'K') + '</span>' +
        '<span class="app-user-name">' + esc(name) + '</span>' +
        '<span class="app-caret" aria-hidden="true"></span></button>' +
        '<div class="app-user-menu" role="menu" hidden>' +
        '<a role="menuitem" href="' + esc(homeFor(m)) + '">My home</a>' +
        '<button type="button" role="menuitem" data-signout>Sign out</button>' +
        '</div></div>';
      var btn = host.querySelector('.app-user-btn');
      var menu = host.querySelector('.app-user-menu');
      function setOpen(open) {
        menu.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
      }
      btn.addEventListener('click', function (e) { e.stopPropagation(); setOpen(menu.hidden); });
      document.addEventListener('click', function (e) { if (!host.contains(e.target)) setOpen(false); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
      var out = host.querySelector('[data-signout]');
      out.addEventListener('click', function () {
        out.disabled = true;
        out.textContent = 'Signing out\u2026';
        signOut().catch(function () { out.disabled = false; out.textContent = 'Sign out'; });
      });
      return m;
    }).catch(function () {
      host.innerHTML = '';
      return null;
    });
  }

  var toastHost = null;
  function toast(msg, opts) {
    opts = opts || {};
    var type = opts.type || (msg instanceof Error ? 'error' : 'info');
    var text = msg instanceof Error ? (msg.message || message(msg)) : String(msg);
    if (!toastHost || !document.body.contains(toastHost)) {
      toastHost = document.createElement('div');
      toastHost.className = 'app-toasts';
      toastHost.setAttribute('aria-live', 'polite');
      toastHost.setAttribute('role', 'status');
      document.body.appendChild(toastHost);
    }
    var t = document.createElement('div');
    t.className = 'app-toast is-' + type;
    t.textContent = text;
    toastHost.appendChild(t);
    var ms = opts.duration || (type === 'error' ? 6000 : 3500);
    setTimeout(function () {
      t.classList.add('is-leaving');
      setTimeout(function () { t.remove(); }, 250);
    }, ms);
    return t;
  }

  // modal({title, body: string|Node, actions: [{label, kind:'primary'|'secondary'|'danger', value, onClick}],
  //        dismissible}) -> {el, close(value), result: Promise<value>}
  function modal(opts) {
    opts = opts || {};
    var resolve;
    var result = new Promise(function (r) { resolve = r; });
    var lastFocus = document.activeElement;
    var backdrop = document.createElement('div');
    backdrop.className = 'app-modal-backdrop';
    var box = document.createElement('div');
    box.className = 'app-modal';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    var titleId = 'app-modal-title-' + Math.random().toString(36).slice(2, 8);
    if (opts.title) box.setAttribute('aria-labelledby', titleId);
    box.innerHTML = (opts.title ? '<h2 class="app-modal-title" id="' + titleId + '"></h2>' : '') +
      '<div class="app-modal-body"></div><div class="app-modal-actions"></div>';
    if (opts.title) box.querySelector('.app-modal-title').textContent = opts.title;
    var bodyEl = box.querySelector('.app-modal-body');
    if (opts.body instanceof Node) bodyEl.appendChild(opts.body);
    else if (opts.body) bodyEl.textContent = opts.body;
    var actionsEl = box.querySelector('.app-modal-actions');
    var dismissible = opts.dismissible !== false;

    function close(value) {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      document.body.classList.remove('app-modal-open');
      if (lastFocus && lastFocus.focus) lastFocus.focus();
      resolve(value);
    }
    function onKey(e) {
      if (e.key === 'Escape' && dismissible) close(undefined);
      if (e.key === 'Tab') {
        var f = box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (!box.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    (opts.actions || [{ label: 'OK', kind: 'primary', value: true }]).forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'app-btn app-btn-' + (a.kind || 'secondary');
      b.textContent = a.label;
      b.addEventListener('click', function () {
        if (typeof a.onClick === 'function') {
          var r = a.onClick(handle);
          if (r === false) return;
        }
        close(a.value);
      });
      actionsEl.appendChild(b);
    });
    backdrop.addEventListener('mousedown', function (e) { if (e.target === backdrop && dismissible) close(undefined); });
    document.addEventListener('keydown', onKey);
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
    document.body.classList.add('app-modal-open');
    var focusEl = box.querySelector('input, select, textarea') || actionsEl.querySelector('.app-btn-primary, .app-btn-danger') || actionsEl.querySelector('button');
    if (focusEl) focusEl.focus();
    var handle = { el: box, close: close, result: result };
    return handle;
  }

  var confirming = false;
  function confirmBox(opts) {
    opts = opts || {};
    if (confirming) return Promise.resolve(false); // a double submit must not stack a second box (or act twice)
    confirming = true;
    return modal({
      title: opts.title || 'Are you sure?',
      body: opts.body || '',
      actions: [
        { label: opts.cancelText || 'Cancel', kind: 'secondary', value: false },
        { label: opts.confirmText || 'Confirm', kind: opts.danger ? 'danger' : 'primary', value: true }
      ]
    }).result.then(function (v) { confirming = false; return v === true; });
  }

  var SHRINK_EDGE = 2000;
  function shrinkImage(file) {
    var type = file && file.type;
    if (!/^image\/(jpeg|png|webp)$/.test(type || '') || typeof createImageBitmap !== 'function') return Promise.resolve(file);
    return createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bmp) {
      var scale = SHRINK_EDGE / Math.max(bmp.width, bmp.height);
      if (!(scale < 1)) { bmp.close(); return file; }
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      var ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      return new Promise(function (resolve) { canvas.toBlob(resolve, type, 0.85); }).then(function (blob) {
        // toBlob falls back to PNG for a type the browser can't write (WebP on older Safari): keep the original then.
        if (!blob || blob.type !== type || blob.size >= file.size) return file;
        return new File([blob], file.name, { type: type, lastModified: file.lastModified });
      });
    }).catch(function () { return file; });
  }

  // Back/forward can bring a signed-in page back from memory after signing out: load it again so the guard decides.
  window.addEventListener('pageshow', function (e) { if (e.persisted && guarded) location.reload(); });

  var MAX_ORIGINAL_BYTES = 30 * 1024 * 1024;
  function isImageBytes(file) {
    if (!file || !file.size || typeof file.slice !== 'function') return Promise.resolve(false);
    return file.slice(0, 12).arrayBuffer().then(function (buf) {
      var b = new Uint8Array(buf);
      var at = function (i, s) { for (var k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false; return true; };
      return (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) || (b[0] === 0x89 && at(1, 'PNG')) || (at(0, 'RIFF') && at(8, 'WEBP'));
    }, function () { return false; });
  }

  window.KinloApp = {
    api: api,
    me: me,
    guard: guard,
    homeFor: homeFor,
    approvalExpired: approvalExpired,
    inboxFor: inboxFor,
    creatorState: creatorState,
    signOut: signOut,
    navUser: navUser,
    toast: toast,
    consentGate: consentGate,
    message: message,
    modal: modal,
    confirm: confirmBox,
    esc: esc,
    shrinkImage: shrinkImage,
    MAX_ORIGINAL_BYTES: MAX_ORIGINAL_BYTES,
    isImageBytes: isImageBytes
  };
})();
