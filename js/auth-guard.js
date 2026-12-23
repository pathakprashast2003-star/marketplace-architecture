/*
 * Shared helpers for /signup and /login.
 *
 * - post():   calls an API route and reports what the server ACTUALLY said.
 *             A step only moves forward when the server answers ok.
 * - message(): turns a server error code into a sentence for the person.
 * - token():  gets a fresh Cloudflare Turnstile token (the backend requires one
 *             on every "email me a code" request in production).
 * - trapped(): true when the hidden honeypot field was filled in (bots fill
 *             every field; people never see this one).
 * - safeRedirect(): a same-origin path to go to after sign-in, or null.
 * - rememberRedirect() / pendingRedirect() / clearRedirect(): keep that path in
 *             sessionStorage ('kinlo_redirect') so it survives a Google round trip.
 *             Public pages may store a path there too before sending people to /login.
 */
(function () {
  'use strict';

  var meta = document.querySelector('meta[name="turnstile-sitekey"]');
  var SITEKEY = meta ? meta.content : '';

  var MESSAGES = {
    network: "Can't reach Kinlo right now. Check your connection and try again.",
    rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
    bot_check_failed: "We couldn't confirm you're a person. Please try again.",
    invalid_code: "That code isn't right or has expired. Check your email and try again.",
    invalid_input: 'Please check what you entered and try again.',
    unauthenticated: 'Your session has expired. Please start again.',
    age_restricted: 'You must be at least 18 to continue.',
    terms_required: 'Please accept the Terms of Service and Privacy Policy to continue.',
    terms_outdated: 'Our Terms were just updated. Please reload the page and accept them again.',
    adult_confirmation_required: 'Please confirm you are 18 or older to contact creators.',
    age_gate_required: 'Please enter your date of birth to continue.',
    bot_check_unavailable: "Our bot check isn't answering right now. Please wait a few seconds and try again.",
    bad_origin: 'Please reload the page and try again.',
    already_applied: "You've already applied. We'll email you once a person has reviewed it.",
    too_many_applications: "You've reached the limit of 3 applications. If you think this is a mistake, email support@usekinlo.com.",
    email_not_verified: 'Please confirm your email first: sign in with the 6-digit code we email you.',
    not_mocked: 'This part is not available in the local preview yet.',
    mfa_required: 'Please confirm it is you with your authenticator app.',
    invalid_state: "That can't be done right now. Please reload the page and try again.",
    not_found: "We couldn't find that. It may have been removed.",
    limit_reached: "You've reached the limit for this. Remove something first, then try again.",
    not_a_creator: 'This is only for creator accounts.',
    server_error: 'Something went wrong on our side. Please try again in a moment.',
    sign_in_failed: "Sign-in didn't work. Please try again, or use your email.",
    too_large: 'That is too large. Please shorten it and try again.',
    image_not_approved: 'Only your approved photos can be your profile photo or cover. Pick one from your gallery once a person has approved it.',
    sign_in_unavailable: "Google sign-in isn't available right now. Please use your email, or try again in a few minutes.",
    forbidden: "You don't have access to that."
  };

  // ── Where to go after sign-in ────────────────────────────────────────────
  // Only a path on this site: starts with one "/", no backslash, no spaces or control characters,
  // and never back to /login, /signup or an API route.
  var REDIRECT_KEY = 'kinlo_redirect';

  function safeRedirect(value) {
    if (typeof value !== 'string' || !value || value.length > 2000) return null;
    if (value.charAt(0) !== '/' || value.charAt(1) === '/' || value.indexOf('\\') !== -1) return null;
    if (/[\u0000-\u0020\u007f]/.test(value)) return null;
    var u;
    try { u = new URL(value, location.origin); } catch (e) { return null; }
    if (u.origin !== location.origin) return null;
    var p = u.pathname.replace(/\.html$/, '').replace(/\/+$/, '') || '/';
    if (p === '/login' || p === '/signup' || p === '/api' || p.indexOf('/api/') === 0) return null;
    return u.pathname + u.search + u.hash;
  }

  function rememberRedirect(value) {
    var safe = safeRedirect(value);
    if (safe) {
      try { sessionStorage.setItem(REDIRECT_KEY, safe); } catch (e) { /* private mode */ }
    }
    return safe;
  }

  // The ?redirect= on this page if it is safe, else one stored earlier (Google round trip or a public page).
  function pendingRedirect() {
    var fromUrl = safeRedirect(new URLSearchParams(location.search).get('redirect'));
    if (fromUrl) return fromUrl;
    try { return safeRedirect(sessionStorage.getItem(REDIRECT_KEY)); } catch (e) { return null; }
  }

  function clearRedirect() {
    try { sessionStorage.removeItem(REDIRECT_KEY); } catch (e) { /* ignore */ }
  }

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body)
    })
      .then(function (res) {
        return res.json()
          .catch(function () { return {}; })
          .then(function (data) {
            var ok = res.ok && !!data && data.ok === true;
            var error = (data && data.error) || (res.status === 429 ? 'rate_limited' : (ok ? null : 'unknown'));
            return { ok: ok, status: res.status, error: error, data: data || {} };
          });
      })
      .catch(function () {
        return { ok: false, status: 0, error: 'network', data: {} };
      });
  }

  function message(result, fallback) {
    var code = result && result.error;
    var known = typeof code === 'string' && Object.prototype.hasOwnProperty.call(MESSAGES, code) ? MESSAGES[code] : null;
    return known || fallback || 'Something went wrong. Please try again.';
  }

  // One invisible widget per container; executed on demand, reset after each use
  // because a Turnstile token can only be spent once.
  function token(container) {
    return new Promise(function (resolve) {
      if (!SITEKEY || !container || !window.turnstile) return resolve(undefined);

      var done = false;
      function finish(t) {
        if (done) return;
        done = true;
        container._tsResolve = null;
        resolve(t || undefined);
      }
      container._tsResolve = finish;

      try {
        if (container._tsId == null) {
          container._tsId = window.turnstile.render(container, {
            sitekey: SITEKEY,
            execution: 'execute',
            appearance: 'interaction-only',
            callback: function (t) { if (container._tsResolve) container._tsResolve(t); },
            'error-callback': function () { if (container._tsResolve) container._tsResolve(undefined); }
          });
        } else {
          window.turnstile.reset(container._tsId);
        }
        window.turnstile.execute(container);
      } catch (e) {
        finish(undefined);
      }

      // Never leave the person stuck: the server will answer bot_check_failed if needed.
      setTimeout(function () { finish(undefined); }, 10000);
    });
  }

  function trapped(form) {
    var hp = form && form.querySelector('input[name="company_website"]');
    return !!(hp && hp.value);
  }

  window.KinloAuth = {
    post: post, message: message, token: token, trapped: trapped,
    safeRedirect: safeRedirect, rememberRedirect: rememberRedirect,
    pendingRedirect: pendingRedirect, clearRedirect: clearRedirect
  };
})();
