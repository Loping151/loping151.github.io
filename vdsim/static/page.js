// Video rows: show a tiny first-frame poster, load a row only when it comes near the screen,
// and start every video of the row together once all of them can play. The row restarts
// together when its longest video ends, so the compared methods stay aligned in time.
(function () {
  const V = 'static/';
  const ABS = new URL('static/', location.href).href;
  const root = document.documentElement, media = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (root.getAttribute('data-theme') || (media.matches ? 'dark' : 'light')) === 'dark';
  const srcOf = v => v.dataset.k ? `fig4/${v.dataset.k}_${isDark() ? 'dark' : 'light'}.mp4` : v.dataset.src;
  const posterOf = s => `${V}poster/${s.replace(/\.mp4$/, '').replace(/\//g, '_')}.jpg`;

  const demos = document.getElementById('demos');
  for (let i = 1; i <= 5; i++)
    demos.insertAdjacentHTML('beforeend', `<div class="vrow demo sync">${[0, 1, 2, 3, 4].map(j => `<video data-src="demo/${i}-${j}.mp4"></video>`).join('')}</div>`);
  const more = document.getElementById('more');
  for (let i = 1; i <= 9; i++)
    more.insertAdjacentHTML('beforeend', `<div class="vrow c5 sync">${['guide', 'jelly', 'ply', 'mesh', 'fix'].map(k => `<video data-src="comparison/${i}/${k}.mp4"></video>`).join('')}</div>`);

  const rows = [...document.querySelectorAll('.vrow.sync')];
  rows.forEach(row => {
    const vs = [...row.querySelectorAll('video')];
    vs.forEach(v => {
      v.muted = true; v.playsInline = true; v.preload = 'none'; v.loop = false;
    });
    // first-frame posters (a few KB each) are fetched a screen ahead of the row
    const pio = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { pio.disconnect(); vs.forEach(v => { v.poster = posterOf(srcOf(v)); }); } }, { rootMargin: '1200px 0px' });
    pio.observe(row);
    const st = { loaded: false, ready: false, visible: false, t0: 0 };
    row._st = st;
    // status pill over the row: shown while the row loads or a video stalls, so it never looks frozen
    const pill = document.createElement('p'); pill.className = 'vstat'; pill.hidden = true; pill.setAttribute('role', 'status'); row.appendChild(pill);
    let pillTimer = 0;
    const show = (text, now) => { clearTimeout(pillTimer); const f = () => { pill.textContent = text; pill.hidden = false; }; now ? f() : (pillTimer = setTimeout(f, 350)); };
    const hide = () => { clearTimeout(pillTimer); pill.hidden = true; };
    const progress = () => {
      if (st.ready) return;
      let f = 0; vs.forEach(v => { const d = v.duration; if (d > 0 && v.buffered.length) f += Math.min(1, v.buffered.end(v.buffered.length - 1) / d); });
      if (!pill.hidden) pill.textContent = `Loading ${Math.round(f / vs.length * 100)}%`;
    };
    const restart = () => { vs.forEach(v => { v.currentTime = 0; }); if (st.visible) vs.forEach(v => v.play().catch(() => {})); };
    const begin = () => {
      if (st.ready) return; st.ready = true; hide();
      const longest = vs.reduce((a, b) => (b.duration > a.duration ? b : a));
      longest.addEventListener('ended', restart);
      vs.forEach(x => { if (x !== longest) x.addEventListener('ended', () => x.pause()); });
      restart();
    };
    const load = () => {
      if (st.loaded) return; st.loaded = true; st.t0 = performance.now();
      show('Loading');
      const through = new Set();
      vs.forEach(v => {
        v.addEventListener('canplaythrough', () => { through.add(v); if (through.size === vs.length) begin(); });
        v.addEventListener('progress', progress);
        v.addEventListener('waiting', () => { if (st.ready && st.visible) show('Buffering'); });
        v.addEventListener('playing', () => { if (st.ready && vs.every(x => x.readyState >= 3 || x.ended)) hide(); });
        v.addEventListener('error', () => { pill.classList.add('err'); show('This video could not be loaded', true); });
        v.preload = 'auto'; v.src = V + srcOf(v); v.load();
      });
    };
    row._kick = () => {   // browsers that do not preload (e.g. iOS): start once every video can play
      if (!st.loaded || st.ready) return;
      const t = performance.now() - st.t0;
      if (t > 2500 && vs.every(v => v.readyState >= 3)) begin();
      else if (t > 2500) vs.forEach(v => { if (v.readyState < 2) v.play().then(() => v.pause()).catch(() => {}); });
    };
    new IntersectionObserver(es => es.forEach(e => {
      st.visible = e.isIntersecting;
      if (e.isIntersecting) { load(); if (st.ready) vs.forEach(v => { if (!v.ended) v.play().catch(() => {}); }); }
      else vs.forEach(v => v.pause());
    }), { rootMargin: '300px 0px' }).observe(row);
    // keep the row aligned if one video drifts (e.g. after a stall)
    setInterval(() => {
      row._kick();
      if (!st.ready || !st.visible) return;
      const t0 = vs[0].currentTime;
      vs.forEach(v => { if (!v.ended && v.duration > t0 && Math.abs(v.currentTime - t0) > .12) v.currentTime = t0; });
    }, 1000);
  });

  // switch the keyed Fig. 4 videos with the colour scheme
  const retheme = () => document.querySelectorAll('video[data-k]').forEach(v => {
    if (v.getAttribute('poster')) v.poster = posterOf(srcOf(v));
    if (!v.getAttribute('src')) return; const t = v.currentTime, playing = !v.paused; v.src = V + srcOf(v); v.currentTime = t; if (playing) v.play().catch(() => {});
  });
  media.addEventListener('change', retheme);

  // Auto / Light / Dark, stored like the personal homepage
  const buttons = document.querySelectorAll('[data-theme-set]');
  const current = () => root.getAttribute('data-theme') || 'auto';
  const render = () => buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeSet === current())));
  buttons.forEach(b => b.addEventListener('click', () => {
    const t = b.dataset.themeSet;
    try { t === 'auto' ? localStorage.removeItem('theme') : localStorage.setItem('theme', t); } catch (e) {}
    t === 'auto' ? root.removeAttribute('data-theme') : root.setAttribute('data-theme', t);
    render(); retheme();
  }));
  render();

  // heavy parts load only when they come near the screen, after the page itself has loaded
  const whenNear = (el, fn, margin = '400px 0px') => {
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); fn(); } }, { rootMargin: margin });
    io.observe(el);
  };
  const afterLoad = fn => (document.readyState === 'complete' ? fn() : addEventListener('load', fn, { once: true }));
  afterLoad(() => {
    const idle = window.requestIdleCallback || (f => setTimeout(f, 200));
    const stage = document.querySelector('.stage');
    idle(() => whenNear(stage, () => import('./film.js').catch(e => {
      console.error(e); const s = stage.querySelector('.film-status');
      if (!stage.classList.contains('nogl')) { stage.classList.add('nogl'); s.textContent = 'The animation could not be loaded. Reloading the page usually helps.'; }
      s.hidden = false;
    })));
    whenNear(document.getElementById('try'), () => { const s = document.createElement('script'); s.src = V + 'interactive/sim.js'; document.body.appendChild(s); }, '300px 0px');
  });

  const m = document.getElementById('modal'), mv = m.querySelector('video');
  const mstat = document.createElement('p'); mstat.className = 'vstat'; mstat.hidden = true; mstat.textContent = 'Loading'; m.appendChild(mstat);
  mv.addEventListener('waiting', () => { mstat.hidden = false; });
  ['playing', 'canplay', 'pause'].forEach(ev => mv.addEventListener(ev, () => { mstat.hidden = true; }));
  document.querySelectorAll('main video').forEach(v => v.addEventListener('click', () => {
    if (!v.src) return; mv.src = v.src; mv.currentTime = v.currentTime; m.style.display = 'flex'; mv.play();
  }));
  m.addEventListener('click', e => { if (e.target === m) { m.style.display = 'none'; mv.pause(); mv.removeAttribute('src'); } });
})();
