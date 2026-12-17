// Video rows: show a tiny first-frame poster, load a row only when it comes near the screen,
// and start every video of the row together once all of them can play. The longest video of a
// row is its clock: the others follow it (a shorter clip waits on its last frame) and the whole
// row restarts when it ends, so the compared methods stay aligned in time.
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
    const st = { loaded: false, ready: false, visible: false, held: false, master: null, t0: 0 };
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
    const playAll = () => { if (st.visible && !st.held) vs.forEach(v => { if (!v.ended) v.play().catch(() => {}); }); };
    const restart = () => {
      vs.forEach(v => { v.playbackRate = 1; v.currentTime = 0; });
      if (st.visible && !st.held) vs.forEach(v => v.play().catch(() => {}));
    };
    const begin = () => {
      if (st.ready) return; st.ready = true; hide();
      st.master = vs.reduce((a, b) => (b.duration > a.duration ? b : a));
      st.master.addEventListener('ended', restart);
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
      if (e.isIntersecting) { load(); if (st.ready) playAll(); }
      else vs.forEach(v => v.pause());
    }), { rootMargin: '300px 0px' }).observe(row);
    // follow the clock: small drift is taken up by a slightly faster or slower playback rate
    // (the clips have a single keyframe, so seeking is slow), large drift by a seek
    setInterval(() => {
      row._kick();
      if (!st.ready || !st.visible || st.held) return;
      const m = st.master;
      if (m.ended) { restart(); return; }
      if (m.paused) return;
      const t = m.currentTime;
      vs.forEach(v => {
        if (v === m || !(v.duration > 0) || v.seeking) return;
        if (t >= v.duration - .05) { v.playbackRate = 1; return; }   // shorter clip: holds its last frame
        const e = v.currentTime - t;
        if (v.paused || v.ended || Math.abs(e) > 1) { v.playbackRate = 1; v.currentTime = t; v.play().catch(() => {}); }
        else v.playbackRate = Math.abs(e) < .03 ? 1 : Math.min(1.3, Math.max(.7, 1 - e));
      });
    }, 250);
    // the enlarged view (below) holds the row and hands back the time it stopped at
    row._hold = () => { st.held = true; vs.forEach(v => v.pause()); };
    row._resume = t => {
      if (!st.held) return;
      if (!st.ready) { st.held = false; return; }
      if (t >= st.master.duration - .1) { st.held = false; restart(); return; }
      vs.forEach(v => { v.playbackRate = 1; if (v.duration > 0) v.currentTime = Math.min(t, v.duration); });
      // start the row again only when every video has its frame, so it resumes in step
      Promise.race([
        Promise.all(vs.map(v => (v.seeking ? new Promise(r => v.addEventListener('seeked', r, { once: true })) : 0))),
        new Promise(r => setTimeout(r, 2000)),
      ]).then(() => { st.held = false; playAll(); });
    };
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

  // enlarged view: the row it came from pauses, and continues from the same moment when it closes
  const m = document.getElementById('modal'), mv = m.querySelector('video');
  mv.loop = true;
  const mstat = document.createElement('p'); mstat.className = 'vstat'; mstat.hidden = true; mstat.textContent = 'Loading'; m.appendChild(mstat);
  mv.addEventListener('waiting', () => { mstat.hidden = false; });
  ['playing', 'canplay', 'pause'].forEach(ev => mv.addEventListener(ev, () => { mstat.hidden = true; }));
  let from = null;
  document.querySelectorAll('main video').forEach(v => v.addEventListener('click', () => {
    if (!v.getAttribute('src')) return;
    from = v.closest('.vrow.sync'); if (from && from._hold) from._hold();
    mv.src = v.currentSrc || v.src; mv.currentTime = v.ended ? 0 : v.currentTime; m.style.display = 'flex'; mv.play().catch(() => {});
  }));
  const close = () => {
    if (m.style.display !== 'flex') return;
    const t = mv.currentTime; m.style.display = 'none'; mstat.hidden = true;
    mv.pause(); mv.removeAttribute('src'); mv.load();
    if (from && from._resume) from._resume(t); from = null;
  };
  m.addEventListener('click', e => { if (e.target === m) close(); });
  addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
})();
