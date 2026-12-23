/**
 * Explore (/explore): search the live creators through GET /api/creators.
 * Filters map onto the route's query: q, category, city, tag, min_price, max_price (cents), remote, page.
 * Before launch (the unfiltered search answers zero creators) it shows the sample profiles from
 * js/creators-data.js instead, clearly labelled, never mixed with real ones.
 * Needs js/kinlo-app.js + js/kinlo-public.js.
 */
(function () {
  'use strict';

  const P = window.KinloPublic;
  const esc = P.esc;
  const PAGE_SIZE = 24;

  const state = {
    q: '', category: '', city: '', price: 'all', remote: 'all', tag: '',
    page: 1, total: 0, items: [], mode: 'loading', seq: 0
  };

  const $ = (id) => document.getElementById(id);
  const gridEl = $('exploreGrid');
  const searchInput = $('exploreSearchInput');
  const searchClearBtn = $('exploreSearchClear');
  const craftTabs = $('craftTabs');
  const cityFilter = $('cityFilter');
  const rateFilter = $('rateFilter');
  const remoteFilter = $('remoteFilter');
  const gearChips = $('gearChips');
  const filterSummary = $('filterSummary');
  const resetFiltersBtn = $('resetFiltersBtn');
  const loadMoreWrap = $('loadMoreWrap');
  const loadMoreBtn = $('loadMoreBtn');
  const sampleBanner = $('sampleBanner');
  const filterShell = document.querySelector('.nx-filter-shell');
  const shortlistToggleBtn = $('shortlistToggleBtn');
  const shortlistBackdrop = $('shortlistBackdrop');
  const shortlistList = $('shortlistList');
  const shortlistDrawerCount = $('shortlistDrawerCount');
  const toastEl = $('exploreToast');

  const ICON = {
    arrow: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    save: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>'
  };

  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 2800);
  }

  /* ── card models ── */
  function fromApi(c) {
    const place = [c.city, c.region].filter(Boolean).join(', ');
    return {
      id: c.id, slug: c.slug, display_name: c.display_name || 'Creator', headline: c.headline || '',
      kicker: P.categoryLabel(c.category_slug) + (place ? ' · ' + place : '') + (c.works_remote ? ' · Remote' : ''),
      line: P.categoryLabel(c.category_slug) + (place ? ' · ' + place : ''),
      price: P.price(c), src: c.cover_src || c.avatar_src || null, tags: Array.isArray(c.tags) ? c.tags : [],
      founding: c.founding_number != null, sample: false
    };
  }
  function fromSample(c) {
    return {
      id: null, slug: c.slug, display_name: c.creator, headline: c.bio || '', kicker: c.craft + ' · ' + c.city,
      line: c.craft + ' · ' + c.city, price: c.rate, src: c.src ? '/' + String(c.src).replace(/^\//, '') : null,
      tags: c.tags || [], founding: false, sample: true
    };
  }

  /* ── query ── */
  function anyFilter() {
    return !!(state.q.trim() || state.category || state.city.trim() || state.price !== 'all' || state.remote !== 'all' || state.tag);
  }
  function apiQuery(page) {
    const p = new URLSearchParams();
    if (state.q.trim()) p.set('q', state.q.trim().slice(0, 80));
    if (state.category) p.set('category', state.category);
    if (state.city.trim()) p.set('city', state.city.trim().slice(0, 80));
    if (state.tag) p.set('tag', state.tag);
    if (state.price !== 'all') {
      const [min, max] = state.price.split('-');
      if (min) p.set('min_price', min);
      if (max) p.set('max_price', max);
    }
    if (state.remote === 'true') p.set('remote', 'true');
    if (page > 1) p.set('page', String(page));
    return p;
  }
  function syncUrl() {
    const p = new URLSearchParams();
    if (state.q.trim()) p.set('q', state.q.trim());
    if (state.category) p.set('category', state.category);
    if (state.city.trim()) p.set('city', state.city.trim());
    if (state.tag) p.set('tag', state.tag);
    if (state.price !== 'all') p.set('price', state.price);
    if (state.remote !== 'all') p.set('remote', state.remote);
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  function load(reset) {
    const seq = ++state.seq;
    if (reset) {
      state.page = 1;
      gridEl.setAttribute('aria-busy', 'true');
      gridEl.innerHTML = '<p class="kp-skel">Loading creators…</p>';
      loadMoreWrap.hidden = true;
      syncUrl();
    } else {
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = 'Loading…';
    }
    const page = reset ? 1 : state.page + 1;
    const qs = apiQuery(page).toString();
    return window.KinloApp.api('GET', '/api/creators' + (qs ? '?' + qs : '')).then((d) => {
      if (seq !== state.seq) return;
      const results = (d && Array.isArray(d.results) ? d.results : []).map(fromApi);
      state.total = Number(d && d.total) || 0;
      if (reset && state.total === 0 && !anyFilter()) return showSamples();
      setMode('live');
      state.page = page;
      state.items = reset ? results : state.items.concat(results);
      render(reset ? null : results);
    }).catch((err) => {
      if (seq !== state.seq) return;
      if (!reset) {
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = 'Show more';
        showToast(window.KinloApp.message(err));
        return;
      }
      gridEl.setAttribute('aria-busy', 'false');
      gridEl.innerHTML = `<div class="kp-state" data-state="error"><h2>We couldn't load creators</h2>
        <p>${esc(window.KinloApp.message(err))}</p><button type="button" id="retryBtn">Try again</button></div>`;
      $('retryBtn').addEventListener('click', () => load(true));
      filterSummary.textContent = '';
    }).then(() => {
      if (seq === state.seq) { loadMoreBtn.disabled = false; loadMoreBtn.textContent = 'Show more'; }
    });
  }

  function setMode(mode) {
    state.mode = mode;
    document.body.setAttribute('data-explore-mode', mode);
    sampleBanner.hidden = mode !== 'sample';
    if (filterShell) filterShell.hidden = mode === 'sample';
    const pill = $('statTotalPill');
    if (pill) pill.hidden = mode !== 'live';
  }

  function showSamples() {
    setMode('sample');
    state.items = (window.KINLO_CREATORS || []).map(fromSample);
    state.total = state.items.length;
    render(null);
    loadMoreWrap.hidden = true;
    filterSummary.textContent = '';
  }

  /* ── rendering ── */
  function cardHtml(item) {
    const saved = P.saves.isSaved(item);
    const initials = esc((item.display_name || 'K').trim().charAt(0).toUpperCase());
    return `
      <article class="dir-card" data-slug="${esc(item.slug)}" ${item.sample ? 'data-sample="1"' : ''}>
        <div class="ws-stage">
          ${item.src ? `<img src="${esc(item.src)}" alt="Work by ${esc(item.display_name)}" loading="lazy" decoding="async" draggable="false">` : ''}
          <span class="kp-initials" ${item.src ? 'hidden' : ''} aria-hidden="true">${initials}</span>
          <span class="ws-price">${esc(item.price)}</span>
        </div>
        <div class="ws-body">
          <div class="ws-kicker-row">
            <span class="ws-kicker">${esc(item.kicker)}</span>
            ${item.sample ? '<span class="ws-sample">Sample</span>' : (item.founding ? '<span class="ws-sample" style="background:#EEF2FF;color:#3B54EE">Founding</span>' : '')}
          </div>
          <h3 class="ws-name"><a class="ws-name-link" href="/c/${esc(item.slug)}">${esc(item.display_name)}</a></h3>
          <p class="ws-blurb">${esc(item.headline)}</p>
          <div class="ws-foot">
            <div class="ws-meta"><div class="ws-rate">${esc(item.price)}</div></div>
            <div class="ws-actions">
              <button type="button" class="ws-book nx-btn-brief" data-act="inquire" aria-label="Send a request to ${esc(item.display_name)}">
                <span>Send request</span>${ICON.arrow}
              </button>
              <button type="button" class="ws-save nx-btn-save ${saved ? 'is-saved' : ''}" data-act="save" aria-pressed="${saved}" aria-label="Save ${esc(item.display_name)}">${ICON.save}</button>
            </div>
          </div>
        </div>
      </article>`;
  }

  function wireImages(root) {
    root.querySelectorAll('.ws-stage img').forEach((img) => {
      img.addEventListener('error', () => {
        img.remove();
        const i = img.parentNode && img.parentNode.querySelector('.kp-initials');
        if (i) i.hidden = false;
      }, { once: true });
    });
  }

  function render(appended) {
    gridEl.setAttribute('aria-busy', 'false');
    const list = state.items;
    resetFiltersBtn.style.display = anyFilter() ? 'inline-block' : 'none';
    if (state.mode === 'live') {
      filterSummary.innerHTML = `Showing <b>${list.length}</b> of <b>${state.total}</b> ${state.total === 1 ? 'creator' : 'creators'}`;
      const total = $('statTotalCreators');
      if (total && !anyFilter()) { total.textContent = String(state.total); $('statTotalLabel').textContent = state.total === 1 ? 'creator live' : 'creators live'; }
    }
    if (!list.length) {
      gridEl.innerHTML = `<div class="kp-state" data-state="empty"><h2>No one matches that yet</h2>
        <p>Try another category, a wider price, or a different search.</p>
        <button type="button" id="emptyResetBtn">Reset filters</button></div>`;
      $('emptyResetBtn').addEventListener('click', resetAllFilters);
      loadMoreWrap.hidden = true;
      paintChips();
      return;
    }
    if (appended) {
      const tmp = document.createElement('div');
      tmp.innerHTML = appended.map(cardHtml).join('');
      wireImages(tmp);
      while (tmp.firstElementChild) gridEl.appendChild(tmp.firstElementChild);
    } else {
      gridEl.innerHTML = list.map(cardHtml).join('');
      wireImages(gridEl);
    }
    loadMoreWrap.hidden = !(state.mode === 'live' && list.length < state.total);
    paintChips();
  }

  function paintTabs() {
    const tabs = [['', 'All']].concat(P.CATEGORIES);
    craftTabs.innerHTML = tabs.map(([slug, label]) => {
      const on = state.category === slug;
      return `<button type="button" class="nx-disc-tab ${on ? 'is-active' : ''}" data-craft="${esc(slug || 'all')}" role="tab" aria-selected="${on}"><span>${esc(label)}</span></button>`;
    }).join('');
  }

  function paintChips() {
    if (!gearChips) return;
    const count = {};
    state.items.forEach((c) => (c.tags || []).forEach((t) => { count[t] = (count[t] || 0) + 1; }));
    let tags = Object.keys(count).sort((a, b) => count[b] - count[a] || a.localeCompare(b)).slice(0, 10);
    if (state.tag && tags.indexOf(state.tag) === -1) tags.unshift(state.tag);
    gearChips.hidden = !tags.length;
    gearChips.innerHTML = tags.map((t) => `<button type="button" class="nx-gear-chip ${t === state.tag ? 'is-active' : ''}" data-gear="${esc(t)}" aria-pressed="${t === state.tag}">${esc(t)}</button>`).join('');
  }

  /* ── saved ── */
  function paintSaved() {
    P.saves.paintBadge();
    if (!shortlistList) return;
    const cards = P.saves.localCards();
    const items = P.saves.local().map((s) => cards[s]).filter((c) => c && (state.mode === 'sample' ? c.sample : !c.sample));
    if (shortlistDrawerCount) shortlistDrawerCount.textContent = items.length;
    if (!items.length) {
      shortlistList.innerHTML = `<div style="text-align:center;padding:48px 16px;color:var(--color-muted);">
        <p style="font-size:14.5px;margin-bottom:8px;font-weight:600;color:var(--color-ink);">Nothing saved yet</p>
        <p style="font-size:13px;">Tap the bookmark on any card to keep it here.</p></div>`;
      return;
    }
    shortlistList.innerHTML = items.map((c) => `
      <div class="nx-shortlist-item">
        ${c.src ? `<img src="${esc(c.src)}" alt="" class="nx-shortlist-thumb" loading="lazy" decoding="async">` : '<span class="nx-shortlist-thumb" aria-hidden="true"></span>'}
        <div class="nx-shortlist-info">
          <a class="nx-shortlist-name" href="/c/${esc(c.slug)}">${esc(c.name)}</a>
          <div class="nx-shortlist-craft">${esc(c.line || '')}${c.sample ? ' · Sample' : ''}</div>
        </div>
        <button type="button" class="nx-shortlist-remove" data-remove-slug="${esc(c.slug)}" aria-label="Remove ${esc(c.name)}">&times;</button>
      </div>`).join('');
  }

  function toggleSave(item, btn) {
    if (btn) btn.disabled = true;
    P.saves.toggle(item).then((on) => {
      gridEl.querySelectorAll(`.dir-card[data-slug="${CSS.escape(item.slug)}"] .nx-btn-save`).forEach((b) => {
        b.classList.toggle('is-saved', on);
        b.setAttribute('aria-pressed', String(on));
      });
      showToast(on ? 'Saved ' + item.display_name : 'Removed ' + item.display_name);
      paintSaved();
    }).catch((err) => showToast(window.KinloApp.message(err))).then(() => { if (btn) btn.disabled = false; });
  }

  function openDrawer() {
    if (P.saves.signedIn) { location.href = '/seeker/saved'; return; }
    paintSaved();
    shortlistBackdrop.classList.add('is-open');
    shortlistBackdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
  function closeDrawer() {
    shortlistBackdrop.classList.remove('is-open');
    shortlistBackdrop.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  /* ── filters ── */
  function resetAllFilters() {
    Object.assign(state, { q: '', category: '', city: '', price: 'all', remote: 'all', tag: '' });
    searchInput.value = '';
    searchClearBtn.classList.remove('is-visible');
    cityFilter.value = '';
    rateFilter.value = 'all';
    remoteFilter.value = 'all';
    paintTabs();
    load(true);
  }

  function readUrl() {
    const q = new URLSearchParams(location.search);
    const valid = P.CATEGORIES.map((c) => c[0]);
    const cat = q.get('category') || q.get('craft') || '';
    state.category = valid.indexOf(cat) !== -1 ? cat : '';
    state.q = (q.get('q') || '').slice(0, 80);
    state.city = (q.get('city') || '').slice(0, 80);
    state.tag = (q.get('tag') || '').slice(0, 40);
    const price = q.get('price');
    state.price = [...rateFilter.options].some((o) => o.value === price) ? price : 'all';
    state.remote = q.get('remote') === 'true' ? 'true' : 'all';
    searchInput.value = state.q;
    searchClearBtn.classList.toggle('is-visible', !!state.q);
    cityFilter.value = state.city;
    rateFilter.value = state.price;
    remoteFilter.value = state.remote;
    return q;
  }

  function findItem(el) {
    const card = el.closest('.dir-card');
    return card ? state.items.find((c) => c.slug === card.dataset.slug) : null;
  }

  function initEvents() {
    let t1 = null;
    searchInput.addEventListener('input', () => {
      searchClearBtn.classList.toggle('is-visible', searchInput.value.length > 0);
      clearTimeout(t1);
      t1 = setTimeout(() => { state.q = searchInput.value; load(true); }, 300);
    });
    searchClearBtn.addEventListener('click', () => {
      searchInput.value = '';
      searchClearBtn.classList.remove('is-visible');
      state.q = '';
      load(true);
      searchInput.focus();
    });
    let t2 = null;
    cityFilter.addEventListener('input', () => {
      clearTimeout(t2);
      t2 = setTimeout(() => { state.city = cityFilter.value; load(true); }, 400);
    });
    craftTabs.addEventListener('click', (e) => {
      const tab = e.target.closest('.nx-disc-tab');
      if (!tab) return;
      state.category = tab.dataset.craft === 'all' ? '' : tab.dataset.craft;
      paintTabs();
      load(true);
    });
    rateFilter.addEventListener('change', () => { state.price = rateFilter.value; load(true); });
    remoteFilter.addEventListener('change', () => { state.remote = remoteFilter.value; load(true); });
    gearChips.addEventListener('click', (e) => {
      const chip = e.target.closest('.nx-gear-chip');
      if (!chip) return;
      state.tag = state.tag === chip.dataset.gear ? '' : chip.dataset.gear;
      load(true);
    });
    resetFiltersBtn.addEventListener('click', resetAllFilters);
    loadMoreBtn.addEventListener('click', () => load(false));

    gridEl.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (act) {
        e.preventDefault();
        const item = findItem(act);
        if (!item) return;
        if (act.dataset.act === 'save') toggleSave(item, act);
        if (act.dataset.act === 'inquire') P.openInquiry(item);
        return;
      }
      const stage = e.target.closest('.ws-stage');
      if (stage) {
        const item = findItem(stage);
        if (item) location.href = '/c/' + encodeURIComponent(item.slug);
      }
    });

    shortlistToggleBtn.addEventListener('click', openDrawer);
    $('closeDrawerBtn').addEventListener('click', closeDrawer);
    shortlistBackdrop.addEventListener('click', (e) => { if (e.target === shortlistBackdrop) closeDrawer(); });
    shortlistList.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-remove-slug]');
      if (!rm) return;
      const card = P.saves.localCards()[rm.dataset.removeSlug];
      const item = state.items.find((c) => c.slug === rm.dataset.removeSlug) ||
        { slug: rm.dataset.removeSlug, display_name: card ? card.name : 'creator', sample: card ? card.sample : false };
      toggleSave(item, null);
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && shortlistBackdrop.classList.contains('is-open')) closeDrawer(); });
  }

  function boot() {
    const q = readUrl();
    paintTabs();
    initEvents();
    P.navUser();
    P.saves.init().then(() => {
      paintSaved();
      // re-paint hearts once the signed-in saved list is known
      gridEl.querySelectorAll('.dir-card').forEach((card) => {
        const item = state.items.find((c) => c.slug === card.dataset.slug);
        const b = card.querySelector('.nx-btn-save');
        if (item && b) { const on = P.saves.isSaved(item); b.classList.toggle('is-saved', on); b.setAttribute('aria-pressed', String(on)); }
      });
    });
    load(true).then(() => {
      if (q.get('saved') === '1') openDrawer();
      P.resumeInquiry((d) => ({ id: d.id, slug: d.slug, display_name: d.display_name, line: d.line }));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
