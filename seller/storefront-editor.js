/* Storefront editor (seller/storefront-editor.html). Rules mirror nexus-backend/src/lib/schemas.ts. */
(function () {
  'use strict';
  var S = window.KinloSeller;
  var A = window.KinloApp;
  var el = function (id) { return document.getElementById(id); };

  var IMAGE_TYPES = { 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1 };
  var MAX_IMAGE_BYTES = 8 * 1024 * 1024;
  var MAX_CENTS = 100000000;
  var TAG_RE = /^[A-Za-z0-9][A-Za-z0-9 .+&'\/#-]{1,39}$/;
  var BIG = ['display_name', 'headline', 'about', 'category_slug', 'portfolio_url', 'website_url', 'tags', 'vimeo_url', 'youtube_url'];

  // ------------------------------------------------------------------ validation (schemas.ts)

  function checkLink(v, o) {
    o = o || {};
    var max = o.max || 500;
    if (v.length > max) return 'Keep the link under ' + max + ' characters.';
    var u;
    try { u = new URL(v); } catch (e) { return 'Enter a full link starting with https://'; }
    var proto = u.protocol.replace(/:$/, '');
    if (o.https ? proto !== 'https' : !/^https?$/.test(proto)) return o.https ? 'The link must start with https://' : 'The link must start with https:// or http://';
    if (o.host && !o.host.test(u.hostname)) return 'Use a ' + o.site + ' link.';
    if (u.port || u.username || u.password) return 'Remove the port or login details from the link.';
    if (o.needPath && u.pathname.length <= 1) return 'Link to your own page, not the ' + (o.site || 'site') + ' home page.';
    var href = u.href.replace(/'/g, '%27').replace(/`/g, '%60');
    if (href.length > max || !/^[^"'`<>\\\s]+$/.test(href)) return 'This link has characters we can\u2019t accept.';
    return '';
  }
  var LINKS = {
    portfolio_url: {},
    website_url: {},
    instagram_url: { https: true, host: /^(www\.)?instagram\.com$/, site: 'instagram.com', max: 300, needPath: true },
    vimeo_url: { https: true, host: /^(www\.|player\.)?vimeo\.com$/, site: 'vimeo.com', max: 300, needPath: true },
    youtube_url: { https: true, host: /^((www|m)\.)?(youtube\.com|youtu\.be)$/, site: 'YouTube', max: 300, needPath: true }
  };

  function normTag(t) { return String(t).trim().replace(/\s+/g, ' '); }
  function checkTag(t) {
    if (!TAG_RE.test(t)) return 'Tags are 2\u201340 characters: letters, numbers, spaces and . + & \' / # -, starting with a letter or number.';
    return '';
  }

  // "1,500.50" -> 150050. '' -> null. Bad -> NaN.
  function toCents(v) {
    v = String(v).replace(/[$,\s]/g, '');
    if (!v) return null;
    if (!/^\d+(\.\d{1,2})?$/.test(v)) return NaN;
    return Math.round(parseFloat(v) * 100);
  }
  function fromCents(c) {
    if (c == null) return '';
    return c % 100 ? (c / 100).toFixed(2) : String(c / 100);
  }
  function toInt(v) {
    v = String(v).trim();
    if (!v) return null;
    return /^\d+$/.test(v) ? parseInt(v, 10) : NaN;
  }

  // ------------------------------------------------------------------ state

  var data = null;     // last GET /api/creator
  var base = null;     // saved profile values (what the server has)
  var tags = [];       // tags in the form
  var serviceDirty = false;

  var FIELDS = ['display_name', 'headline', 'about', 'category_slug', 'city', 'region', 'country', 'works_remote',
    'starting_price_cents', 'price_on_request', 'portfolio_url', 'website_url', 'instagram_url', 'vimeo_url',
    'youtube_url', 'tags', 'contact_email', 'contact_phone'];
  var REQUIRED = { display_name: 1, category_slug: 1, city: 1, portfolio_url: 1 };
  var CHECK = { works_remote: 1, price_on_request: 1 };

  function input(k) { return el('f_' + k); }

  function readValue(k) {
    if (k === 'tags') return tags.slice();
    if (CHECK[k]) return input(k).checked;
    if (k === 'starting_price_cents') return toCents(input(k).value);
    var v = input(k).value.trim();
    if (k === 'contact_email') v = v.toLowerCase();
    if (!REQUIRED[k] && v === '') return null;
    return v;
  }

  function same(a, b) { return JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b); }

  function changes() {
    var out = {};
    FIELDS.forEach(function (k) {
      var v = readValue(k);
      if (!same(v, base[k])) out[k] = v;
    });
    return out;
  }

  function fieldError(k, msg) {
    var f = document.querySelector('[data-field="' + k + '"]');
    if (!f) return;
    var e = f.querySelector('[data-error]');
    if (e) e.textContent = msg || '';
    f.classList.toggle('has-error', !!msg);
    var i = input(k === 'tags' ? 'tag_input' : k);
    if (i) { if (msg) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid'); }
  }

  function validate(k, v) {
    if (k === 'display_name') return v.length < 2 ? 'Enter at least 2 characters.' : v.length > 80 ? 'Keep it under 80 characters.' : '';
    if (k === 'city') return v.length < 2 ? 'Enter your city.' : v.length > 80 ? 'Keep it under 80 characters.' : '';
    if (k === 'headline') return v && v.length > 140 ? 'Keep it under 140 characters.' : '';
    if (k === 'about') return v && v.length > 4000 ? 'Keep it under 4000 characters.' : '';
    if (k === 'region' || k === 'country') return v && v.length > 80 ? 'Keep it under 80 characters.' : '';
    if (k === 'category_slug') return v ? '' : 'Pick a category.';
    if (k === 'starting_price_cents') {
      if (v === null) return '';
      if (isNaN(v)) return 'Enter a price in dollars, like 500 or 499.99.';
      return v > MAX_CENTS ? 'That price is too high.' : '';
    }
    if (LINKS[k]) {
      if (v === null) return '';
      if (!v) return 'Add a link to your work.';
      return checkLink(v, LINKS[k]);
    }
    if (k === 'tags') {
      if (v.length > 15) return 'Up to 15 tags.';
      for (var i = 0; i < v.length; i++) { var t = checkTag(v[i]); if (t) return t; }
      return '';
    }
    if (k === 'contact_email') {
      if (v === null) return '';
      return v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? 'Enter a valid email address.' : '';
    }
    if (k === 'contact_phone') return v && v.length > 40 ? 'Keep it under 40 characters.' : '';
    return '';
  }

  // ------------------------------------------------------------------ profile form

  function fillProfile(c) {
    base = {};
    FIELDS.forEach(function (k) { base[k] = k === 'tags' ? (c.tags || []).slice() : (c[k] === undefined ? null : c[k]); });
    FIELDS.forEach(function (k) {
      fieldError(k, '');
      if (k === 'tags') return;
      if (CHECK[k]) input(k).checked = !!c[k];
      else if (k === 'starting_price_cents') input(k).value = fromCents(c[k]);
      else input(k).value = c[k] == null ? '' : c[k];
    });
    tags = base.tags.slice();
    renderTags();
    updateCounter();
    updateDirty();
  }

  function renderTags() {
    var host = el('tagChips');
    host.innerHTML = '';
    tags.forEach(function (t, i) {
      var chip = document.createElement('span');
      chip.className = 'seller-chip';
      var s = document.createElement('span');
      s.textContent = t;
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-label', 'Remove tag ' + t);
      b.textContent = '\u00d7';
      b.addEventListener('click', function () { tags.splice(i, 1); renderTags(); updateDirty(); });
      chip.appendChild(s);
      chip.appendChild(b);
      host.appendChild(chip);
    });
    el('tagHint').textContent = tags.length + ' of 15 tags. 2\u201340 characters each: letters, numbers, spaces and . + & \' / # -';
    el('addTag').disabled = tags.length >= 15;
    el('f_tag_input').disabled = tags.length >= 15;
  }

  function addTag() {
    var raw = normTag(el('f_tag_input').value);
    if (!raw) return;
    var err = tags.length >= 15 ? 'Up to 15 tags.' : checkTag(raw);
    if (!err && tags.some(function (t) { return t.toLowerCase() === raw.toLowerCase(); })) err = 'You already have that tag.';
    fieldError('tags', err);
    if (err) return;
    tags.push(raw);
    el('f_tag_input').value = '';
    renderTags();
    updateDirty();
  }

  function updateCounter() {
    var c = document.querySelector('[data-counter="about"]');
    c.textContent = input('about').value.length + ' / 4000';
  }

  function updateDirty() {
    if (!base) return;
    var n = Object.keys(changes()).length;
    el('saveBar').hidden = n === 0;
  }

  function saveProfile(e) {
    e.preventDefault();
    el('profileError').textContent = '';
    var diff = changes();
    var keys = Object.keys(diff);
    if (!keys.length) return;
    var first = null;
    keys.forEach(function (k) {
      var msg = validate(k, diff[k]);
      fieldError(k, msg);
      if (msg && !first) first = k;
    });
    if (first) {
      var f = input(first === 'tags' ? 'tag_input' : first);
      if (f) f.focus();
      el('profileError').textContent = 'Please fix the highlighted fields.';
      return;
    }
    var btn = el('saveProfile');
    S.busy(btn, true);
    A.api('PATCH', '/api/creator', diff).then(function () {
      S.busy(btn, false);
      keys.forEach(function (k) { base[k] = Array.isArray(diff[k]) ? diff[k].slice() : diff[k]; data.creator[k] = diff[k]; });
      var big = data.creator.approved_at && keys.some(function (k) { return BIG.indexOf(k) !== -1; });
      if (big) { data.creator.needs_review = true; el('needsReview').hidden = false; }
      updateDirty();
      A.toast(big ? 'Saved. A person will review these changes.' : 'Saved', { type: 'success' });
    }, function (err) {
      S.busy(btn, false);
      if (err.code === 'invalid_input' && err.fields && err.fields.length) {
        err.fields.forEach(function (f) { fieldError(f.split('.')[0], 'Please check this field.'); });
        el('profileError').textContent = 'Some fields weren\u2019t accepted. Please check the highlighted ones.';
      } else if (err.code === 'invalid_input') {
        el('profileError').textContent = 'Some details weren\u2019t accepted. Check your links and tags and try again.';
      } else if (err.code === 'invalid_state') {
        el('profileError').textContent = 'Your profile can\u2019t be edited right now. Reload the page to see why.';
      } else {
        el('profileError').textContent = A.message(err);
      }
    });
  }

  // ------------------------------------------------------------------ uploads

  function checkFile(file) {
    if (!file || !IMAGE_TYPES[file.type]) return 'Use a JPEG, PNG or WebP image.';
    if (file.size < 1) return 'That file is empty.';
    if (file.size > MAX_IMAGE_BYTES) return 'Images must be 8 MB or smaller.';
    return '';
  }

  var NOT_IMAGE = 'This file isn\u2019t a JPEG, PNG or WebP image (HEIC photos and PDFs can\u2019t be used). Save it as a JPEG and try again.';

  // shrink (over 2000px) -> upload-url -> PUT the file to the signed link -> storage_path
  function upload(original) {
    var bad = IMAGE_TYPES[original && original.type] ? '' : checkFile(original);
    if (!bad && original.size > A.MAX_ORIGINAL_BYTES) bad = 'This photo is over 30 MB. Please pick a smaller one.'; // before decoding it
    if (bad) return Promise.reject(Object.assign(new Error(bad), { code: 'bad_file' }));
    return A.shrinkImage(original).then(function (file) {
      bad = checkFile(file);
      if (bad) throw Object.assign(new Error(bad), { code: 'bad_file' });
      return A.isImageBytes(file).then(function (real) {
        if (!real) throw Object.assign(new Error(NOT_IMAGE), { code: 'bad_file' });
        return file;
      });
    }).then(function (file) {
      return A.api('POST', '/api/creator/media/upload-url', { content_type: file.type, size: file.size }).then(function (up) {
        var headers = up.headers || { 'content-type': file.type };
        return fetch(up.signed_url, { method: up.method || 'PUT', headers: headers, body: file }).then(function (res) {
          if (!res.ok) throw Object.assign(new Error('The upload didn\u2019t finish. Please try again.'), { code: 'upload_failed' });
          return up.storage_path;
        }, function () {
          throw Object.assign(new Error('The upload didn\u2019t finish. Check your connection and try again.'), { code: 'network' });
        });
      });
    });
  }

  function uploadMessage(err) {
    if (err.code === 'bad_file' || err.code === 'upload_failed') return err.message;
    if (err.code === 'limit_reached') return 'You\u2019ve reached the limit for photos. Delete some to add more.';
    if (err.code === 'invalid_input') return 'That image wasn\u2019t accepted. Use a JPEG, PNG or WebP up to 8 MB.';
    if (err.code === 'invalid_state') return 'Uploads aren\u2019t available for your account right now.';
    if (err.code === 'image_not_approved') return 'Only your approved photos can be your profile photo or cover. Pick an approved photo from your gallery.';
    return err.message || A.message(err);
  }

  // path: the storage_path of one of this creator's APPROVED gallery images, or null to remove.
  // errEl: where a failure is shown (the slot's error line, or the gallery's when picked from there).
  function setImage(slot, path, errEl) {
    var key = slot + '_path';
    errEl = errEl || el(slot + 'Error');
    errEl.textContent = '';
    var body = {};
    body[key] = path;
    return A.api('PATCH', '/api/creator', body).then(function () {
      if (data.creator.approved_at) { data.creator.needs_review = true; el('needsReview').hidden = false; }
      A.toast(path ? (slot === 'avatar' ? 'Profile photo updated' : 'Cover updated') : (slot === 'avatar' ? 'Photo removed' : 'Cover removed'), { type: 'success' });
      return refresh();
    }, function (err) {
      errEl.textContent = uploadMessage(err);
      if (err.code === 'image_not_approved') return refresh(); // the photo changed state meanwhile: show the real list
    });
  }

  function usedAs(m) {
    var c = data.creator || {};
    var out = [];
    if (m.storage_path && m.storage_path === c.avatar_path) out.push('avatar');
    if (m.storage_path && m.storage_path === c.cover_path) out.push('cover');
    return out;
  }

  function renderImages() {
    ['avatar', 'cover'].forEach(function (slot) {
      var prev = el(slot + 'Preview');
      var url = data.creator[slot + '_url'];
      prev.innerHTML = '';
      if (url) {
        var img = document.createElement('img');
        img.alt = slot === 'avatar' ? 'Your profile photo' : 'Your cover image';
        img.src = url;
        img.onerror = function () { prev.textContent = 'Preview expired. Reload to see it.'; };
        prev.appendChild(img);
      } else {
        prev.textContent = data.creator[slot + '_path'] ? 'Preview not available' : (slot === 'avatar' ? 'No photo' : 'No cover');
      }
      el(slot + 'Remove').hidden = !data.creator[slot + '_path'];
    });
  }

  // ------------------------------------------------------------------ gallery

  var MEDIA_PILL = { pending: ['Waiting for review', 'pending'], approved: ['Approved', 'approved'], removed: ['Removed', 'danger'] };

  function renderMedia() {
    var host = el('media');
    host.innerHTML = '';
    var items = data.media || [];
    if (!items.length) {
      var p = document.createElement('p');
      p.className = 'app-muted';
      p.textContent = 'No photos or videos yet.';
      host.appendChild(p);
      return;
    }
    items.forEach(function (m) {
      var card = document.createElement('div');
      card.className = 'seller-media-item';
      card.setAttribute('data-media-id', m.id);
      var thumb = document.createElement('div');
      thumb.className = 'thumb';
      if (m.kind === 'image' && m.signed_url) {
        var img = document.createElement('img');
        img.alt = 'Gallery photo';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = m.signed_url;
        img.onerror = function () { thumb.textContent = 'Preview expired'; };
        thumb.appendChild(img);
      } else if (m.kind === 'video_link') {
        var l = document.createElement('span');
        l.className = 'link';
        l.textContent = (m.provider ? m.provider.charAt(0).toUpperCase() + m.provider.slice(1) + ': ' : 'Video: ') + (m.url || '');
        thumb.appendChild(l);
      } else {
        thumb.textContent = m.status === 'removed' ? 'Removed by Kinlo' : 'No preview';
      }
      var foot = document.createElement('div');
      foot.className = 'foot';
      var st = MEDIA_PILL[m.status] || [m.status, 'neutral'];
      var pill = document.createElement('span');
      pill.className = 'app-pill is-' + st[1];
      pill.textContent = st[0];
      pill.setAttribute('data-status', m.status);
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'app-btn app-btn-ghost app-btn-sm';
      del.textContent = 'Delete';
      del.setAttribute('aria-label', 'Delete this ' + (m.kind === 'image' ? 'photo' : 'video'));
      del.addEventListener('click', function () { deleteMedia(m, del); });
      foot.appendChild(pill);
      foot.appendChild(del);
      card.appendChild(thumb);
      card.appendChild(foot);
      // Approved photos can become the profile photo or cover (the server only accepts approved ones).
      if (m.kind === 'image' && m.status === 'approved' && m.storage_path) {
        var used = usedAs(m);
        var use = document.createElement('div');
        use.className = 'use';
        [['avatar', 'Use as profile photo', 'Profile photo'], ['cover', 'Use as cover', 'Cover']].forEach(function (u) {
          if (used.indexOf(u[0]) !== -1) {
            var tag = document.createElement('span');
            tag.className = 'app-pill is-info';
            tag.textContent = u[2];
            tag.setAttribute('data-used-as', u[0]);
            use.appendChild(tag);
            return;
          }
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'app-btn app-btn-secondary app-btn-sm';
          b.textContent = u[1];
          b.setAttribute('data-use', u[0]);
          b.addEventListener('click', function () {
            S.busy(b, true);
            setImage(u[0], m.storage_path, el('galleryError')).then(function () { S.busy(b, false); });
          });
          use.appendChild(b);
        });
        card.appendChild(use);
      }
      host.appendChild(card);
    });
  }

  function deleteMedia(m, btn) {
    var used = usedAs(m);
    var body = 'It is removed from your profile for good.';
    if (used.length) {
      body = 'This photo is your ' + (used.length === 2 ? 'profile photo and cover' : used[0] === 'avatar' ? 'profile photo' : 'cover') +
        '. Deleting it also removes it from your profile, so your profile will have no ' +
        (used.length === 2 ? 'photo or cover' : used[0] === 'avatar' ? 'photo' : 'cover') + ' until you pick another approved photo.';
    }
    A.confirm({ title: 'Delete this ' + (m.kind === 'image' ? 'photo' : 'video') + '?', body: body, confirmText: 'Delete', danger: true }).then(function (yes) {
      if (!yes) return;
      S.busy(btn, true);
      el('galleryError').textContent = '';
      A.api('DELETE', '/api/creator/media/' + encodeURIComponent(m.id)).then(function () {
        data.media = data.media.filter(function (x) { return x.id !== m.id; });
        renderMedia();
        A.toast('Deleted', { type: 'success' });
        // the server also clears avatar_path / cover_path when they pointed at this photo
        if (used.length) return refresh();
      }, function (err) {
        S.busy(btn, false);
        el('galleryError').textContent = A.message(err);
      });
    });
  }

  function onGalleryFiles() {
    var fileEl = el('galleryFile');
    var files = Array.prototype.slice.call(fileEl.files || []);
    fileEl.value = '';
    if (!files.length) return;
    el('galleryError').textContent = '';
    var done = 0;
    var failed = [];
    var chain = Promise.resolve();
    files.forEach(function (file, i) {
      chain = chain.then(function () {
        el('uploadStatus').textContent = 'Uploading ' + (i + 1) + ' of ' + files.length + '\u2026';
        return upload(file).then(function (path) {
          return A.api('POST', '/api/creator/media', { kind: 'image', storage_path: path });
        }).then(function () { done++; }, function (err) { failed.push(file.name + ': ' + uploadMessage(err)); });
      });
    });
    chain.then(function () {
      el('uploadStatus').textContent = done ? done + (done === 1 ? ' photo added. It shows after review.' : ' photos added. They show after review.') : '';
      if (failed.length) el('galleryError').textContent = failed.join(' ');
      if (done) return refresh();
    });
  }

  function addVideo(e) {
    e.preventDefault();
    var v = el('videoUrl').value.trim();
    var err = v ? checkLink(v, { https: true, needPath: true, site: 'video' }) : 'Paste a link to a video.';
    el('videoError').textContent = err;
    if (err) return;
    var btn = el('addVideo');
    S.busy(btn, true);
    A.api('POST', '/api/creator/media', { kind: 'video_link', url: v }).then(function () {
      S.busy(btn, false);
      el('videoUrl').value = '';
      A.toast('Video added. It shows after review.', { type: 'success' });
      return refresh();
    }, function (e2) {
      S.busy(btn, false);
      el('videoError').textContent = e2.code === 'invalid_input'
        ? 'We can only add YouTube, Vimeo or TikTok video links.'
        : e2.code === 'limit_reached' ? 'You\u2019ve reached the limit for videos. Delete some to add more.' : A.message(e2);
    });
  }

  // ------------------------------------------------------------------ services

  var LEVEL = { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced', all: 'All levels' };
  var FORMAT = { in_person: 'In person', online: 'Online', both: 'In person or online' };

  function serviceMeta(s) {
    var p = [];
    p.push(s.kind === 'class' ? 'Class' : 'Service');
    if (s.price_on_request) p.push('Price on request');
    else if (s.price_cents != null) p.push(S.money(s.price_cents));
    if (s.duration_minutes) p.push(s.duration_minutes + ' min');
    if (s.group_size) p.push('Up to ' + s.group_size + ' people');
    if (s.skill_level) p.push(LEVEL[s.skill_level] || s.skill_level);
    if (s.format) p.push(FORMAT[s.format] || s.format);
    return p.join(' \u00b7 ');
  }

  function renderServices() {
    var host = el('services');
    host.innerHTML = '';
    var list = data.services || [];
    if (!list.length) {
      var li0 = document.createElement('li');
      li0.className = 'app-muted';
      li0.textContent = 'No services yet. Add what you offer so people know what to ask for.';
      host.appendChild(li0);
    }
    list.forEach(function (s) {
      var li = document.createElement('li');
      li.setAttribute('data-service-id', s.id);
      var row = document.createElement('div');
      row.className = 'seller-service';
      var info = document.createElement('div');
      var t = document.createElement('strong');
      t.textContent = s.title;
      var meta = document.createElement('div');
      meta.className = 'seller-fine';
      meta.textContent = serviceMeta(s);
      info.appendChild(t);
      info.appendChild(meta);
      if (s.description) {
        var d = document.createElement('p');
        d.className = 'desc';
        d.textContent = s.description;
        info.appendChild(d);
      }
      var actions = document.createElement('div');
      actions.className = 'seller-row';
      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'app-btn app-btn-secondary app-btn-sm';
      edit.textContent = 'Edit';
      edit.setAttribute('data-edit', '');
      edit.addEventListener('click', function () { openServiceForm(s, li); });
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'app-btn app-btn-ghost app-btn-sm';
      del.textContent = 'Delete';
      del.setAttribute('data-delete', '');
      del.addEventListener('click', function () { deleteService(s, del); });
      actions.appendChild(edit);
      actions.appendChild(del);
      row.appendChild(info);
      row.appendChild(actions);
      li.appendChild(row);
      host.appendChild(li);
    });
    el('addService').disabled = list.length >= 100;
  }

  var openForm = null;
  function closeServiceForm() {
    if (openForm) openForm.remove();
    openForm = null;
    serviceDirty = false;
  }

  function openServiceForm(s, anchor) {
    closeServiceForm();
    var form = el('serviceTpl').content.firstElementChild.cloneNode(true);
    var f = function (n) { return form.querySelector('[name="' + n + '"]'); };
    if (s) {
      f('kind').value = s.kind || 'service';
      f('title').value = s.title || '';
      f('description').value = s.description || '';
      f('price').value = fromCents(s.price_cents);
      f('price_on_request').checked = !!s.price_on_request;
      f('duration_minutes').value = s.duration_minutes == null ? '' : s.duration_minutes;
      f('group_size').value = s.group_size == null ? '' : s.group_size;
      f('skill_level').value = s.skill_level || '';
      f('format').value = s.format || '';
      form.querySelector('[data-save]').textContent = 'Save changes';
    }
    form.setAttribute('data-mode', s ? 'edit' : 'add');
    form.addEventListener('input', function () { serviceDirty = true; });
    form.addEventListener('change', function () { serviceDirty = true; });
    form.querySelector('[data-cancel]').addEventListener('click', closeServiceForm);
    form.addEventListener('submit', function (e) { e.preventDefault(); saveService(form, s); });
    if (anchor) anchor.appendChild(form); else el('serviceFormHost').appendChild(form);
    openForm = form;
    f('title').focus();
  }

  function sErr(form, k, msg) {
    var box = form.querySelector('[data-sfield="' + k + '"]');
    if (!box) return;
    var e = box.querySelector('[data-error]');
    if (e) e.textContent = msg || '';
    box.classList.toggle('has-error', !!msg);
  }

  function saveService(form, s) {
    var f = function (n) { return form.querySelector('[name="' + n + '"]'); };
    var title = f('title').value.trim();
    var desc = f('description').value.trim();
    var price = toCents(f('price').value);
    var dur = toInt(f('duration_minutes').value);
    var group = toInt(f('group_size').value);
    var errs = {
      title: title.length < 2 ? 'Enter at least 2 characters.' : title.length > 100 ? 'Keep it under 100 characters.' : '',
      description: desc.length > 1000 ? 'Keep it under 1000 characters.' : '',
      price_cents: price !== null && (isNaN(price) || price > MAX_CENTS) ? 'Enter a price in dollars, like 1500 or 99.50.' : '',
      duration_minutes: dur !== null && (isNaN(dur) || dur < 5 || dur > 6000) ? 'Enter minutes between 5 and 6000.' : '',
      group_size: group !== null && (isNaN(group) || group < 1 || group > 500) ? 'Enter a number between 1 and 500.' : ''
    };
    var bad = false;
    Object.keys(errs).forEach(function (k) { sErr(form, k, errs[k]); if (errs[k]) bad = true; });
    var formErr = form.querySelector('[data-form-error]');
    formErr.textContent = '';
    if (bad) return;
    var maxSort = (data.services || []).reduce(function (m, x) { return Math.max(m, x.sort || 0); }, -1);
    var body = {
      kind: f('kind').value === 'class' ? 'class' : 'service',
      title: title,
      description: desc || null,
      price_cents: price,
      price_on_request: f('price_on_request').checked,
      duration_minutes: dur,
      group_size: group,
      skill_level: f('skill_level').value || null,
      format: f('format').value || null,
      sort: s ? (s.sort || 0) : Math.min(1000, maxSort + 1)
    };
    var btn = form.querySelector('[data-save]');
    S.busy(btn, true);
    var req = s
      ? A.api('PUT', '/api/creator/services/' + encodeURIComponent(s.id), body)
      : A.api('POST', '/api/creator/services', body);
    req.then(function (res) {
      S.busy(btn, false);
      if (s) {
        Object.keys(body).forEach(function (k) { s[k] = body[k]; });
      } else {
        data.services = (data.services || []).concat([Object.assign({ id: res && res.id, created_at: new Date().toISOString() }, body)]);
      }
      closeServiceForm();
      renderServices();
      A.toast(s ? 'Service updated' : 'Service added', { type: 'success' });
    }, function (err) {
      S.busy(btn, false);
      formErr.textContent = err.code === 'limit_reached' ? 'You\u2019ve reached the limit for services.'
        : err.code === 'invalid_input' ? 'Some details weren\u2019t accepted. Please check them.' : A.message(err);
    });
  }

  function deleteService(s, btn) {
    A.confirm({ title: 'Delete \u201c' + s.title + '\u201d?', body: 'It is removed from your profile.', confirmText: 'Delete', danger: true }).then(function (yes) {
      if (!yes) return;
      S.busy(btn, true);
      A.api('DELETE', '/api/creator/services/' + encodeURIComponent(s.id)).then(function () {
        data.services = data.services.filter(function (x) { return x.id !== s.id; });
        if (openForm && openForm.closest('[data-service-id="' + s.id + '"]')) closeServiceForm();
        renderServices();
        A.toast('Service deleted', { type: 'success' });
      }, function (err) {
        S.busy(btn, false);
        A.toast(err, { type: 'error' });
      });
    });
  }

  // ------------------------------------------------------------------ claims

  function renderClaims() {
    var host = el('claims');
    host.innerHTML = '';
    var list = data.claims || [];
    if (!list.length) {
      var li0 = document.createElement('li');
      li0.className = 'app-muted';
      li0.textContent = 'None added yet.';
      host.appendChild(li0);
    }
    list.forEach(function (c) {
      var li = document.createElement('li');
      li.className = 'seller-spread';
      var t = document.createElement('span');
      t.textContent = c.claim;
      var p = document.createElement('span');
      p.className = 'app-pill ' + (c.verified ? 'is-success' : 'is-neutral');
      p.textContent = c.verified ? 'Verified by Kinlo' : 'Self-reported';
      li.setAttribute('data-claim-id', c.id || '');
      var right = document.createElement('span');
      right.className = 'seller-row';
      right.appendChild(p);
      if (c.id) {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'app-btn app-btn-ghost app-btn-sm';
        del.textContent = 'Delete';
        del.setAttribute('data-delete-claim', '');
        del.setAttribute('aria-label', 'Delete \u201c' + c.claim + '\u201d');
        del.addEventListener('click', function () { deleteClaim(c, del); });
        right.appendChild(del);
      }
      li.appendChild(t);
      li.appendChild(right);
      host.appendChild(li);
    });
  }

  // DELETE /api/creator/claims/<id>: only the creator's own claims (others answer 404).
  function deleteClaim(c, btn) {
    A.confirm({ title: 'Delete \u201c' + c.claim + '\u201d?', body: 'It is removed from your profile' + (c.verified ? ', including the Verified by Kinlo mark' : '') + '.', confirmText: 'Delete', danger: true }).then(function (yes) {
      if (!yes) return;
      S.busy(btn, true);
      A.api('DELETE', '/api/creator/claims/' + encodeURIComponent(c.id)).then(function () {
        data.claims = (data.claims || []).filter(function (x) { return x.id !== c.id; });
        renderClaims();
        A.toast('Credential deleted', { type: 'success' });
      }, function (err) {
        S.busy(btn, false);
        if (err && err.code === 'not_found') {
          // already gone (deleted in another tab): drop it here too
          data.claims = (data.claims || []).filter(function (x) { return x.id !== c.id; });
          renderClaims();
          return;
        }
        A.toast(err, { type: 'error' });
      });
    });
  }

  function addClaim(e) {
    e.preventDefault();
    var v = el('claimText').value.trim();
    var err = v.length < 2 ? 'Enter at least 2 characters.' : v.length > 80 ? 'Keep it under 80 characters.' : '';
    el('claimError').textContent = err;
    if (err) return;
    var btn = el('addClaim');
    S.busy(btn, true);
    A.api('POST', '/api/creator/claims', { claim: v }).then(function (res) {
      S.busy(btn, false);
      el('claimText').value = '';
      // adding the same text again returns the existing claim's id: keep one row for it
      var newId = res && res.id;
      data.claims = (data.claims || []).filter(function (x) { return !newId || x.id !== newId; })
        .concat([{ id: newId, claim: v, verified: false, created_at: new Date().toISOString() }]);
      renderClaims();
      A.toast('Added', { type: 'success' });
    }, function (e2) {
      S.busy(btn, false);
      el('claimError').textContent = e2.code === 'limit_reached' ? 'You\u2019ve reached the limit for credentials.' : A.message(e2);
    });
  }

  // ------------------------------------------------------------------ load

  function renderTop() {
    var c = data.creator;
    el('reviewNotice').hidden = !c.approved_at;
    el('needsReview').hidden = !c.needs_review;
  }

  function refresh() {
    return A.api('GET', '/api/creator').then(function (d) {
      var keepProfile = base && Object.keys(changes()).length > 0;
      data = d;
      renderTop();
      if (!keepProfile) fillProfile(d.creator);
      renderImages();
      renderMedia();
      if (!openForm) renderServices();
      renderClaims();
    }, function (err) { A.toast(err, { type: 'error' }); });
  }

  function showLoadError(err) {
    var box = el('loadError');
    box.hidden = false;
    box.innerHTML = '';
    var w = document.createElement('div');
    w.className = 'app-empty';
    w.setAttribute('role', 'alert');
    var t = document.createElement('p');
    t.className = 'app-empty-title';
    t.textContent = 'We couldn\u2019t load your storefront';
    var p = document.createElement('p');
    p.textContent = A.message(err);
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'app-btn app-btn-secondary';
    b.textContent = 'Try again';
    b.addEventListener('click', function () { box.hidden = true; firstLoad(); });
    w.appendChild(t); w.appendChild(p); w.appendChild(b);
    box.appendChild(w);
  }

  function firstLoad() {
    A.api('GET', '/api/creator').then(function (d) {
      data = d;
      renderTop();
      fillProfile(d.creator);
      renderImages();
      renderMedia();
      renderServices();
      renderClaims();
      el('editor').hidden = false;
    }, showLoadError);
  }

  function isDirty() {
    if (!base) return false;
    return Object.keys(changes()).length > 0 || (openForm && serviceDirty) ||
      !!el('claimText').value.trim() || !!el('videoUrl').value.trim() || !!el('f_tag_input').value.trim();
  }
  window.__storefrontDirty = isDirty;

  S.boot({ statuses: ['applied', 'approved', 'trialing', 'active', 'past_due', 'hidden', 'canceled'] }).then(function (me) {
    if (!me) return;
    var st = S.state(me);
    el('statusPill').appendChild(S.pill(st));
    if (S.LIVE.indexOf(st) !== -1 && me.creator && me.creator.slug) {
      el('viewProfile').hidden = false;
      el('viewProfile').href = '/c/' + encodeURIComponent(me.creator.slug);
    }
    var form = el('profileForm');
    form.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'f_tag_input') return;
      if (e.target && e.target.id === 'f_about') updateCounter();
      updateDirty();
    });
    form.addEventListener('change', updateDirty);
    form.addEventListener('submit', saveProfile);
    FIELDS.forEach(function (k) {
      var i = input(k);
      if (i && !CHECK[k]) i.addEventListener('blur', function () {
        var v = readValue(k);
        if (!same(v, base && base[k])) fieldError(k, validate(k, v)); else fieldError(k, '');
      });
    });
    el('discard').addEventListener('click', function () { fillProfile(data.creator); });
    el('f_tag_input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); }
    });
    el('addTag').addEventListener('click', addTag);
    el('avatarRemove').addEventListener('click', function () {
      A.confirm({ title: 'Remove your profile photo?', confirmText: 'Remove', danger: true }).then(function (y) { if (y) setImage('avatar', null); });
    });
    el('coverRemove').addEventListener('click', function () {
      A.confirm({ title: 'Remove your cover image?', confirmText: 'Remove', danger: true }).then(function (y) { if (y) setImage('cover', null); });
    });
    el('galleryFile').addEventListener('change', onGalleryFiles);
    el('videoForm').addEventListener('submit', addVideo);
    el('addService').addEventListener('click', function () { openServiceForm(null, null); });
    el('claimForm').addEventListener('submit', addClaim);
    window.addEventListener('beforeunload', function (e) {
      if (isDirty()) { e.preventDefault(); e.returnValue = ''; return ''; }
    });
    firstLoad();
  });
})();
