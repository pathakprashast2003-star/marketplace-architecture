(function(){
  const sec=document.getElementById('join'); if(!sec || !sec.classList.contains('jn')) return;
  const okEmail=v=>/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim());
  const bad=el=>{ el.classList.remove('is-bad'); void el.offsetWidth; el.classList.add('is-bad'); el.focus(); };
  /* source + referral tracking: kept with every submission */
  const qs=new URLSearchParams(location.search);
  const SRC={ utm_source:qs.get('utm_source')||'', ref:qs.get('ref')||'', landing:location.pathname };
  /* in-app browsers (TikTok, Instagram, Facebook) block Google sign-in */
  const iab=/(Instagram|FBAN|FBAV|TikTok|musical_ly|Bytedance)/i.test(navigator.userAgent);
  if(iab){ document.getElementById('jnIab').hidden=false; const g=document.getElementById('jnGoogle'); if(g) g.hidden=true; }
  /* founding counters: the real number from GET /api/founding. On failure the counters stay hidden. */
  (function foundingCounters(){
    if(!window.KinloPublic) return;
    window.KinloPublic.founding().then(f=>{
      const taken=f.total-f.open, pct=Math.round(taken/f.total*100);
      const spots=document.getElementById('jnSpots'), tot=document.getElementById('jnSpotsTotal'), cnt=document.getElementById('jnCount'), tr=document.getElementById('jnTrack');
      if(spots&&tot&&cnt){ spots.textContent=f.open; tot.textContent=f.total; cnt.hidden=false; }
      if(tr){ const i=tr.querySelector('i'); if(i) i.style.width=pct+'%'; tr.hidden=false; }
      document.querySelectorAll('[data-founding-meter]').forEach(m=>{
        const left=m.querySelector('[data-founding-left]'), fill=m.querySelector('.nx-seat-fill');
        if(left) left.textContent=f.open===0?'All '+f.total+' taken':f.open+' of '+f.total+' open';
        if(fill) fill.style.width=pct+'%';
        m.hidden=false;
      });
    }).catch(()=>{ /* no invented numbers: leave the counters hidden */ });
  })();
  /* chips start the sentence */
  sec.querySelectorAll('input[name=jnCraft]').forEach(r=>r.addEventListener('change',()=>{ const n=document.getElementById('jnNeed'); n.value=r.value+' for '; n.focus(); }));
  /* client request (no account): POST /api/waitlist with a Turnstile token. Step 2 only after the server says ok. */
  const say=(el,text,kind)=>{ el.className='jn-msg'+(kind?' is-'+kind:''); el.textContent=text||''; };
  const errText=(code)=>{
    if(code==='rate_limited') return 'Too many requests from here. Please wait a few minutes and try again.';
    if(code==='bot_check_failed') return "We couldn't confirm you're a person. Please try again.";
    if(code==='invalid_input') return 'Please check what you entered and try again.';
    if(code==='network') return "Can't reach Kinlo right now. Check your connection and try again.";
    return window.KinloApp?window.KinloApp.message(code):'Something went wrong. Please try again.';
  };
  let editToken=null;
  const f=document.getElementById('jnClientForm'), msg=f.querySelector('.jn-msg'), sendBtn=f.querySelector('button[type=submit]');
  f.addEventListener('submit',e=>{ e.preventDefault(); say(msg,'');
    const need=document.getElementById('jnNeed'), city=document.getElementById('jnCity'), em=document.getElementById('jnCE');
    if(need.value.trim().length<3){ say(msg,'Tell us what you need.','err'); return bad(need); }
    if(city.value.trim().length<2){ say(msg,'Add your city, or Online.','err'); return bad(city); }
    if(!okEmail(em.value)){ say(msg,'Enter a valid email.','err'); return bad(em); }
    const payload={ role:'client', need:need.value.trim().slice(0,300), city:city.value.trim().slice(0,80), email:em.value.trim().toLowerCase() };
    const craft=sec.querySelector('input[name=jnCraft]:checked'); if(craft) payload.craft=craft.value.slice(0,60);
    if(SRC.utm_source) payload.utm_source=SRC.utm_source.slice(0,100);
    if(SRC.ref) payload.ref=SRC.ref.slice(0,40);
    payload.landing=SRC.landing.slice(0,200);
    const orig=sendBtn.textContent; sendBtn.disabled=true; sendBtn.textContent='Sending\u2026';
    const tok=window.KinloAuth&&window.KinloAuth.token?window.KinloAuth.token(document.getElementById('jnTs')):Promise.resolve(undefined);
    tok.then(t=>{ payload.turnstileToken=t;
      return fetch('/api/waitlist',{ method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin', body:JSON.stringify(payload) });
    }).then(r=>r.json().catch(()=>({})).then(d=>({ok:r.ok,status:r.status,d}))).then(({ok,status,d})=>{
      if(!ok||!d||d.ok!==true){ say(msg,errText((d&&d.error)||(status===429?'rate_limited':'server_error')),'err'); return; }
      editToken=d.edit_token||null;
      document.getElementById('jnCityOut').textContent=payload.city;
      const s1=document.getElementById('jnClientStep1'), s2=document.getElementById('jnClientStep2'); s1.hidden=true; s2.hidden=false; s2.classList.add('is-in');
    }).catch(()=>say(msg,errText('network'),'err')).then(()=>{ sendBtn.disabled=false; sendBtn.textContent=orig; });
  });
  const more=document.getElementById('jnClientMore');
  more.addEventListener('submit',e=>{ e.preventDefault();
    const b=more.querySelector('button'), m2=more.querySelector('.jn-msg'); say(m2,'');
    const date=document.getElementById('jnDate').value.trim().slice(0,80), budget=document.getElementById('jnBudget').value.slice(0,40);
    if(!date&&!budget){ say(m2,'Add a date or a budget, or skip this step.','err'); return; }
    if(!editToken){ say(m2,"We couldn't save these details. Your request is already saved.",'err'); return; }
    b.disabled=true; b.textContent='Saving\u2026';
    fetch('/api/waitlist',{ method:'PATCH', headers:{'Content-Type':'application/json'}, credentials:'same-origin', body:JSON.stringify({ edit_token:editToken, date:date||null, budget:budget||null }) })
      .then(r=>r.json().catch(()=>({})).then(d=>({ok:r.ok,status:r.status,d})))
      .then(({ok,status,d})=>{
        if(!ok){ say(m2,errText((d&&d.error)||(status===429?'rate_limited':'server_error')),'err'); b.disabled=false; b.textContent='Save details'; return; }
        b.textContent='Saved'; b.classList.add('is-done'); say(m2,'Thanks. We added these to your request.','ok');
      }).catch(()=>{ say(m2,errText('network'),'err'); b.disabled=false; b.textContent='Save details'; });
  });
  document.getElementById('jnShare').addEventListener('click',async e=>{ const url=location.origin+location.pathname+'?ref=friend#join';
    try{ await navigator.clipboard.writeText(url); e.target.textContent='Link copied'; }catch(_){ e.target.textContent=url; } });
  /* sliding switch + top member login */
  const swEl = document.getElementById('jnSw');
  const setMode = mode => {
    if (mode === 'login') {
      swEl.dataset.login = 'open';
    } else {
      swEl.dataset.login = 'closed';
      swEl.dataset.side = mode;
    }
    sec.querySelectorAll('.jn-tab').forEach(t => {
      const on = t.dataset.side === mode;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
    });

    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduceMotion && window.anime && typeof window.anime.animate === 'function') {
      const activeCard = swEl.querySelector(mode === 'login' ? '.jn-login-card' : (mode === 'hire' ? '.jn-client' : '.jn-creator'));
      if (activeCard) {
        window.anime.animate(activeCard, {
          opacity: [0.75, 1],
          translateY: [6, 0],
          duration: 220,
          ease: 'out(1.675)',
          onComplete: (a) => {
            if (window.anime && typeof window.anime.cleanInlineStyles === 'function') {
              try { window.anime.cleanInlineStyles(a); } catch (_) {}
            }
            activeCard.style.transform = '';
            activeCard.style.opacity = '';
          }
        });
      }
    }
  };
  sec.querySelectorAll('.jn-tab').forEach(t => t.addEventListener('click', () => setMode(t.dataset.side)));
  sec.querySelector('.jn-panel').addEventListener('click', () => setMode(swEl.dataset.side === 'hire' ? 'be' : 'hire'));
  const openLoginBtn = document.getElementById('jnOpenLoginBtn');
  if (openLoginBtn) openLoginBtn.addEventListener('click', () => setMode('login'));
  const loginBackBtn = document.getElementById('jnLoginBack');
  if (loginBackBtn) loginBackBtn.addEventListener('click', () => setMode(swEl.dataset.side || 'hire'));
  if (window.KinloPublic) window.KinloPublic.navUser();
  if (qs.get('role') === 'creator') setMode('be');
  if (qs.get('role') === 'creator') { setTimeout(() => document.getElementById('jnKT').scrollIntoView({ block: 'center' }), 400); }
})();
