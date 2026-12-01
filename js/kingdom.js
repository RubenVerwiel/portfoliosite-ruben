/* ==========================================================================
   LIVE KONINKRIJK — toont live wat de AI-medewerkers in het koninkrijk doen.
   Data komt van /api/kingdom (alleen vaste, geschoonde gebeurtenissen).
   Zonder echte data (lokaal, of als het koninkrijk nog nooit verbonden is)
   draait een duidelijk gemarkeerde demo.
   ========================================================================== */
(function () {
  const BUILDINGS = {
    kasteel: { icon: '🏰', label: 'Kasteel', x: 50, y: 18 },
    rechtshuis: { icon: '⚖️', label: 'Rechtshuis', x: 18, y: 36 },
    uitkijktoren: { icon: '🗼', label: 'Uitkijktoren', x: 82, y: 36 },
    kelder: { icon: '🔐', label: 'Kelder', x: 50, y: 50 },
    bootverhuur: { icon: '⛵', label: 'Bootverhuur', x: 16, y: 80 },
    airbnb: { icon: '🏡', label: 'Airbnb', x: 50, y: 84 },
    koetshuis: { icon: '🐴', label: 'Koetshuis', x: 84, y: 80 },
    ruben: { icon: '🕊️', label: 'Ruben', x: 91, y: 13 },
  };
  const ROADS = [
    ['kasteel', 'rechtshuis'], ['kasteel', 'uitkijktoren'], ['kasteel', 'kelder'],
    ['rechtshuis', 'bootverhuur'], ['kelder', 'airbnb'], ['uitkijktoren', 'koetshuis'],
    ['rechtshuis', 'kelder'], ['uitkijktoren', 'kelder'], ['uitkijktoren', 'ruben'],
  ];
  const MARKET = { bootverhuur: 'Bootverhuur', airbnb: 'Airbnb', koetshuis: 'het Koetshuis' };
  const TEXT = {
    scout_zoekt: (e) => `Scouts van ${MARKET[e.building]} zoeken nieuwe klanten`,
    scout_vond: (e) => `Scouts van ${MARKET[e.building]} vonden ${e.n ?? 'een paar'} mogelijke klant${e.n === 1 ? '' : 'en'}`,
    creator_video: (e) => `Creator van ${MARKET[e.building]} koos een portfoliovideo`,
    sales_pitch: (e) => `Sales van ${MARKET[e.building]} schreef een pitch`,
    toets_ok: () => 'Aurelius keurde een pitch goed',
    toets_tegen: () => 'Aurelius hield een mail tegen',
    koning_check: () => 'Koning Benno controleerde het werk',
    duif: () => 'Morse stuurde een duif naar Ruben',
    wacht: () => 'Wacht op goedkeuring van Ruben',
    goedgekeurd: () => 'Ruben keurde goed, mail verstuurd',
    deal: () => 'Er is een deal gesloten 🎉',
    factuur: () => 'Florijn maakte een factuur',
  };
  const MODE = { test: '🧪 Testmodus', zelf: '📬 Naar mezelf', live: '🚀 Live' };
  const ONLINE_MS = 90 * 1000;
  const POLL_MS = 8000;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const views = [];
  let state = { kind: 'loading', events: [], lastSeen: null, mode: null, today: 0 };
  let lastEventTime = 0;
  let pollTimer = null;
  let demoTimer = null;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const describe = (e) => (TEXT[e.kind] ? TEXT[e.kind](e) : '');
  function ago(t) {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 10) return 'zojuist';
    if (s < 60) return `${s} sec geleden`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min geleden`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} uur geleden`;
    const d = Math.round(h / 24);
    return `${d} dag${d > 1 ? 'en' : ''} geleden`;
  }

  /* ---------- Weergave ---------- */
  function template(compact) {
    const roads = ROADS.map(([a, b]) => {
      const A = BUILDINGS[a]; const B = BUILDINGS[b];
      return `<line x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}"/>`;
    }).join('');
    const tiles = Object.entries(BUILDINGS).map(([k, b]) => `
      <div class="kl-tile ${k === 'ruben' ? 'kl-ruben' : ''}" data-b="${k}" style="left:${b.x}%;top:${b.y}%">
        <span class="kl-icon" aria-hidden="true">${b.icon}</span><span class="kl-label">${b.label}</span>
      </div>`).join('');
    return `
      <div class="kl ${compact ? 'kl-compact' : ''}">
        <div class="kl-head">
          <span class="kl-badge"><i class="kl-dot"></i><span class="kl-status">Verbinden…</span></span>
          <span class="kl-meta"></span>
        </div>
        <div class="kl-body">
          <div class="kl-map" aria-hidden="true">
            <svg class="kl-roads" viewBox="0 0 100 100" preserveAspectRatio="none">${roads}</svg>
            ${tiles}
            <i class="kl-runner"></i>
          </div>
          <div class="kl-feed">
            <h3 class="kl-feed-title">Laatste gebeurtenissen</h3>
            <ol class="kl-ticker"></ol>
          </div>
        </div>
        <p class="kl-note">🔒 Je ziet alleen vaste gebeurtenissen. Namen, mails, bedrijven, teksten en bedragen verlaten het koninkrijk nooit.</p>
      </div>`;
  }

  function mount(el) {
    if (!el || el.dataset.klMounted) return;
    el.dataset.klMounted = '1';
    el.innerHTML = template(el.hasAttribute('data-compact'));
    const v = { el, prev: null };
    views.push(v);
    renderHead(v);
    renderTicker(v);
    start();
  }
  window.mountKingdom = mount;

  function liveViews() {
    for (let i = views.length - 1; i >= 0; i--) if (!views[i].el.isConnected) views.splice(i, 1);
    return views;
  }

  function renderHead(v) {
    const badge = v.el.querySelector('.kl-badge');
    const status = v.el.querySelector('.kl-status');
    const meta = v.el.querySelector('.kl-meta');
    badge.className = 'kl-badge kl-' + state.kind;
    if (state.kind === 'online') status.textContent = 'Live: het koninkrijk is aan het werk';
    else if (state.kind === 'asleep') status.textContent = `Het koninkrijk slaapt 💤 · laatst actief ${state.lastSeen ? ago(state.lastSeen) : 'onbekend'}`;
    else if (state.kind === 'demo') status.textContent = 'Demo: zo ziet het eruit als het koninkrijk draait';
    else status.textContent = 'Verbinden…';
    const bits = [];
    if (state.kind !== 'demo' && state.mode && MODE[state.mode]) bits.push(MODE[state.mode]);
    if (state.kind !== 'demo' && state.kind !== 'loading') bits.push(`${state.today} gebeurtenissen vandaag`);
    meta.textContent = bits.join(' · ');
  }

  function renderTicker(v) {
    const ol = v.el.querySelector('.kl-ticker');
    const items = state.events.slice(0, v.el.hasAttribute('data-compact') ? 5 : 7);
    if (!items.length) {
      ol.innerHTML = '<li class="kl-empty">Nog geen gebeurtenissen.</li>';
      return;
    }
    ol.innerHTML = items.map((e) => `
      <li><span class="kl-ev-icon" aria-hidden="true">${BUILDINGS[e.building]?.icon || '•'}</span>
      <span class="kl-ev-text">${esc(describe(e))}</span><time>${ago(e.t)}</time></li>`).join('');
  }

  function highlight(v, building) {
    const tile = v.el.querySelector(`.kl-tile[data-b="${building}"]`);
    if (!tile) return;
    tile.classList.remove('on');
    void tile.offsetWidth;
    tile.classList.add('on');
    clearTimeout(tile._t);
    tile._t = setTimeout(() => tile.classList.remove('on'), 2600);
    const runner = v.el.querySelector('.kl-runner');
    const to = BUILDINGS[building];
    const from = BUILDINGS[v.prev] || to;
    v.prev = building;
    if (reduce || !window.gsap) return;
    gsap.fromTo(runner, { left: from.x + '%', top: from.y + '%', opacity: 1, scale: 1 },
      { left: to.x + '%', top: to.y + '%', duration: 0.9, ease: 'power2.inOut',
        onComplete: () => gsap.to(runner, { opacity: 0, scale: 2.5, duration: 0.5 }) });
  }

  function announce(newEvents) {
    for (const v of liveViews()) {
      renderHead(v);
      renderTicker(v);
      if (newEvents.length) {
        const first = v.el.querySelector('.kl-ticker li');
        if (first && window.gsap && !reduce) gsap.from(first, { y: -12, opacity: 0, duration: 0.5, ease: 'expo.out' });
        // Oudste nieuwe eerst laten oplichten, met een kleine pauze ertussen.
        newEvents.slice().reverse().forEach((e, i) => setTimeout(() => highlight(v, e.building), i * 1100));
      }
    }
  }

  /* ---------- Echte data ---------- */
  async function poll() {
    let data = null;
    try {
      const r = await fetch('/api/kingdom', { cache: 'no-store' });
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) data = await r.json();
    } catch (e) { /* geen verbinding: demo */ }

    const neverConnected = !data || !data.available || (!data.last_seen && !(data.events || []).length);
    if (neverConnected) { startDemo(); return; }
    stopDemo();

    const events = (data.events || []).map((e) => ({ building: e.building, kind: e.kind, n: e.n, t: Date.parse(e.created_at) }));
    const fresh = lastEventTime ? events.filter((e) => e.t > lastEventTime) : [];
    if (events.length) lastEventTime = Math.max(lastEventTime, events[0].t);
    const lastSeen = data.last_seen ? Date.parse(data.last_seen) : null;
    state = {
      kind: lastSeen && Date.now() - lastSeen < ONLINE_MS ? 'online' : 'asleep',
      events, lastSeen, mode: data.mode, today: data.today || 0,
    };
    announce(fresh);
  }

  /* ---------- Demo ---------- */
  const markets = ['bootverhuur', 'airbnb', 'koetshuis'];
  function demoRound() {
    const m = markets[(Math.random() * markets.length) | 0];
    const steps = [
      { building: m, kind: 'scout_zoekt' },
      { building: m, kind: 'scout_vond', n: 1 + ((Math.random() * 5) | 0) },
      { building: 'rechtshuis', kind: 'toets_ok' },
      { building: m, kind: 'creator_video' },
      { building: m, kind: 'sales_pitch' },
    ];
    if (Math.random() < 0.2) return [...steps, { building: 'rechtshuis', kind: 'toets_tegen' }];
    steps.push({ building: 'rechtshuis', kind: 'toets_ok' }, { building: 'kasteel', kind: 'koning_check' },
      { building: 'uitkijktoren', kind: 'duif' }, { building: 'uitkijktoren', kind: 'wacht' },
      { building: 'ruben', kind: 'goedgekeurd' });
    if (Math.random() < 0.3) steps.push({ building: 'kelder', kind: 'deal' }, { building: 'kelder', kind: 'factuur' });
    return steps;
  }
  let demoQueue = [];
  function demoTick() {
    if (!demoQueue.length) demoQueue = demoRound();
    const e = { ...demoQueue.shift(), t: Date.now() };
    state.events = [e, ...state.events].slice(0, 20);
    announce([e]);
    demoTimer = setTimeout(demoTick, 2200 + Math.random() * 1600);
  }
  function startDemo() {
    if (state.kind === 'demo') return;
    state = { kind: 'demo', events: [], lastSeen: null, mode: null, today: 0 };
    announce([]);
    clearTimeout(demoTimer);
    demoTimer = setTimeout(demoTick, 600);
  }
  function stopDemo() {
    clearTimeout(demoTimer);
    demoTimer = null;
    if (state.kind === 'demo') state.events = [];
  }

  /* ---------- Start / pauze ---------- */
  function start() {
    if (pollTimer) return;
    poll();
    pollTimer = setInterval(() => {
      if (!document.hidden && liveViews().length) poll();
    }, POLL_MS);
    setInterval(() => liveViews().forEach((v) => { renderHead(v); renderTicker(v); }), 15000);
  }

  document.querySelectorAll('[data-kingdom-live]').forEach(mount);
})();
