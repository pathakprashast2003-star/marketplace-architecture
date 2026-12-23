/*
 * Click actions for the public pages (index.html, pricing.html), so the markup has no inline on*= handlers
 * (Content-Security-Policy without 'unsafe-inline'). A button or link names its action with data-action:
 *
 *   data-action="founding"         -> openFoundingModal()          (js/bookmarks.js: the creator side of #join)
 *   data-action="inquiry"          -> openInquiryModal()           (the client side of #join)
 *   data-action="inquiry-class"    -> openInquiryModal() and tick the "A class" chip
 *   data-action="roster"           -> openRosterFilterModal('all') (the showcase)
 *   data-action="scroll" data-target="<id>" -> smooth scroll to #<id>
 *   data-action="join-creator"     -> creator tab of #join, then scroll there
 *   data-action="flip-founding" data-flip="back|front" -> flipFoundingCard(true|false)
 *   data-action="go" data-href="/path"  -> go to that same-site path (buttons that act as links)
 * Links keep their href, so they still work before this file runs; the default jump is cancelled here.
 * Also: <link rel="stylesheet" media="print" data-media-swap> becomes media="all" (non-blocking font CSS).
 */
(function () {
  'use strict';

  function call(name) {
    var fn = window[name];
    if (typeof fn !== 'function') return false;
    fn.apply(window, Array.prototype.slice.call(arguments, 1));
    return true;
  }

  function scrollTo(id) {
    var el = document.getElementById(id);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth' });
    return true;
  }

  var ACTIONS = {
    founding: function () { return call('openFoundingModal'); },
    inquiry: function () { return call('openInquiryModal'); },
    'inquiry-class': function () {
      var ok = call('openInquiryModal');
      var c = document.querySelector('input[name=jnCraft][value="A class"]');
      if (c) c.checked = true;
      return ok;
    },
    roster: function () { return call('openRosterFilterModal', 'all'); },
    scroll: function (el) { return scrollTo(el.getAttribute('data-target') || ''); },
    'join-creator': function () {
      var tab = document.querySelector('.jn-tab[data-side=be]');
      if (tab) tab.click();
      return scrollTo('join');
    },
    'flip-founding': function (el) { return call('flipFoundingCard', el.getAttribute('data-flip') === 'back'); },
    go: function (el) {
      var href = el.getAttribute('data-href') || '';
      if (href.charAt(0) !== '/' || href.charAt(1) === '/') return false; // same site only
      location.href = href;
      return true;
    }
  };

  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
    if (!el) return;
    var name = el.getAttribute('data-action');
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) return;
    // Only cancel a link's own jump when the action really ran (otherwise the href still works).
    if (ACTIONS[name](el) && el.tagName === 'A') e.preventDefault();
  });

  function swapMedia() {
    var links = document.querySelectorAll('link[data-media-swap]');
    for (var i = 0; i < links.length; i++) links[i].media = 'all';
  }
  swapMedia();
})();
