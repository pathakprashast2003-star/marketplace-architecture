/* ── Creator profile: /c/<slug>  (creator.html) ─────────────────────────────
   Data: GET /api/creators/<slug> -> {state: visible|not_found|unavailable, creator, services, media, claims, reviews}.
   Each section only shows when the backend has content for it; nothing is filled with sample text.
   Before launch only (the live search has zero creators), a sample slug from js/creators-data.js shows that
   sample, clearly labelled, with requests switched off.
   Needs js/kinlo-app.js + js/kinlo-public.js (+ js/auth-guard.js for the Turnstile token). */
(function () {
  'use strict';

  const P = window.KinloPublic;
  const A = window.KinloApp;
  const esc = P.esc;
  const abs = (p) => (/^(https?:)?\//.test(p) ? p : '/' + p);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const main = document.getElementById('cpx');
  const toastEl = document.getElementById('exploreToast');

  const fromPath = (location.pathname.match(/^\/c\/([^/?#]+)/) || [])[1];
  const slug = decodeURIComponent(fromPath || new URLSearchParams(location.search).get('slug') || '').toLowerCase();

  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => toastEl.classList.remove('is-visible'), 2600);
  }

  /* ── nav: user + saved badge (signed in -> /seeker/saved) ── */
  P.navUser();
  const savedNav = document.getElementById('shortlistToggleBtn');
  if (savedNav) savedNav.addEventListener('click', () => { location.href = P.saves.signedIn ? '/seeker/saved' : '/explore?saved=1'; });
  P.saves.init().then(() => P.saves.paintBadge());

  /* ── view models ── */
  const LINKS = ['website', 'instagram', 'vimeo', 'youtube'];
  const realLink = (u) => typeof u === 'string' && /^https:\/\/|^http:\/\//.test(u) && u !== '#';

  function paragraphs(text) {
    if (Array.isArray(text)) return text.filter(Boolean);
    return String(text || '').split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  }
  const FORMAT = { in_person: 'In person', online: 'Online', both: 'In person or online' };
  const LEVEL = { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced', all: 'All levels' };
  function svcPrice(s) {
    if (s.price_on_request || s.price_cents == null) return 'On request';
    return P.money(s.price_cents);
  }
  function duration(min) {
    if (!min) return '';
    if (min < 60) return min + ' min';
    const h = Math.floor(min / 60), m = min % 60;
    return h + ' h' + (m ? ' ' + m + ' min' : '');
  }

  function fromApi(page) {
    const c = page.creator || {};
    const media = Array.isArray(page.media) ? page.media : [];
    const services = Array.isArray(page.services) ? page.services : [];
    const links = {};
    LINKS.forEach((k) => { if (realLink(c[k + '_url'])) links[k] = c[k + '_url']; });
    return {
      sample: false, id: c.id, slug: c.slug, name: c.display_name || 'Creator', headline: c.headline || '',
      about: paragraphs(c.about), category: c.category_slug, categoryLabel: P.categoryLabel(c.category_slug),
      place: [c.city, c.region].filter(Boolean).join(', '), remote: !!c.works_remote,
      price: P.price(c), hasPrice: !(c.price_on_request || c.starting_price_cents == null),
      founding: c.founding_number != null, tags: Array.isArray(c.tags) ? c.tags : [], links,
      portfolio: realLink(c.portfolio_url) ? c.portfolio_url : null,
      cover: c.cover_src || null, avatar: c.avatar_src || null, reel: null,
      work: media.filter((m) => m.kind === 'image' && m.src).map((m) => ({ src: m.src, caption: '' })),
      videos: media.filter((m) => m.kind === 'video_link' && realLink(m.url)).map((m) => ({ url: m.url, provider: m.provider })),
      services: services.filter((s) => s.kind !== 'class').map((s) => ({
        title: s.title, desc: s.description || '', price: svcPrice(s), unit: duration(s.duration_minutes)
      })),
      classes: services.filter((s) => s.kind === 'class').map((s) => ({
        title: s.title, desc: s.description || '', format: FORMAT[s.format] || '', level: LEVEL[s.skill_level] || '',
        group: s.group_size ? 'Up to ' + s.group_size : '', length: duration(s.duration_minutes), price: svcPrice(s)
      })),
      claims: (Array.isArray(page.claims) ? page.claims : []).filter((k) => k && k.claim),
      reviews: (Array.isArray(page.reviews) ? page.reviews : []).filter((r) => r && r.rating)
    };
  }

  function fromSample(c) {
    const p = c.profile || {};
    return {
      sample: true, id: null, slug: c.slug, name: c.creator, headline: p.headline || c.bio || '',
      about: paragraphs(p.about || [c.bio]), category: null, sampleCat: c.cat, categoryLabel: c.craft,
      place: c.city, remote: !!p.remote, price: c.rate, hasPrice: true, founding: false, tags: c.tags || [],
      links: {}, portfolio: null, cover: abs(c.src), avatar: null, reel: c.reel ? abs(c.reel) : null,
      work: (c.gallery || []).map((g) => ({ src: abs(g.src), caption: g.caption || '' })), videos: [],
      services: (p.services || []).map((s) => ({ title: s.title, desc: s.desc || '', price: P.money(s.price * 100), unit: s.unit || '' })),
      classes: (p.classes || []).map((k) => ({ title: k.title, desc: '', format: k.format, level: k.level, group: k.group, length: '', price: P.money(k.price * 100) })),
      claims: [], reviews: []
    };
  }

  /* ── states ── */
  function stateView(kind, err) {
    const views = {
      not_found: ['Nothing here', "We couldn't find that creator.", "The link may be old, or the profile isn't live yet."],
      unavailable: ['Not available', 'This profile is no longer available.', 'The creator has paused or closed their Kinlo profile. Other creators may be able to help.'],
      error: ['Something went wrong', "We couldn't load this profile.", err ? A.message(err) : 'Please try again in a moment.']
    };
    const v = views[kind];
    document.title = (kind === 'unavailable' ? 'Profile unavailable' : kind === 'error' ? 'Profile' : 'Creator not found') + ' · Kinlo';
    let robots = document.head.querySelector('meta[name="robots"]');
    if (!robots) { robots = document.createElement('meta'); robots.name = 'robots'; document.head.appendChild(robots); }
    robots.content = 'noindex';
    main.setAttribute('data-state', kind);
    main.innerHTML = `
      <section class="cpx-missing">
        <p class="cpx-eyebrow">${esc(v[0])}</p>
        <h1 class="cpx-title">${esc(v[1])}</h1>
        <p class="cpx-sub">${esc(v[2])}</p>
        ${kind === 'error' ? '<button type="button" class="cpx-btn" id="cpxRetry">Try again</button> ' : ''}<a class="cpx-btn" href="/explore">Browse all creators</a>
      </section>`;
    const retry = document.getElementById('cpxRetry');
    if (retry) retry.addEventListener('click', () => location.reload());
  }

  function preLaunchSample() {
    const s = (window.KINLO_CREATORS || []).find((x) => x.slug === slug);
    if (!s) return Promise.resolve(null);
    return A.api('GET', '/api/creators').then((d) => (d && Number(d.total) === 0 ? s : null)).catch(() => null);
  }

  function boot() {
    if (!/^[a-z0-9-]{3,80}$/.test(slug)) return stateView('not_found');
    main.setAttribute('aria-busy', 'true');
    A.api('GET', '/api/creators/' + encodeURIComponent(slug)).then((page) => {
      if (page && page.state === 'visible' && page.creator) return render(fromApi(page));
      return stateView('not_found');
    }).catch((err) => {
      if (err.status === 410) return stateView('unavailable');
      if (err.status === 404) {
        return preLaunchSample().then((s) => (s ? render(fromSample(s)) : stateView('not_found')));
      }
      return stateView('error', err);
    }).then(() => main.setAttribute('aria-busy', 'false'));
  }

  /* ── page ── */
  const ic = {
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.4"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="7.5" r="1.4"/></svg>',
    wifi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1" fill="currentColor"/></svg>',
    save: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    check: '<svg class="cpx-check-svg" viewBox="0 0 24 24" fill="none" stroke="#64748B" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
  };
  const LINK_ICONS = {
    instagram: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#D6249F"/><rect x="6.5" y="6.5" width="11" height="11" rx="3.2" fill="none" stroke="#fff" stroke-width="1.6"/><circle cx="12" cy="12" r="2.8" fill="none" stroke="#fff" stroke-width="1.6"/><circle cx="15.4" cy="8.6" r="0.8" fill="#fff"/></svg>',
    vimeo: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#1AB7EA"/><path fill="#fff" d="M17.6 9.2c-.05 1.1-.84 2.65-2.35 4.6-1.56 2.03-2.88 3.05-3.96 3.05-.67 0-1.24-.62-1.7-1.85l-.93-3.4c-.34-1.24-.71-1.85-1.11-1.85-.09 0-.39.18-.9.54l-.54-.7 1.67-1.49c.75-.65 1.32-1 1.7-1.03.89-.09 1.44.52 1.65 1.84.22 1.41.38 2.29.46 2.63.26 1.17.54 1.75.85 1.75.24 0 .6-.38 1.08-1.13.48-.75.74-1.33.77-1.72.07-.65-.19-.98-.77-.98-.27 0-.56.06-.85.19.57-1.84 1.64-2.75 3.23-2.7 1.19.03 1.74.8 1.68 2.3z"/></svg>',
    youtube: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#FF0000"/><path fill="#fff" d="M10 8.6v6.8l5.8-3.4z"/></svg>',
    website: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#3B54EE"/><g fill="none" stroke="#fff" stroke-width="1.4"><circle cx="12" cy="12" r="5.5"/><path d="M6.5 12h11M12 6.5c1.5 1.6 2.3 3.4 2.3 5.5s-.8 3.9-2.3 5.5c-1.5-1.6-2.3-3.4-2.3-5.5s.8-3.9 2.3-5.5z"/></g></svg>'
  };
  const LINK_LABELS = { instagram: 'Instagram', vimeo: 'Vimeo', youtube: 'YouTube', website: 'Website' };
  function linksRow(links) {
    const keys = Object.keys(links || {}).filter((k) => realLink(links[k]) && LINK_ICONS[k]);
    if (!keys.length) return '';
    return `<div class="cpx-links" aria-label="Web links">${keys.map((k) => `<a class="cpx-link-item" href="${esc(links[k])}" target="_blank" rel="noopener nofollow ugc" aria-label="${esc(LINK_LABELS[k])}" title="${esc(LINK_LABELS[k])}">${LINK_ICONS[k]}</a>`).join('')}</div>`;
  }
  const sec = (id, title, body, note) => body ? `
    <section class="cpx-sec" id="${id}" data-reveal>
      <div class="cpx-sec-head"><h2 class="cpx-h">${title}</h2>${note ? `<span class="cpx-note">${note}</span>` : ''}</div>
      ${body}
    </section>` : '';

  function setMeta(v) {
    const desc = v.name + ', ' + v.categoryLabel + (v.place ? ' in ' + v.place : '') + '. ' + (v.headline ? v.headline + '. ' : '') +
      (v.sample ? 'Sample profile on Kinlo.' : 'Contact them directly on Kinlo. 0% commission.');
    const url = location.origin + '/c/' + v.slug;
    const img = v.cover || v.avatar;
    const tags = { description: desc, 'og:title': v.name + ' · ' + v.categoryLabel, 'og:description': desc, 'og:url': url, 'og:type': 'profile', 'twitter:card': 'summary_large_image' };
    if (img) tags['og:image'] = new URL(img, location.origin).href;
    Object.keys(tags).forEach((k) => {
      const attr = k.indexOf('og:') === 0 ? 'property' : 'name';
      let m = document.head.querySelector('meta[' + attr + '="' + k + '"]');
      if (!m) { m = document.createElement('meta'); m.setAttribute(attr, k); document.head.appendChild(m); }
      m.setAttribute('content', tags[k]);
    });
    let l = document.head.querySelector('link[rel="canonical"]');
    if (!l) { l = document.createElement('link'); l.rel = 'canonical'; document.head.appendChild(l); }
    l.href = url;
    if (v.sample) {
      const r = document.createElement('meta'); r.name = 'robots'; r.content = 'noindex'; document.head.appendChild(r);
    }
  }

  function render(v) {
    const first = v.name.split(' ')[0];
    const cover = v.cover || v.avatar || (v.work[0] && v.work[0].src) || null;
    const work = v.work.filter((w) => w.src !== cover).slice(0, 5);
    document.title = v.name + ' · ' + v.categoryLabel + ' · Kinlo';
    setMeta(v);
    main.setAttribute('data-state', v.sample ? 'sample' : 'visible');

    const facts = [
      v.place ? [ic.pin, 'Based in ' + v.place, 'blue'] : null,
      [ic.tag, v.categoryLabel, 'purple'],
      v.remote ? [ic.wifi, 'Works remotely too', 'cyan'] : null
    ].filter(Boolean);
    const status = v.sample
      ? '<span class="cpx-status-item cpx-status--amber"><span class="cpx-status-dot"></span>Sample profile</span>'
      : '<span class="cpx-status-item cpx-status--approved"><span class="cpx-status-dot"></span>Reviewed by a person</span>';
    const crumbCat = v.category ? `<a href="/explore?category=${esc(v.category)}">${esc(v.categoryLabel)}</a><span>›</span>` : '';
    const reqText = v.sample ? 'Sample profile' : 'Send request';

    main.innerHTML = `
      ${v.sample ? `<p class="kp-sample-banner" id="sampleBanner"><b>Sample profile — real creators appear at launch.</b> This example shows what a profile looks like. You can't contact it. <a href="/#join">Get an email when matching creators are live.</a></p>` : ''}
      <nav class="cpx-crumbs" aria-label="Breadcrumb">
        <a href="/explore">Explore</a><span>›</span>${crumbCat}<b>${esc(v.name)}</b>
      </nav>

      <div class="cpx-layout">
        <div class="cpx-col">
          <header class="cpx-intro">
            <div class="cpx-intro-text" data-reveal>
              <div class="cpx-title-wrap">
                <h1 class="cpx-title">${esc(v.name)}</h1>
                ${v.founding ? '<span class="cpx-founding-badge">Founding member</span>' : ''}
                <button type="button" class="cpx-share" id="cpxShare" aria-label="Share ${esc(v.name)}'s profile"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg><span>Share</span></button>
              </div>
              ${v.headline ? `<p class="cpx-headline">${esc(v.headline)}</p>` : ''}
              <ul class="cpx-facts cpx-facts-grid">
                ${facts.map((f, i) => `<li class="cpx-fact-cell cpx-fact-cell--${f[2]}" style="--i: ${i}"><span class="cpx-fact-icon cpx-fact-icon--${f[2]}">${f[0]}</span><span class="cpx-fact-divider"></span><span class="cpx-fact-label">${esc(f[1])}</span></li>`).join('')}
              </ul>
              <hr class="cpx-hero-divider">
              <div class="cpx-meta-bar">
                <div class="cpx-status-line">${status}</div>
                ${linksRow(v.links)}
              </div>
            </div>
          </header>

          ${sec('about', 'About', (v.about.length || v.tags.length) ? `
            <div class="cpx-about">
              ${v.about.map((t) => `<p>${esc(t)}</p>`).join('')}
              ${v.tags.length ? `<div class="cpx-about-grid"><div><p class="cpx-about-k">Specialties</p><div class="cpx-about-tags">${v.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div></div></div>` : ''}
              ${v.portfolio ? `<p><a class="cpx-textlink" href="${esc(v.portfolio)}" target="_blank" rel="noopener nofollow ugc">See ${esc(first)}'s portfolio ›</a></p>` : ''}
            </div>` : '')}

          ${sec('work', 'Work', (work.length || v.videos.length) ? `
            ${work.length ? `<div class="cpx-grid">${work.map((g, i) => `
              <button type="button" class="cpx-thumb${i === 0 ? ' is-wide' : ''}" data-shot="${i}" aria-label="Open image ${i + 1}">
                <img src="${esc(g.src)}" alt="${esc(g.caption || 'Work by ' + v.name)}" loading="lazy" decoding="async">
              </button>`).join('')}</div>` : ''}
            ${v.videos.length ? `<ul class="cpx-video-links">${v.videos.map((x) => `<li><a class="cpx-textlink" href="${esc(x.url)}" target="_blank" rel="noopener nofollow ugc">Watch on ${esc(x.provider ? x.provider.charAt(0).toUpperCase() + x.provider.slice(1) : 'video site')} ›</a></li>`).join('')}</ul>` : ''}` : '', v.sample ? 'Sample images' : '')}

          ${sec('services', 'Services', v.services.length ? `
            <div class="cpx-table-wrap">
              <table class="cpx-table cpx-svc-table">
                <thead><tr><th scope="col">Service</th><th scope="col" class="is-num">Price</th><th scope="col"><span class="cpx-sr">Action</span></th></tr></thead>
                <tbody>${v.services.map((s) => `
                  <tr class="cpx-svc-row">
                    <th scope="row"><span class="cpx-svc-t">${esc(s.title)}</span>${s.desc ? `<span class="cpx-svc-d">${esc(s.desc)}</span>` : ''}</th>
                    <td class="is-num"><span class="cpx-svc-p">${esc(s.price)}</span>${s.unit ? `<span class="cpx-svc-u">${esc(s.unit)}</span>` : ''}</td>
                    <td class="is-act"><button type="button" class="cpx-mini-btn" data-request data-service="${esc(s.title)}"><span>Ask</span><span class="cpx-btn-arrow" aria-hidden="true">→</span></button></td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>` : '', v.sample ? 'Example prices' : '')}

          ${sec('classes', 'Classes', v.classes.length ? `
            <div class="cpx-table-wrap"><table class="cpx-table cpx-class-table">
              <thead><tr><th scope="col">Class</th><th scope="col">Format</th><th scope="col">Level</th><th scope="col">Group</th><th scope="col" class="is-num">Price</th><th scope="col"><span class="cpx-sr">Ask</span></th></tr></thead>
              <tbody>${v.classes.map((k) => `
                <tr><th scope="row">${esc(k.title)}${k.length ? `<span class="cpx-svc-d">${esc(k.length)}</span>` : ''}</th><td>${esc(k.format || '—')}</td><td>${esc(k.level || '—')}</td><td>${esc(k.group || '—')}</td><td class="is-num"><b>${esc(k.price)}</b></td><td class="is-act"><button type="button" class="cpx-mini-btn" data-request data-service="${esc(k.title)}">Ask</button></td></tr>`).join('')}
              </tbody></table>
              <p class="cpx-table-foot">Ask ${esc(first)} for the next date. You pay ${esc(first)} directly.</p></div>` : '', v.sample ? 'Example classes' : '')}

          ${sec('credentials', 'Licences and insurance', v.claims.length ? `
            <div class="cpx-table-wrap"><table class="cpx-table cpx-cred-table">
              <thead><tr><th scope="col">Licence or insurance</th><th scope="col">Status</th></tr></thead>
              <tbody>${v.claims.map((x) => `<tr><th scope="row" class="cpx-cred-n">${esc(x.claim)}</th><td class="cpx-cred-b ${x.verified ? 'is-ok' : ''}">${x.verified ? 'Document checked by Kinlo' : 'Self-reported'}</td></tr>`).join('')}</tbody></table>
              <p class="cpx-table-foot">Ask ${esc(first)} for copies before you book.</p></div>` : '')}

          ${sec('booking', 'How booking works', `
            <ol class="cpx-steps">
              <li><b>1</b><h3>Send a request</h3><p>Tell ${esc(first)} the date, place and what you need. Free to ask. Sign in with a one-time email code.</p></li>
              <li><b>2</b><h3>Get a reply</h3><p>${esc(first)} answers in your Kinlo inbox, and we email you when they do.</p></li>
              <li><b>3</b><h3>Agree the details</h3><p>Settle the scope, price and deposit directly with ${esc(first)}.</p></li>
              <li><b>4</b><h3>Pay ${esc(first)} directly</h3><p>Kinlo takes no commission. Your money goes straight to ${esc(first)}.</p></li>
            </ol>`)}

          ${sec('reviews', 'Reviews', v.reviews.length ? `
            <div class="cpx-reviews">${v.reviews.map((r) => `
              <figure class="cpx-review"><p class="cpx-review-stars" aria-label="${r.rating} out of 5">${'★'.repeat(Math.max(0, Math.min(5, r.rating)))}${'☆'.repeat(5 - Math.max(0, Math.min(5, r.rating)))}</p>
              ${r.body ? `<blockquote>${esc(r.body)}</blockquote>` : ''}
              <figcaption>${esc(new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }))}</figcaption></figure>`).join('')}</div>` : `
            <div class="cpx-empty"><p class="cpx-empty-t">No reviews yet</p><p>Reviews appear after clients work with ${esc(first)} through Kinlo. Only people who sent a request can leave one.</p></div>`)}

          ${v.sample ? '' : '<p class="cpx-report"><button type="button" class="cpx-textbtn" id="cpxReport">Report this profile</button></p>'}
        </div>

        <aside class="cpx-side">
          <div class="cpx-cover" data-reveal>
            ${cover ? `<img src="${esc(cover)}" alt="${esc(v.name)}" fetchpriority="high" decoding="async">` : ''}
            <span class="kp-initials" ${cover ? 'hidden' : ''} aria-hidden="true">${esc(v.name.charAt(0).toUpperCase())}</span>
            ${v.reel && !reduce ? `<video src="${esc(v.reel)}" muted loop playsinline autoplay preload="metadata"></video>
            <button type="button" class="cpx-play" id="cpxPlay" aria-label="Pause reel"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/></svg></button>` : ''}
          </div>
          <div class="cpx-card">
            <div class="cpx-card-rate-row">
              <p class="cpx-card-rate"><b>${esc(v.price)}</b></p>
            </div>
            <p class="cpx-card-from">${v.hasPrice ? 'Starting price.' : 'Ask for a quote.'}${v.services.length || v.classes.length ? ' Details below.' : ''}</p>
            <button type="button" class="cpx-btn cpx-btn-full" data-request ${v.sample ? 'aria-disabled="true"' : ''}>${reqText}</button>
            <button type="button" class="cpx-btn-ghost" id="cpxSave" data-save aria-pressed="false">${ic.save}<span>Save</span></button>
            ${v.sample ? '' : '<button type="button" class="cpx-btn-ghost" id="cpxContact" data-contact>Show contact details</button><div class="kp-contact" id="cpxContactOut" hidden></div>'}
            <ul class="cpx-card-list">
              <li>${ic.check}<span>0% commission. Pay ${esc(first)} directly.</span></li>
              <li>${ic.check}<span>Free to ask. Sign in with a one-time email code.</span></li>
            </ul>
          </div>
        </aside>
      </div>

      <section class="cpx-more-sec" data-reveal id="cpxMore" hidden></section>

      <div class="cpx-dock">
        <p><b>${esc(v.price)}</b></p>
        <button type="button" class="cpx-btn" data-request>${reqText}</button>
      </div>

      <div class="cpx-lb" id="cpxLb" hidden>
        <button type="button" class="cpx-lb-x" aria-label="Close">×</button>
        <button type="button" class="cpx-lb-nav" data-d="-1" aria-label="Previous">‹</button>
        <figure><img alt=""><figcaption></figcaption></figure>
        <button type="button" class="cpx-lb-nav" data-d="1" aria-label="Next">›</button>
      </div>`;

    wire(v, work, cover);
  }

  function wire(v, work, cover) {
    const coverImg = main.querySelector('.cpx-cover img');
    if (coverImg) coverImg.addEventListener('error', () => { coverImg.remove(); const i = main.querySelector('.cpx-cover .kp-initials'); if (i) i.hidden = false; }, { once: true });
    main.querySelectorAll('.cpx-thumb img').forEach((img) => img.addEventListener('error', () => { const b = img.closest('.cpx-thumb'); if (b) b.remove(); }, { once: true }));

    /* reveal */
    const els = main.querySelectorAll('[data-reveal]');
    if ('IntersectionObserver' in window && !reduce) {
      const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -6% 0px' });
      els.forEach((el) => io.observe(el));
    } else els.forEach((el) => el.classList.add('is-in'));

    /* reel (samples only) */
    const vid = main.querySelector('.cpx-cover video');
    const play = document.getElementById('cpxPlay');
    if (vid) {
      vid.addEventListener('playing', () => vid.classList.add('is-on'));
      vid.addEventListener('error', () => { vid.remove(); if (play) play.remove(); });
      if (play) play.addEventListener('click', () => {
        if (vid.paused) { vid.play(); play.setAttribute('aria-label', 'Pause reel'); }
        else { vid.pause(); play.setAttribute('aria-label', 'Play reel'); }
      });
    }

    /* share */
    const shareBtn = document.getElementById('cpxShare');
    shareBtn.addEventListener('click', async () => {
      const url = location.origin + '/c/' + v.slug;
      const label = shareBtn.querySelector('span');
      try {
        if (navigator.share) { await navigator.share({ title: v.name + ' on Kinlo', url }); return; }
        await navigator.clipboard.writeText(url);
        label.textContent = 'Link copied';
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        label.textContent = 'Copy failed';
      }
      setTimeout(() => { label.textContent = 'Share'; }, 2000);
    });

    /* lightbox */
    const lb = document.getElementById('cpxLb');
    const lbImg = lb.querySelector('img');
    const lbCap = lb.querySelector('figcaption');
    let at = 0;
    function show(i) {
      at = (i + work.length) % work.length;
      lbImg.src = work[at].src;
      lbCap.textContent = (work[at].caption ? work[at].caption + ' · ' : '') + (at + 1) + ' of ' + work.length;
    }
    main.querySelectorAll('[data-shot]').forEach((b) => b.addEventListener('click', () => { show(+b.dataset.shot); lb.hidden = false; document.body.style.overflow = 'hidden'; }));
    const closeLb = () => { lb.hidden = true; document.body.style.overflow = ''; };
    lb.querySelector('.cpx-lb-x').addEventListener('click', closeLb);
    lb.addEventListener('click', (e) => { if (e.target === lb) closeLb(); });
    lb.querySelectorAll('.cpx-lb-nav').forEach((b) => b.addEventListener('click', () => show(at + Number(b.dataset.d))));
    addEventListener('keydown', (e) => {
      if (lb.hidden) return;
      if (e.key === 'Escape') closeLb();
      if (e.key === 'ArrowRight') show(at + 1);
      if (e.key === 'ArrowLeft') show(at - 1);
    });

    /* save */
    const card = { id: v.id, slug: v.slug, display_name: v.name, line: v.categoryLabel + (v.place ? ' · ' + v.place : ''), src: cover, sample: v.sample };
    const saveBtn = document.getElementById('cpxSave');
    function paintSave() {
      const on = P.saves.isSaved(card);
      saveBtn.setAttribute('aria-pressed', String(on));
      saveBtn.querySelector('span').textContent = on ? 'Saved' : 'Save';
      P.saves.paintBadge();
    }
    P.saves.init().then(paintSave);
    saveBtn.addEventListener('click', () => {
      saveBtn.disabled = true;
      P.saves.init().then(() => P.saves.toggle(card)).then((on) => {
        toast(on ? 'Saved ' + v.name : 'Removed ' + v.name);
        paintSave();
      }).catch((err) => toast(A.message(err))).then(() => { saveBtn.disabled = false; });
    });

    /* report + contact */
    const rep = document.getElementById('cpxReport');
    if (rep) rep.addEventListener('click', () => P.report(card));
    const contactBtn = document.getElementById('cpxContact');
    if (contactBtn) contactBtn.addEventListener('click', () => {
      contactBtn.disabled = true;
      P.showContact(card, document.getElementById('cpxContactOut')).then(() => { contactBtn.disabled = false; });
    });

    /* request */
    document.addEventListener('click', (e) => {
      const t = e.target.closest('[data-request]');
      if (!t) return;
      e.preventDefault();
      P.openInquiry(card, { service: t.dataset.service });
    });
    P.resumeInquiry((d) => (d.slug === v.slug ? card : null));

    /* more like this (live creators only) */
    if (!v.sample && v.category) {
      A.api('GET', '/api/creators?category=' + encodeURIComponent(v.category)).then((d) => {
        const more = (d && d.results || []).filter((x) => x.slug !== v.slug).slice(0, 3);
        if (!more.length) return;
        const box = document.getElementById('cpxMore');
        box.innerHTML = `<div class="cpx-sec-head"><h2 class="cpx-h">More like ${esc(v.name.split(' ')[0])}</h2><a class="cpx-textlink" href="/explore?category=${esc(v.category)}">See all ›</a></div>
          <div class="cpx-more">${more.map((x) => `
            <a class="cpx-mcard" href="/c/${esc(x.slug)}">
              <span class="cpx-mcard-img">${(x.cover_src || x.avatar_src) ? `<img src="${esc(x.cover_src || x.avatar_src)}" alt="" loading="lazy" decoding="async">` : ''}</span>
              <span class="cpx-mcard-k">${esc(P.categoryLabel(x.category_slug))}</span>
              <span class="cpx-mcard-n">${esc(x.display_name)}</span>
              <span class="cpx-mcard-r">${esc([x.city, P.price(x)].filter(Boolean).join(' · '))}</span>
            </a>`).join('')}</div>`;
        box.querySelectorAll('img').forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
        box.hidden = false;
        box.classList.add('is-in');
      }).catch(() => { /* optional section */ });
    }
  }

  boot();
})();
