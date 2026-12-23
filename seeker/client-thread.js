/*
 * KinloClientThread: one conversation seen by the person who SENT the inquiry (data.as === 'client').
 * Used by seeker/thread.html and by seller/thread.html when a creator contacted another creator.
 * Needs js/kinlo-app.js, js/consent-gate.js (KinloConsent.ensureAdult) and seeker/seeker.js (KinloSeeker).
 *
 *   KinloClientThread.render(host, data, {id, me})
 *       host: element to draw into; data: GET /api/inquiries/<id> answer; id: the inquiry id; me: /api/me.
 *       Draws the creator header (Report / Report this creator), the brief, messages with "Load older",
 *       the reply form (18+ check first) and the review card when the server says one is possible.
 */
(function () {
  'use strict';

  function render(hostEl, threadData, opts) {
    opts = opts || {};
    var S = window.KinloSeeker;
    var host = hostEl;
    var data = threadData;
    var id = opts.id;
    var me = opts.me;
    var msgList = null;
    var olderBtn = null;

      function card(title, idAttr) {
        var c = S.el('section', 'app-card');
        if (idAttr) c.id = idAttr;
        if (title) {
          var h = S.el('div', 'app-card-head');
          var h2 = S.el('h2', null, title);
          h2.id = (idAttr || 'c') + 'Title';
          c.setAttribute('aria-labelledby', h2.id);
          h.appendChild(h2);
          c.appendChild(h);
        }
        return c;
      }

      function draw() {
        var inq = data.inquiry || {};
        var other = data.other || {};
        document.title = (other.name || 'Conversation') + ' \u00b7 Kinlo';
        host.innerHTML = '';
        host.style.display = 'flex';
        host.style.flexDirection = 'column';
        host.style.gap = '24px';

        // header
        var head = S.el('div', 'sk-thread-head');
        head.appendChild(S.avatar(other.name, other.avatar_src, 'is-lg'));
        var t = S.el('div');
        t.style.flex = '1';
        t.style.minWidth = '0';
        var h1 = S.el('h1');
        if (other.available && other.slug) {
          var a = S.el('a', null, other.name || 'Creator');
          a.href = '/c/' + encodeURIComponent(other.slug);
          a.style.color = 'inherit';
          h1.appendChild(a);
        } else {
          h1.textContent = other.name || 'Creator';
        }
        t.appendChild(h1);
        var sub = [S.category(other.category_slug), other.city].filter(Boolean).join(' \u00b7 ');
        if (other.available === false) sub = (sub ? sub + ' \u00b7 ' : '') + 'No longer listed';
        if (sub) t.appendChild(S.el('p', 'sk-thread-sub', sub));
        head.appendChild(t);
        head.appendChild(S.pill(inq.status));
        var rep = S.el('button', 'app-btn app-btn-ghost app-btn-sm', 'Report');
        rep.type = 'button';
        rep.id = 'reportBtn';
        rep.addEventListener('click', function () { report('inquiry', inq.id, 'this conversation'); });
        head.appendChild(rep);
        // other.id is the creator's id: lets the client report the profile itself
        if (other.id) {
          var repC = S.el('button', 'app-btn app-btn-ghost app-btn-sm', 'Report this creator');
          repC.type = 'button';
          repC.id = 'reportCreatorBtn';
          repC.addEventListener('click', function () { report('creator', other.id, (other.name ? other.name + '\u2019s' : 'this creator\u2019s') + ' profile'); });
          head.appendChild(repC);
        }
        host.appendChild(head);

        // brief
        var b = inq.brief || {};
        var bc = card('Your request', 'brief');
        var dl = S.el('dl', 'sk-brief');
        function row(label, value) {
          if (value == null || value === '') return;
          var d = S.el('div');
          d.appendChild(S.el('dt', null, label));
          d.appendChild(S.el('dd', null, String(value)));
          dl.appendChild(d);
        }
        row('Event date', b.event_date ? S.day(b.event_date) + (b.date_flexible ? ' (flexible)' : '') : (b.date_flexible ? 'Flexible' : 'Not given'));
        row('Budget', b.budget || 'Not given');
        row('People', b.people_count != null ? b.people_count : 'Not given');
        if (b.phone) row('Your phone', b.phone);
        row('Sent', S.date(inq.created_at));
        bc.appendChild(dl);
        host.appendChild(bc);

        // messages
        var mc = card('Messages', 'messages');
        olderBtn = S.el('button', 'app-btn app-btn-secondary app-btn-sm', 'Load older messages');
        olderBtn.type = 'button';
        olderBtn.id = 'olderBtn';
        olderBtn.hidden = !data.has_more;
        olderBtn.style.alignSelf = 'center';
        olderBtn.style.marginBottom = '12px';
        olderBtn.addEventListener('click', loadOlder);
        mc.appendChild(olderBtn);
        msgList = S.el('ol', 'sk-msgs');
        (data.messages || []).forEach(function (m) { msgList.appendChild(msgItem(m)); });
        if (!(data.messages || []).length) msgList.appendChild(S.el('li', 'app-muted', 'No messages yet.'));
        mc.appendChild(msgList);
        host.appendChild(mc);

        // reply
        host.appendChild(replyCard(inq, other));

        // review: the server says up front whether one is possible (data.review). Without it, the old
        // rule: only after the creator has replied, a week after the first message.
        var rv = data.review;
        if (rv ? rv.reason !== 'not_eligible' : inq.first_reply_at) host.appendChild(reviewCard(inq, other, rv));
      }

      function msgItem(m) {
        var li = S.el('li', 'sk-msg ' + (m.sender === 'me' ? 'is-me' : 'is-them'));
        li.setAttribute('data-message', m.id);
        li.appendChild(S.el('div', 'sk-msg-bubble', m.body));
        var meta = S.el('div', 'sk-msg-meta');
        var who = m.sender === 'me' ? 'You' : ((data.other && data.other.name) || 'Creator');
        var time = S.el('time', null, who + ' \u00b7 ' + S.dateTime(m.created_at));
        time.setAttribute('datetime', m.created_at || '');
        meta.appendChild(time);
        if (m.sender === 'them') {
          var r = S.el('button', 'sk-linkbtn', 'Report');
          r.type = 'button';
          r.setAttribute('aria-label', 'Report this message');
          r.addEventListener('click', function () { report('message', m.id, 'this message'); });
          meta.appendChild(r);
        }
        li.appendChild(meta);
        return li;
      }

      function loadOlder() {
        if (!data.next_before) return;
        olderBtn.disabled = true;
        olderBtn.textContent = 'Loading\u2026';
        KinloApp.api('GET', '/api/inquiries/' + encodeURIComponent(id) + '?limit=50&before=' + encodeURIComponent(data.next_before)).then(function (d) {
          var first = msgList.firstChild;
          (d.messages || []).forEach(function (m) { msgList.insertBefore(msgItem(m), first); });
          data.has_more = d.has_more;
          data.next_before = d.next_before;
          olderBtn.hidden = !d.has_more;
          olderBtn.disabled = false;
          olderBtn.textContent = 'Load older messages';
        }).catch(function (err) {
          olderBtn.disabled = false;
          olderBtn.textContent = 'Load older messages';
          KinloApp.toast(err, { type: 'error' });
        });
      }

      function replyCard(inq, other) {
        var c = card('Reply', 'reply');
        if (!data.can_reply) {
          var n = S.el('div', 'app-banner');
          n.id = 'closedNotice';
          n.appendChild(S.el('p', null, inq.status === 'closed'
            ? 'This conversation is closed, so you can\u2019t send more messages here.'
            : 'You can\u2019t reply to this conversation right now.'));
          if (other.available && other.slug) {
            var a = S.el('a', null, 'See ' + (other.name || 'the creator') + '\u2019s profile');
            a.href = '/c/' + encodeURIComponent(other.slug);
            n.appendChild(a);
          }
          c.appendChild(n);
          return c;
        }
        var form = S.el('form', 'sk-reply');
        form.id = 'replyForm';
        form.noValidate = true;
        var label = S.el('label', 'sr-only', 'Your message');
        label.setAttribute('for', 'replyBody');
        var ta = S.el('textarea', 'app-textarea');
        ta.id = 'replyBody';
        ta.maxLength = 4000;
        ta.placeholder = 'Write a message to ' + (other.name || 'the creator') + '\u2026';
        var err = S.el('p', 'app-error');
        err.id = 'replyError';
        err.setAttribute('role', 'alert');
        err.hidden = true;
        var foot = S.el('div', 'sk-reply-foot');
        foot.appendChild(S.el('span', 'app-hint', 'Don\u2019t share passwords or payment details in messages.'));
        var send = S.el('button', 'app-btn app-btn-primary', 'Send');
        send.type = 'submit';
        send.id = 'sendBtn';
        foot.appendChild(send);
        form.appendChild(label);
        form.appendChild(ta);
        form.appendChild(err);
        form.appendChild(foot);
        c.appendChild(form);

        function fail(msg) { err.textContent = msg; err.hidden = false; }
        function idle() { send.disabled = false; send.textContent = 'Send'; }

        form.addEventListener('submit', function (e) {
          e.preventDefault();
          err.hidden = true;
          var body = ta.value.trim();
          if (!body) { fail('Please write a message first.'); ta.focus(); return; }
          if (body.length > 4000) { fail('Messages can be up to 4,000 characters.'); ta.focus(); return; }
          send.disabled = true;
          send.textContent = 'Sending\u2026';
          attempt(body, false);
        });

        function attempt(body, retried) {
          KinloConsent.ensureAdult(me).then(function (ok) {
            if (!ok) { idle(); return; }
            return KinloApp.api('POST', '/api/inquiries/' + encodeURIComponent(id) + '/messages', { body: body }).then(function (res) {
              idle();
              ta.value = '';
              var placeholder = msgList.querySelector('li.app-muted');
              if (placeholder) placeholder.remove();
              var li = msgItem({ id: res && res.id, sender: 'me', body: body, created_at: new Date().toISOString() });
              msgList.appendChild(li);
              KinloApp.toast('Message sent.', { type: 'success' });
            });
          }).catch(function (e) {
            if ((e.code === 'adult_confirmation_required' || e.code === 'age_gate_required') && !retried) {
              me.adult_confirmed = false;
              if (e.code === 'age_gate_required' && me.profile) { me.profile.dob_required = true; me.profile.age_gate = 'pending'; }
              return attempt(body, true);
            }
            idle();
            if (e.status === 401) return location.replace('/login?redirect=' + encodeURIComponent(location.pathname));
            if (e.code === 'forbidden') { fail('This conversation was closed, so your message was not sent.'); return; }
          if (e.code === 'rate_limited') { fail('You\u2019ve sent a lot of messages in this conversation. Please wait a while and try again (up to 30 messages an hour).'); return; }
            fail(KinloApp.message(e));
          });
        }
        return c;
      }

      function reviewCard(inq, other, rv) {
        var c = card(rv && rv.already_reviewed ? 'Your review' : 'Leave a review', 'review');
        if (rv && rv.already_reviewed) {
          var said = {
            published: 'Your review of ' + (other.name || 'this creator') + ' is on their profile. Thank you.',
            rejected: 'Your review of ' + (other.name || 'this creator') + ' was not published after our team checked it.'
          }[rv.status] || 'Thanks for your review. It will appear on ' + (other.name || 'the creator') + '\u2019s profile once our team has checked it.';
          var p0 = S.el('p', 'app-muted', said);
          p0.id = 'reviewDone';
          c.appendChild(p0);
          return c;
        }
        var opensAt = rv ? (rv.eligible_from ? new Date(rv.eligible_from) : null)
          : new Date(new Date(inq.created_at).getTime() + 7 * 24 * 3600 * 1000);
        if (rv && rv.reason === 'too_early' && opensAt && !isNaN(opensAt)) {
          var n0 = S.el('p', 'app-muted', 'You can review ' + (other.name || 'this creator') + ' from ' +
            S.date(opensAt.toISOString()) + '. Reviews open a week after your first message, once your account is a week old.');
          n0.id = 'reviewLater';
          c.appendChild(n0);
          return c;
        }
        if (!rv && opensAt && !isNaN(opensAt) && opensAt > new Date()) {
          var n = S.el('p', 'app-muted', 'You can review ' + (other.name || 'this creator') + ' from ' +
            S.date(opensAt.toISOString()) + ', a week after your first message.');
          n.id = 'reviewLater';
          c.appendChild(n);
          return c;
        }
        var form = S.el('form', 'app-form');
        form.id = 'reviewForm';
        form.noValidate = true;
        form.appendChild(S.el('p', 'app-muted', 'How was it working with ' + (other.name || 'this creator') +
          '? Reviews are checked by our team before they appear.'));
        var fs = S.el('fieldset', 'sk-stars');
        var lg = S.el('legend', 'app-label', 'Rating');
        lg.style.width = '100%';
        lg.style.marginBottom = '8px';
        fs.appendChild(lg);
        for (var i = 5; i >= 1; i--) {
          var l = S.el('label');
          var r = document.createElement('input');
          r.type = 'radio';
          r.name = 'rating';
          r.value = String(i);
          l.appendChild(r);
          l.appendChild(document.createTextNode(i + (i === 1 ? ' star' : ' stars')));
          fs.appendChild(l);
        }
        form.appendChild(fs);
        var f = S.el('div', 'app-field');
        var lab = S.el('label', null, 'Your review (optional)');
        lab.setAttribute('for', 'reviewBody');
        var ta = S.el('textarea', 'app-textarea');
        ta.id = 'reviewBody';
        ta.maxLength = 2000;
        ta.rows = 4;
        f.appendChild(lab);
        f.appendChild(ta);
        form.appendChild(f);
        var err = S.el('p', 'app-error');
        err.id = 'reviewError';
        err.setAttribute('role', 'alert');
        err.hidden = true;
        form.appendChild(err);
        var btn = S.el('button', 'app-btn app-btn-primary', 'Submit review');
        btn.type = 'submit';
        btn.id = 'reviewBtn';
        btn.style.alignSelf = 'flex-start';
        form.appendChild(btn);
        c.appendChild(form);

        function done(text) {
          form.remove();
          var p = S.el('p', 'app-banner is-success', text);
          p.id = 'reviewDone';
          p.setAttribute('role', 'status');
          c.appendChild(p);
        }

        form.addEventListener('submit', function (e) {
          e.preventDefault();
          err.hidden = true;
          var picked = form.querySelector('input[name="rating"]:checked');
          if (!picked) { err.textContent = 'Please choose a rating from 1 to 5 stars.'; err.hidden = false; return; }
          var text = ta.value.trim();
          var payload = { inquiry_id: inq.id, rating: parseInt(picked.value, 10) };
          if (text) payload.body = text;
          btn.disabled = true;
          btn.textContent = 'Sending\u2026';
          KinloConsent.ensureAdult(me).then(function (ok) {
            if (!ok) return 'cancel';
            return KinloApp.api('POST', '/api/reviews', payload);
          }).then(function (res) {
            btn.disabled = false;
            btn.textContent = 'Submit review';
            if (res === 'cancel') return;
            done('Thanks for your review. It will appear on ' + (other.name || 'the creator') + '\u2019s profile once our team has checked it.');
          }).catch(function (e) {
            btn.disabled = false;
            btn.textContent = 'Submit review';
            if (e.code === 'already_reviewed') { done('You have already reviewed this creator for this request.'); return; }
            var msg = {
              too_early: 'Reviews open a week after your first message, and once your account is a week old. Please try again later.',
              not_eligible: 'This conversation can\u2019t be reviewed.'
            }[e.code] || KinloApp.message(e);
            err.textContent = msg;
            err.hidden = false;
          });
        });
        return c;
      }

      function report(type, targetId, what) {
        var body = S.el('form', 'app-form');
        body.noValidate = true;
        body.appendChild(S.el('p', null, 'Tell us what is wrong with ' + what + '. Our team reads every report.'));
        var f = S.el('div', 'app-field');
        var lab = S.el('label', null, 'What happened?');
        lab.setAttribute('for', 'reportReason');
        var ta = S.el('textarea', 'app-textarea');
        ta.id = 'reportReason';
        ta.maxLength = 1000;
        ta.rows = 4;
        f.appendChild(lab);
        f.appendChild(ta);
        body.appendChild(f);
        var err = S.el('p', 'app-error');
        err.id = 'reportError';
        err.setAttribute('role', 'alert');
        err.hidden = true;
        body.appendChild(err);
        var h = KinloApp.modal({
          title: type === 'message' ? 'Report this message' : type === 'creator' ? 'Report this creator' : 'Report this conversation',
          body: body,
          actions: [
            { label: 'Cancel', kind: 'secondary', value: false },
            { label: 'Send report', kind: 'danger', onClick: function (handle) { submit(handle); return false; } }
          ]
        });
        h.el.setAttribute('data-modal', 'report');
        body.addEventListener('submit', function (e) { e.preventDefault(); submit(h); });

        function submit(handle) {
          err.hidden = true;
          var reason = ta.value.trim();
          if (reason.length < 5) { err.textContent = 'Please describe the problem in a few words (at least 5 characters).'; err.hidden = false; ta.focus(); return; }
          var go = handle.el.querySelector('.app-btn-danger');
          go.disabled = true;
          go.textContent = 'Sending\u2026';
          KinloApp.api('POST', '/api/reports', { target_type: type, target_id: targetId, reason: reason }).then(function () {
            handle.close(true);
            KinloApp.toast('Thanks. Our team will look at your report.', { type: 'success' });
          }).catch(function (e) {
            go.disabled = false;
            go.textContent = 'Send report';
            err.textContent = KinloApp.message(e);
            err.hidden = false;
          });
        }
      }

    draw();
  }

  window.KinloClientThread = { render: render };
})();
