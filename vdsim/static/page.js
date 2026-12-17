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
    const st = { loaded: false, ready: false, visible: false };
    row._st = st;
    const restart = () => { vs.forEach(v => { v.currentTime = 0; }); if (st.visible) vs.forEach(v => v.play().catch(() => {})); };
    const load = () => {
      if (st.loaded) return; st.loaded = true;
      let n = 0;
      vs.forEach(v => {
        v.addEventListener('canplaythrough', function once() {
          v.removeEventListener('canplaythrough', once);
          if (++n < vs.length) return;
          st.ready = true;
          const longest = vs.reduce((a, b) => (b.duration > a.duration ? b : a));
          longest.addEventListener('ended', restart);
          vs.forEach(x => { if (x !== longest) x.addEventListener('ended', () => x.pause()); });
          restart();
        });
        v.preload = 'auto'; v.src = V + srcOf(v); v.load();
      });
    };
    new IntersectionObserver(es => es.forEach(e => {
      st.visible = e.isIntersecting;
      if (e.isIntersecting) { load(); if (st.ready) vs.forEach(v => { if (!v.ended) v.play().catch(() => {}); }); }
      else vs.forEach(v => v.pause());
    }), { rootMargin: '300px 0px' }).observe(row);
    // keep the row aligned if one video drifts (e.g. after a stall)
    setInterval(() => {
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
    idle(() => whenNear(document.querySelector('.stage'), () => import('./film.js')));
    whenNear(document.getElementById('try'), () => { const s = document.createElement('script'); s.src = V + 'interactive/sim.js'; document.body.appendChild(s); }, '300px 0px');
  });

  const m = document.getElementById('modal'), mv = m.querySelector('video');
  document.querySelectorAll('main video').forEach(v => v.addEventListener('click', () => {
    if (!v.src) return; mv.src = v.src; mv.currentTime = v.currentTime; m.style.display = 'flex'; mv.play();
  }));
  m.addEventListener('click', e => { if (e.target === m) { m.style.display = 'none'; mv.pause(); mv.removeAttribute('src'); } });
})();
