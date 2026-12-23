(function () {
  'use strict';

  // 1. Commission Savings Calculator
  const slider = document.getElementById('calcSlider');
  const billingsDisplay = document.getElementById('calcBillingsDisplay');
  const upworkCutDisplay = document.getElementById('calcUpworkCut');
  const netSavingsDisplay = document.getElementById('calcNetSavings');

  function fmtMoney(num) {
    return '$' + Math.round(num).toLocaleString('en-US');
  }

  function updateCalculator() {
    if (!slider) return;
    const billings = parseFloat(slider.value) || 100000;
    
    // Upwork/Fiverr takes roughly 20% on creative billings
    const upworkCut = billings * 0.20;
    
    // Kinlo charges $19.99/mo ($239.88/yr)
    const nexusCost = 239.88;
    const netSavings = upworkCut - nexusCost;

    if (billingsDisplay) billingsDisplay.textContent = fmtMoney(billings);
    if (upworkCutDisplay) upworkCutDisplay.textContent = '-' + fmtMoney(upworkCut);
    if (netSavingsDisplay) netSavingsDisplay.textContent = '+' + fmtMoney(netSavings);
  }

  if (slider) {
    slider.addEventListener('input', updateCalculator);
    updateCalculator();
  }

  // 2. Nav: signed-in name, real Saved count (signed in: GET /api/saves total; signed out: this device's list)
  const KP = window.KinloPublic;
  if (KP) {
    KP.navUser();
    KP.saves.init().then(() => {
      KP.saves.paintBadge();
      const saved = document.getElementById('shortlistToggleBtn');
      if (saved && KP.saves.signedIn) saved.setAttribute('href', '/seeker/saved');
    });
    window.addEventListener('storage', () => KP.saves.paintBadge());

    // Founding counter: the real number from GET /api/founding; stays hidden if that fails.
    KP.founding().then((f) => {
      const pct = Math.round((f.total - f.open) / f.total * 100);
      document.querySelectorAll('[data-founding-meter]').forEach((m) => {
        const left = m.querySelector('[data-founding-left]');
        const fill = m.querySelector('.nx-seat-fill');
        if (left) left.textContent = f.open === 0 ? 'All ' + f.total + ' taken' : f.open + ' of ' + f.total + ' open';
        if (fill) fill.style.width = pct + '%';
        m.hidden = false;
      });
    }).catch(() => { /* no invented numbers */ });
  }

  // 3. Founding Roster 3D Flip Card
  function flipFoundingCard(flipToBack) {
    const banner = document.getElementById('foundingBanner');
    const flipper = document.getElementById('foundingFlipper');
    const front = document.querySelector('#founding .nx-found-front');
    const back = document.querySelector('#founding .nx-found-back');
    if (!banner || !flipper || !front || !back) return;
    if (flipToBack) {
      banner.classList.add('is-flipped');
      const backH = back.scrollHeight;
      const frontH = front.scrollHeight;
      if (backH > frontH) {
        flipper.style.minHeight = (backH + 4) + 'px';
      }
    } else {
      banner.classList.remove('is-flipped');
      flipper.style.minHeight = '';
    }
  }

  window.flipFoundingCard = flipFoundingCard;
})();
