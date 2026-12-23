/*
 * Shared helpers for the client (seeker) pages. Needs js/kinlo-app.js.
 * Every text value from the API is set with textContent, never as HTML.
 */
(function () {
  'use strict';

  var CATEGORY = {
    film: 'Film & video', aerial: 'Aerial & drone', photo: 'Photography', art: 'Art', d3: '3D', other: 'Other',
    'class': 'Classes', pottery: 'Pottery', crochet: 'Crochet', painting: 'Painting', cooking: 'Cooking', music: 'Music'
  };
  var STATUS = { 'new': 'Waiting for reply', replied: 'Replied', closed: 'Closed' };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    var s = parts.slice(0, 2).map(function (p) { return p.charAt(0); }).join('');
    return (s || 'K').toUpperCase();
  }

  // Avatar with a fallback to initials when there is no image or it fails to load (404 once a creator is hidden).
  function avatar(name, src, cls) {
    var box = el('span', 'sk-avatar' + (cls ? ' ' + cls : ''));
    box.setAttribute('aria-hidden', 'true');
    var fallback = function () { box.textContent = initials(name); };
    if (src) {
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', function () { img.remove(); fallback(); }, { once: true });
      img.src = src;
      box.appendChild(img);
    } else {
      fallback();
    }
    return box;
  }

  function pill(status) {
    var p = el('span', 'app-pill is-' + (STATUS[status] ? status : 'neutral'), STATUS[status] || status || '');
    return p;
  }

  function date(iso, opts) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleDateString(undefined, opts || { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // A date-only value (YYYY-MM-DD) shown without timezone shifts.
  function day(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || '');
    if (!m) return '';
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }

  function when(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return date(iso, d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : undefined);
  }

  function dateTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function briefLine(b) {
    b = b || {};
    var parts = [];
    if (b.event_date) parts.push(day(b.event_date) + (b.date_flexible ? ' (flexible)' : ''));
    else if (b.date_flexible) parts.push('Date flexible');
    if (b.budget) parts.push('Budget ' + b.budget);
    if (b.people_count) parts.push(b.people_count + (b.people_count === 1 ? ' person' : ' people'));
    return parts.join(' \u00b7 ');
  }

  function money(cents) {
    var v = cents / 100;
    return '$' + v.toLocaleString(undefined, { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }

  function price(card) {
    if (card.price_on_request) return 'Price on request';
    if (typeof card.starting_price_cents === 'number') return 'From ' + money(card.starting_price_cents);
    return '';
  }

  function category(slug) { return CATEGORY[slug] || ''; }

  function place(card) {
    var p = [card.city, card.region].filter(Boolean).join(', ');
    if (card.works_remote) p = p ? p + ' \u00b7 Works remotely' : 'Works remotely';
    return p;
  }

  // An inquiry row (inbox / dashboard). item = GET /api/inquiries items[].
  function inquiryRow(item) {
    var other = item.other || {};
    var waiting = item.last_message && item.last_message.from === 'them' && item.status !== 'closed';
    var li = el('li');
    var a = el('a', 'sk-row' + (waiting ? ' is-waiting' : ''));
    a.href = '/seeker/messages/' + encodeURIComponent(item.id);
    a.setAttribute('data-inquiry', item.id);
    a.appendChild(avatar(other.name, other.avatar_src));
    var main = el('div', 'sk-row-main');
    var top = el('div', 'sk-row-top');
    top.appendChild(el('span', 'sk-row-name', other.name || 'Creator'));
    top.appendChild(pill(item.status));
    if (waiting) top.appendChild(el('span', 'sk-new', 'New reply'));
    main.appendChild(top);
    if (item.last_message && item.last_message.preview) {
      var pv = el('span', 'sk-row-preview');
      pv.textContent = (item.last_message.from === 'me' ? 'You: ' : '') + item.last_message.preview;
      main.appendChild(pv);
    }
    var bl = briefLine(item.brief);
    if (bl) main.appendChild(el('span', 'sk-row-brief', bl));
    a.appendChild(main);
    var w = el('time', 'sk-row-when', when(item.last_message_at || item.created_at));
    w.setAttribute('datetime', item.last_message_at || item.created_at || '');
    a.appendChild(w);
    li.appendChild(a);
    return li;
  }

  // A saved-creator card. onUnsave(item, button) is called when "Remove" is pressed.
  function creatorCard(item, onUnsave) {
    var card = el('article', 'sk-card' + (item.available ? '' : ' is-unavailable'));
    card.setAttribute('data-creator', item.id);
    var cover = el('div', 'sk-card-cover');
    if (item.available && item.cover_src) {
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', function () { img.remove(); }, { once: true });
      img.src = item.cover_src;
      cover.appendChild(img);
    }
    card.appendChild(cover);
    var body = el('div', 'sk-card-body');
    var head = el('div', 'sk-card-head');
    head.appendChild(avatar(item.display_name, item.available ? item.avatar_src : null));
    var name;
    if (item.available && item.slug) {
      name = el('a', 'sk-card-name', item.display_name || 'Creator');
      name.href = '/c/' + encodeURIComponent(item.slug);
    } else {
      name = el('span', 'sk-card-name', item.display_name || 'Creator');
    }
    head.appendChild(name);
    body.appendChild(head);
    if (item.available) {
      var meta = [category(item.category_slug), place(item)].filter(Boolean).join(' \u00b7 ');
      if (meta) body.appendChild(el('p', 'sk-card-meta', meta));
      if (item.headline) body.appendChild(el('p', 'sk-card-headline', item.headline));
    } else {
      body.appendChild(el('p', 'sk-card-meta', 'No longer listed'));
    }
    var foot = el('div', 'sk-card-foot');
    foot.appendChild(el('span', 'sk-card-price', item.available ? price(item) : ''));
    if (onUnsave) {
      var btn = el('button', 'app-btn app-btn-ghost app-btn-sm', 'Remove');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Remove ' + (item.display_name || 'creator') + ' from saved');
      btn.setAttribute('data-unsave', item.id);
      btn.addEventListener('click', function () { onUnsave(item, btn, card); });
      foot.appendChild(btn);
    }
    body.appendChild(foot);
    card.appendChild(body);
    return card;
  }

  function loading(host, label) {
    host.innerHTML = '';
    var p = el('div', 'app-muted sk-loading');
    p.setAttribute('role', 'status');
    p.appendChild(el('span', 'app-spinner'));
    p.appendChild(document.createTextNode(' ' + (label || 'Loading\u2026')));
    p.style.display = 'flex';
    p.style.alignItems = 'center';
    p.style.gap = '10px';
    host.appendChild(p);
  }

  function error(host, err, retry) {
    host.innerHTML = '';
    var box = el('div', 'app-banner is-danger sk-error');
    box.setAttribute('role', 'alert');
    box.appendChild(el('p', null, window.KinloApp.message(err)));
    if (retry) {
      var b = el('button', 'app-btn app-btn-secondary app-btn-sm', 'Try again');
      b.type = 'button';
      b.addEventListener('click', retry);
      box.appendChild(b);
    }
    host.appendChild(box);
  }

  function empty(host, title, text, link) {
    host.innerHTML = '';
    var box = el('div', 'app-empty');
    box.appendChild(el('p', 'app-empty-title', title));
    if (text) box.appendChild(el('p', null, text));
    if (link) {
      var a = el('a', 'app-btn app-btn-primary', link.label);
      a.href = link.href;
      box.appendChild(a);
    }
    host.appendChild(box);
  }

  function pager(host, data, go) {
    host.innerHTML = '';
    var pages = Math.max(1, Math.ceil((data.total || 0) / (data.page_size || 20)));
    if (pages <= 1) { host.hidden = true; return; }
    host.hidden = false;
    var prev = el('button', 'app-btn app-btn-secondary app-btn-sm', 'Previous');
    prev.type = 'button';
    prev.disabled = data.page <= 1;
    prev.addEventListener('click', function () { go(data.page - 1); });
    var next = el('button', 'app-btn app-btn-secondary app-btn-sm', 'Next');
    next.type = 'button';
    next.disabled = data.page >= pages;
    next.addEventListener('click', function () { go(data.page + 1); });
    host.appendChild(prev);
    host.appendChild(el('span', null, 'Page ' + data.page + ' of ' + pages));
    host.appendChild(next);
  }

  // Top bar user menu + sidebar "current page" mark.
  function shell(active) {
    window.KinloApp.navUser('#navUser');
    var links = document.querySelectorAll('[data-nav]');
    for (var i = 0; i < links.length; i++) {
      if (links[i].getAttribute('data-nav') === active) links[i].setAttribute('aria-current', 'page');
    }
  }

  window.KinloSeeker = {
    el: el, avatar: avatar, pill: pill, date: date, day: day, when: when, dateTime: dateTime,
    briefLine: briefLine, price: price, category: category, place: place,
    inquiryRow: inquiryRow, creatorCard: creatorCard,
    loading: loading, error: error, empty: empty, pager: pager, shell: shell
  };
})();
