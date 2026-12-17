// Video rows: show a tiny first-frame poster, load a row only when it comes near the screen,
// and start every video of the row together once all of them can play. The row restarts
// together when its longest video ends, so the compared methods stay aligned in time.
(function () {
  const V = 'static/';
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const srcOf = v => v.dataset.k ? `fig4/${v.dataset.k}_${dark.matches ? 'dark' : 'light'}.mp4` : v.dataset.src;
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
      v.poster = posterOf(srcOf(v));
    });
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
  dark.addEventListener('change', () => document.querySelectorAll('video[data-k]').forEach(v => {
    if (!v.src) return; const t = v.currentTime; v.src = V + srcOf(v); v.currentTime = t; v.play().catch(() => {});
  }));

  const m = document.getElementById('modal'), mv = m.querySelector('video');
  document.querySelectorAll('main video').forEach(v => v.addEventListener('click', () => {
    if (!v.src) return; mv.src = v.src; mv.currentTime = v.currentTime; m.style.display = 'flex'; mv.play();
  }));
  m.addEventListener('click', e => { if (e.target === m) { m.style.display = 'none'; mv.pause(); mv.removeAttribute('src'); } });
})();
