// Build the video grids and keep each row in sync.
(function () {
  const V = 'static/';
  const demos = document.getElementById('demos');
  for (let i = 1; i <= 5; i++) {
    const r = document.createElement('div');
    r.className = 'vrow demo sync';
    for (let j = 0; j <= 4; j++) r.insertAdjacentHTML('beforeend', `<video src="${V}demo/${i}-${j}.mp4"></video>`);
    demos.appendChild(r);
  }
  const more = document.getElementById('more');
  for (let i = 1; i <= 9; i++) {
    const r = document.createElement('div');
    r.className = 'vrow c5 sync';
    for (const k of ['guide', 'jelly', 'ply', 'mesh', 'fix']) r.insertAdjacentHTML('beforeend', `<video src="${V}comparison/${i}/${k}.mp4"></video>`);
    more.appendChild(r);
  }

  // Fig. 4 videos have their white background replaced by the page colour (one file per theme)
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const setTheme = () => document.querySelectorAll('video[data-k]').forEach(v => {
    const t = v.currentTime, src = `${V}fig4/${v.dataset.k}_${dark.matches ? 'dark' : 'light'}.mp4`;
    if (!v.src.endsWith(src)) { v.src = src; if (t) { v.currentTime = t; v.play().catch(() => {}); } }
  });
  setTheme(); dark.addEventListener('change', setTheme);

  document.querySelectorAll('.vrow.sync').forEach(row => {
    const vs = [...row.querySelectorAll('video')];
    vs.forEach(v => { v.muted = true; v.playsInline = true; v.preload = 'metadata'; });
    let ready = 0, longest = null, started = false;
    const go = () => vs.forEach(v => { v.currentTime = 0; v.play().catch(() => {}); });
    vs.forEach(v => v.addEventListener('loadedmetadata', () => {
      if (++ready < vs.length) return;
      longest = vs.reduce((a, b) => (b.duration > a.duration ? b : a));
      longest.addEventListener('ended', go);
    }));
    // only play rows that are on screen
    new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) { vs.forEach(v => (v.preload = 'auto')); if (!started) { started = true; go(); } else vs.forEach(v => v.play().catch(() => {})); }
      else vs.forEach(v => v.pause());
    }), { rootMargin: '200px' }).observe(row);
  });

  const m = document.getElementById('modal'), mv = m.querySelector('video');
  document.querySelectorAll('main video').forEach(v => v.addEventListener('click', () => {
    mv.src = v.src; mv.currentTime = v.currentTime; m.style.display = 'flex'; mv.play();
  }));
  m.addEventListener('click', e => { if (e.target === m) { m.style.display = 'none'; mv.pause(); mv.removeAttribute('src'); } });
})();
