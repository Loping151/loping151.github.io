// Front-end overview film: input video -> canonical Gaussians -> thickening ->
// per-particle visco-elastic parameters -> simulation. Illustrative, drawn in real time.
(function () {
  const cv = document.getElementById('film'), ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  const BW = 640, BH = 360;                      // particle buffer (upscaled)
  const buf = document.createElement('canvas'); buf.width = BW; buf.height = BH;
  const bctx = buf.getContext('2d');
  const img = bctx.createImageData(BW, BH), px = img.data, zb = new Float32Array(BW * BH);
  const ACC = '#ff7a52', BLUE = '#3d8bff';

  const vid = n => { const v = document.createElement('video'); v.src = 'static/' + n; v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto'; return v; };
  const vIn = vid('demo/1-0.mp4'), vSim = vid('demo/1-1.mp4'), vD = [vid('demo/1-2.mp4'), vid('demo/1-3.mp4'), vid('demo/1-4.mp4')];

  const CH = [
    { name: 'VDSim', d: 3.0 },
    { name: 'Monocular surgical video', d: 6.0 },
    { name: 'Canonical 3D Gaussians', d: 6.0 },
    { name: 'Depth-guided surface thickening', d: 5.0 },
    { name: 'Per-particle visco-elastic parameters', d: 6.5 },
    { name: 'Differentiable MPM simulation', d: 6.5 },
    { name: 'New interactions', d: 7.0 },
    { name: 'end', d: 3.0 },
  ];
  const T0 = []; let tot = 0; CH.forEach(c => { T0.push(tot); tot += c.d; });

  // ---------- particles sampled from the first input frame ----------
  const GX = 150, GY = 117, LAYERS = 7;
  let P = null;                                  // {x,y,z,r,g,b,e,layer}
  function sample() {
    const c = document.createElement('canvas'); c.width = GX; c.height = GY;
    const g = c.getContext('2d'); g.drawImage(vD[0], 0, 0, GX, GY);   // tool-free frame
    let d; try { d = g.getImageData(0, 0, GX, GY).data; } catch (e) { return false; }
    P = [];
    for (let L = 0; L < LAYERS; L++) for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
      if (L > 0 && (i + j * 3 + L) % 2) continue;
      const k = (j * GX + i) * 4, u = i / (GX - 1) * 2 - 1, v = j / (GY - 1) * 2 - 1;
      const lum = (d[k] + d[k + 1] + d[k + 2]) / 765;
      const z = 0.35 * (u * u + v * v) - 0.25 * lum + 0.12 * Math.sin(u * 3 + v * 2);
      const e = 0.5 + 0.5 * Math.sin(u * 2.3 + 1.1) * Math.cos(v * 1.7 - 0.4) * (0.6 + 0.4 * Math.sin(u * 6 + v * 5));
      const dk = 1 - L * 0.07;
      P.push({ x: u * 1.28, y: v * 1.0, z, r: d[k] * dk, g: d[k + 1] * dk, b: d[k + 2] * dk, e, L,
        jx: (Math.random() - .5) * .01, jy: (Math.random() - .5) * .01, s: Math.random() });
    }
    return true;
  }
  const heat = e => { // perceptual-ish ramp: deep blue -> teal -> yellow -> orange
    const s = [[40, 60, 160], [40, 170, 170], [240, 220, 90], [255, 110, 60]];
    const t = Math.min(.999, Math.max(0, e)) * 3, i = t | 0, f = t - i;
    return s[i].map((a, n) => a + (s[i + 1][n] - a) * f);
  };

  // ---------- drawing helpers ----------
  function sub(base, idx, x, y, size = 30) {
    ctx.save(); ctx.font = `italic ${size}px Georgia,serif`; ctx.fillStyle = ctx.fillStyle || '#f5efe6';
    ctx.fillText(base, x, y); const w = ctx.measureText(base).width;
    ctx.font = `italic ${Math.round(size * .6)}px Georgia,serif`; ctx.fillText(idx, x + w + 1, y + size * .22); ctx.restore();
  }
  const ease = t => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);
  const lerp = (a, b, t) => a + (b - a) * t;
  function caption(t, a, b) {
    ctx.save(); ctx.globalAlpha = Math.min(1, t * 2);
    ctx.font = '600 15px system-ui,sans-serif'; ctx.fillStyle = ACC; ctx.fillText(a, 56, H - 92);
    ctx.font = '500 34px Georgia,serif'; ctx.fillStyle = '#f5efe6'; ctx.fillText(b, 56, H - 52);
    ctx.restore();
  }
  function frameVideo(v, x, y, w, h, r = 10) {
    ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.clip();
    if (v.readyState >= 2) ctx.drawImage(v, x, y, w, h); else { ctx.fillStyle = '#111'; ctx.fillRect(x, y, w, h); }
    ctx.restore();
  }
  function arrow(x0, y0, x1, y1, col = BLUE, w = 5) {
    const a = Math.atan2(y1 - y0, x1 - x0);
    ctx.save(); ctx.strokeStyle = ctx.fillStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 - Math.cos(a) * 10, y1 - Math.sin(a) * 10); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - 18 * Math.cos(a - .45), y1 - 18 * Math.sin(a - .45));
    ctx.lineTo(x1 - 18 * Math.cos(a + .45), y1 - 18 * Math.sin(a + .45)); ctx.fill(); ctx.restore();
  }
  function spring(x, y, s, t) { // spring + dashpot (Maxwell / Kelvin glyph)
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s); ctx.lineWidth = 2.2; ctx.lineCap = 'round';
    const st = 1 + 0.15 * Math.sin(t * 6);
    ctx.strokeStyle = '#f4f0e9'; ctx.beginPath(); ctx.moveTo(-40, 0); ctx.lineTo(-30, 0); ctx.moveTo(30 * st, 0); ctx.lineTo(40 * st, 0); ctx.stroke();
    ctx.strokeStyle = '#ffb02e'; ctx.beginPath(); ctx.moveTo(-30, -9);
    for (let k = 0; k <= 8; k++) ctx.lineTo(-24 + k * 6.5 * st, -9 + (k % 2 ? -7 : 7)); ctx.lineTo(30 * st, -9); ctx.stroke();
    ctx.strokeStyle = '#7ed957'; ctx.beginPath(); ctx.moveTo(-30, 9); ctx.lineTo(-6, 9); ctx.moveTo(-6, 2); ctx.lineTo(-6, 16);
    ctx.moveTo(-14, 2); ctx.lineTo(12 * st, 2); ctx.moveTo(-14, 16); ctx.lineTo(12 * st, 16); ctx.moveTo(-6 + 10 * (st - 1), 9); ctx.lineTo(30 * st, 9); ctx.stroke();
    ctx.strokeStyle = '#f4f0e9'; ctx.beginPath(); ctx.moveTo(-30, -9); ctx.lineTo(-30, 9); ctx.moveTo(30 * st, -9); ctx.lineTo(30 * st, 9); ctx.stroke();
    ctx.restore();
  }

  // ---------- particle renderer (z-buffered splats into a small buffer) ----------
  // mode: colour mix 0 = rgb, 1 = heat; disp(p) -> [dx,dy,dz]
  function renderParticles({ yaw = 0, pitch = 0, zoom = 1, flat = 0, layers = 1, heatMix = 0, disp = null, alpha = 1, cx = 0, cy = 0 }) {
    px.fill(0); zb.fill(1e9);
    const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const F = 300 * zoom;
    for (const p of P) {
      if (p.L >= layers) continue;
      if (p.L > 0 && p.L > layers - 1 + 1e-6) continue;
      let x = p.x + p.jx * (1 - flat), y = p.y + p.jy * (1 - flat), z = p.z * (1 - flat) + p.L * 0.07 * (1 - flat);
      if (p.L > 0) { const f = Math.min(1, layers - p.L); z = p.z * (1 - flat) + p.L * 0.07 * f; }
      if (disp) { const d = disp(p, x, y); x += d[0]; y += d[1]; z += d[2]; }
      const x1 = x * cyw + z * syw, z1 = -x * syw + z * cyw;
      const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp + 3.2;
      const sx = (BW / 2 + cx + x1 * F / z2 * 3.2 / 2.6) | 0, sy = (BH / 2 + cy + y2 * F / z2 * 3.2 / 2.6) | 0;
      let r = p.r, g = p.g, b = p.b;
      if (heatMix > 0) { const h = heat(p.e); r = lerp(r, h[0], heatMix); g = lerp(g, h[1], heatMix); b = lerp(b, h[2], heatMix); }
      const R = 2;
      for (let dy = 0; dy <= R; dy++) for (let dx = 0; dx <= R; dx++) {
        const X = sx + dx, Y = sy + dy; if (X < 0 || Y < 0 || X >= BW || Y >= BH) continue;
        const k = Y * BW + X; if (z2 >= zb[k]) continue; zb[k] = z2;
        px[k * 4] = r; px[k * 4 + 1] = g; px[k * 4 + 2] = b; px[k * 4 + 3] = 255 * alpha;
      }
    }
    bctx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.drawImage(buf, 0, 0, W, H);
  }

  function bg() { const g = ctx.createRadialGradient(W / 2, H / 2, 60, W / 2, H / 2, W * .7); g.addColorStop(0, '#1d1715'); g.addColorStop(1, '#060505'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }
  function grid(a) { ctx.save(); ctx.globalAlpha = a * .25; ctx.strokeStyle = '#5a4a40'; ctx.lineWidth = 1; for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); } for (let y = 0; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); } ctx.restore(); }

  // tracked contact-point trajectory (illustrative, normalised image coords)
  const traj = t => [0.52 + 0.05 * Math.sin(t * 2.2) - 0.04 * t, 0.62 - 0.22 * ease(t / 1.2) + 0.02 * Math.sin(t * 5)];

  // ---------- scenes ----------
  const scenes = [
    (t, d) => { // title
      bg(); ctx.save(); ctx.globalAlpha = .35; ctx.filter = 'blur(6px)'; frameVideo(vIn, -40, -40, W + 80, H + 80, 0); ctx.restore();
      ctx.fillStyle = '#000a'; ctx.fillRect(0, 0, W, H);
      const a = ease(t / 0.8) * (1 - ease((t - d + .5) / .5));
      ctx.save(); ctx.globalAlpha = a; ctx.textAlign = 'center';
      ctx.font = '600 120px Georgia,serif'; ctx.fillStyle = '#f5efe6'; ctx.fillText('VDSim', W / 2, H / 2 + 10);
      ctx.font = '400 26px Georgia,serif'; ctx.fillStyle = '#d6cdbf'; ctx.fillText('Tissue deformation simulation from a monocular surgical video', W / 2, H / 2 + 64);
      ctx.font = '600 15px system-ui,sans-serif'; ctx.fillStyle = ACC; ctx.fillText('IEEE TMI 2026', W / 2, H / 2 - 100);
      ctx.restore();
    },
    (t, d) => { // input + trajectory
      bg(); const w = 640, h = 500, x = (W - w) / 2 - 170, y = (H - h) / 2 - 30;
      frameVideo(vIn, x, y, w, h);
      // tracked point + trail
      ctx.save(); ctx.strokeStyle = '#e63946'; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.beginPath();
      const tt = Math.min(t, d - .5);
      for (let s = 0; s <= tt; s += 0.04) { const q = traj(s); s === 0 ? ctx.moveTo(x + q[0] * w, y + q[1] * h) : ctx.lineTo(x + q[0] * w, y + q[1] * h); }
      ctx.stroke(); const q = traj(tt);
      ctx.fillStyle = BLUE; ctx.beginPath(); ctx.arc(x + q[0] * w, y + q[1] * h, 9, 0, 7); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x + q[0] * w, y + q[1] * h, 14 + 4 * Math.sin(t * 8), 0, 7); ctx.stroke();
      ctx.restore();
      // side panel: 3D trajectory plot
      const px0 = x + w + 50, py0 = y + 40, pw = 280, ph = 300;
      ctx.save(); ctx.globalAlpha = ease((t - .6) / .6);
      ctx.strokeStyle = '#4a3f38'; ctx.lineWidth = 1; ctx.strokeRect(px0, py0, pw, ph);
      ctx.font = '600 13px system-ui,sans-serif'; ctx.fillStyle = '#9b9287'; ctx.fillText('contact point  (x, y, z)', px0 + 12, py0 + 22);
      ['x', 'y', 'z'].forEach((n, k) => {
        ctx.strokeStyle = ['#e63946', '#7ed957', BLUE][k]; ctx.lineWidth = 2; ctx.beginPath();
        for (let s = 0; s <= tt; s += .05) { const q = traj(s), val = [q[0], q[1], .5 + .2 * Math.sin(s * 1.3 + k)][k];
          const X = px0 + 16 + s / (d - .5) * (pw - 32), Y = py0 + 60 + k * 80 + (val - .5) * 120; s === 0 ? ctx.moveTo(X, Y) : ctx.lineTo(X, Y); }
        ctx.stroke(); ctx.fillStyle = '#9b9287'; ctx.fillText(n, px0 + pw - 18, py0 + 64 + k * 80);
      });
      ctx.restore();
      caption(t, '01  INPUT', 'A monocular video and the tracked instrument trajectory');
    },
    (t, d) => { // canonical gaussians
      bg(); grid(ease(t)); if (!P && !sample()) return;
      const k = ease(t / 2.2);
      renderParticles({ flat: 1 - k, yaw: lerp(0, -.55, ease((t - 1) / 4)) + .05 * Math.sin(t), pitch: lerp(0, .35, ease((t - 1) / 4)), zoom: lerp(1.15, .95, k) });
      ctx.save(); ctx.globalAlpha = ease((t - 1.5) / .6); ctx.font = 'italic 30px Georgia,serif'; ctx.fillStyle = '#f5efe6';
      sub('ℒ', 'traj', W - 260, 90); sub('ℒ', 'geo', W - 140, 90);
      ctx.font = '500 13px system-ui,sans-serif'; ctx.fillStyle = '#9b9287'; ctx.fillText('multi-stage optimization', W - 260, 116); ctx.restore();
      caption(t, '02  ENVIRONMENT', 'A geometrically consistent canonical scene');
    },
    (t, d) => { // thickening
      bg(); grid(1); if (!P) return;
      const L = 1 + (LAYERS - 1) * ease((t - .4) / 3.2);
      renderParticles({ layers: L, yaw: -.55 - .5 * ease(t / d), pitch: .35 + .25 * ease(t / d), zoom: .95 });
      const n = Math.round(GX * GY * (1 + (L - 1) / 2));
      ctx.save(); ctx.font = '600 13px system-ui,sans-serif'; ctx.fillStyle = '#9b9287'; ctx.fillText('particles', W - 220, 80);
      ctx.font = '500 40px Georgia,serif'; ctx.fillStyle = '#f5efe6'; ctx.fillText(n.toLocaleString('en-US'), W - 220, 124); ctx.restore();
      caption(t, '03  THICKENING', 'From a thin surface to a volume that MPM can simulate');
    },
    (t, d) => { // parameters
      bg(); grid(1); if (!P) return;
      const hm = ease((t - .3) / 1.5);
      const yaw = -1.05 + .3 * ease(t / d), pitch = .6 - .3 * ease(t / d);
      renderParticles({ layers: LAYERS, heatMix: hm, yaw, pitch, zoom: .95, cx: -20 });
      // glyphs
      ctx.save(); ctx.globalAlpha = ease((t - 1.2) / .6);
      spring(W * .30, H * .35, 1.2, t); spring(W * .45, H * .58, 1.0, t + 1); spring(W * .22, H * .62, .9, t + 2); ctx.restore();
      // legend + parameter bars
      const x0 = W - 330, y0 = 70; ctx.save(); ctx.globalAlpha = ease((t - .8) / .6);
      ctx.font = '600 13px system-ui,sans-serif'; ctx.fillStyle = '#9b9287'; ctx.fillText('estimated for every particle', x0, y0);
      const names = [['E', 'Young’s modulus'], ['ν', 'Poisson’s ratio'], ['η_v', 'viscosity'], ['γ_v', 'relaxation']];
      names.forEach(([s, n], k) => {
        const y = y0 + 40 + k * 62; ctx.fillStyle = '#f5efe6'; sub(s[0], s.slice(2), x0, y + 10, 26);
        ctx.font = '500 12px system-ui,sans-serif'; ctx.fillStyle = '#9b9287'; ctx.fillText(n, x0 + 60, y - 8);
        const gr = ctx.createLinearGradient(x0 + 60, 0, x0 + 300, 0); [0, .33, .66, 1].forEach(q => { const c = heat(q); gr.addColorStop(q, `rgb(${c})`); });
        ctx.fillStyle = '#2a2420'; ctx.fillRect(x0 + 60, y, 240, 8); ctx.fillStyle = gr; ctx.fillRect(x0 + 60, y, 240 * ease((t - .8 - k * .25) / 1.4), 8);
      });
      // loss curve
      const ly = y0 + 300; ctx.strokeStyle = '#4a3f38'; ctx.strokeRect(x0, ly, 300, 90); ctx.fillStyle = '#9b9287'; ctx.fillText('loss  ℒᵥ + ℒₜᵥ', x0 + 8, ly + 16);
      ctx.strokeStyle = ACC; ctx.lineWidth = 2; ctx.beginPath(); const m = ease((t - 1) / (d - 1.5));
      for (let s = 0; s <= m; s += .01) { const X = x0 + 8 + s * 284, Y = ly + 22 + 60 * (1 - Math.exp(-4 * s)) + 3 * Math.sin(s * 40) * (1 - s); s === 0 ? ctx.moveTo(X, Y) : ctx.lineTo(X, Y); }
      ctx.stroke(); ctx.restore();
      caption(t, '04  PARAMETER ESTIMATION', 'Visco-elastic parameters fitted to the video by differentiable MPM');
    },
    (t, d) => { // simulate (particles) -> real reproduction
      bg(); grid(1); if (!P) return;
      const grab = [0.05, 0.15], pull = ease(Math.min(t, 3.2) / 2.2) * (1 - .25 * ease((t - 3.2) / 1.2));
      const tt = Math.max(0, t - 2.2), wob = Math.exp(-tt * 1.6) * Math.sin(tt * 9) * .12 * (t > 2.2);
      const disp = p => {
        const dx = p.x - grab[0], dy = p.y - grab[1], r2 = dx * dx + dy * dy;
        const soft = 1.4 - p.e;                               // softer particles follow more
        const w = Math.exp(-r2 / (.18 * soft)) * (pull + wob);
        return [0.15 * w, -0.55 * w, -0.35 * w];
      };
      const fade = ease((t - 4.2) / 1.0);
      ctx.save(); ctx.globalAlpha = 1 - fade;
      renderParticles({ layers: LAYERS, heatMix: .55 * (1 - ease(t / 1.5)), yaw: -.75, pitch: .3, zoom: 1, disp });
      ctx.restore();
      if (fade > 0) { ctx.save(); ctx.globalAlpha = fade; const w = 640, h = 500; frameVideo(vSim, (W - w) / 2, (H - h) / 2 - 30, w, h); ctx.restore(); }
      
      caption(t, '05  SIMULATION', 'The same pull, now driven by physics');
    },
    (t, d) => { // new interactions
      bg(); const w = 380, h = 297, gap = 20, x0 = (W - 3 * w - 2 * gap) / 2, y = 150;
      const arrows = [[.55, .45, .75, .30], [.5, .6, .55, .85], [.6, .4, .85, .42]];
      vD.forEach((v, k) => {
        const a = ease((t - k * .35) / .6); ctx.save(); ctx.globalAlpha = a; ctx.translate(0, 30 * (1 - a));
        const x = x0 + k * (w + gap); frameVideo(v, x, y, w, h);
        ctx.restore();
      });
      caption(t, '06  NEW INTERACTIONS', 'Drag the tissue anywhere — it answers with its own material');
    },
    (t, d) => { // end card
      bg(); ctx.save(); ctx.globalAlpha = ease(t / .6); ctx.textAlign = 'center';
      ctx.font = '600 90px Georgia,serif'; ctx.fillStyle = '#f5efe6'; ctx.fillText('VDSim', W / 2, H / 2);
      ctx.font = '400 22px Georgia,serif'; ctx.fillStyle = '#c9c1b4'; ctx.fillText('Kailing Wang · Chen Yang · Keyang Zhao · Xiaokang Yang · Wei Shen', W / 2, H / 2 + 52);
      ctx.font = '600 15px system-ui,sans-serif'; ctx.fillStyle = ACC; ctx.fillText('IEEE Transactions on Medical Imaging 2026', W / 2, H / 2 + 90); ctx.restore();
    },
  ];

  // ---------- timeline ----------
  const chapEl = document.getElementById('fchapters'), bars = [];
  CH.forEach((c, i) => { const s = document.createElement('span'); s.title = c.name; s.style.flex = c.d; s.innerHTML = '<i></i>'; s.onclick = () => seek(T0[i]); chapEl.appendChild(s); bars.push(s.firstChild); });
  let clock = 0, last = performance.now(), playing = true, cur = -1;
  const allV = [vIn, vSim, ...vD];
  function seek(t) { clock = t; cur = -1; }
  function onChapter(i) {
    if (i === 1 || i === 0) { vIn.currentTime = 0; vIn.play().catch(() => {}); }
    if (i === 5) { vSim.currentTime = 0; vSim.play().catch(() => {}); }
    if (i === 6) vD.forEach(v => { v.currentTime = 0; v.play().catch(() => {}); });
  }
  function tick(now) {
    const dt = Math.max(0, Math.min(.1, (now - last) / 1000)); last = now;
    if (playing) clock = (clock + dt) % tot;
    let i = CH.length - 1; while (T0[i] > clock) i--;
    if (i !== cur) { cur = i; onChapter(i); }
    const t = clock - T0[i];
    ctx.save(); scenes[i](t, CH[i].d); ctx.restore();
    // cross-fade from black at chapter edges
    const e = Math.min(t, CH[i].d - t); if (e < .25) { ctx.fillStyle = `rgba(0,0,0,${1 - e / .25})`; ctx.fillRect(0, 0, W, H); }
    bars.forEach((b, k) => b.style.width = (k < i ? 100 : k > i ? 0 : 100 * t / CH[i].d) + '%');
    if (recDone && clock < prevClock) recDone();
    prevClock = clock;
    requestAnimationFrame(tick);
  }
  let prevClock = 0, recDone = null;
  const play = document.getElementById('fplay');
  play.onclick = () => { playing = !playing; play.textContent = playing ? '❚❚' : '▶'; allV.forEach(v => playing ? v.play().catch(() => {}) : v.pause()); };
  // record one full loop to WebM
  const rec = document.getElementById('frec');
  rec.onclick = () => {
    if (recDone || !window.MediaRecorder) return;
    const mr = new MediaRecorder(cv.captureStream(30), { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm', videoBitsPerSecond: 8e6 });
    const chunks = []; mr.ondataavailable = e => chunks.push(e.data);
    mr.onstop = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' })); a.download = 'vdsim_overview.webm'; a.click(); };
    rec.classList.add('on'); rec.textContent = 'REC ●'; playing = true; seek(0); prevClock = 0; mr.start();
    recDone = () => { mr.stop(); recDone = null; rec.classList.remove('on'); rec.textContent = 'REC'; };
  };
  // pause when off-screen
  new IntersectionObserver(es => es.forEach(e => { if (!recDone) { playing = e.isIntersecting; allV.forEach(v => playing ? v.play().catch(() => {}) : v.pause()); } })).observe(cv);
  vIn.addEventListener('loadeddata', () => { if (!P) sample(); });
  vD[0].addEventListener('loadeddata', () => { P = null; sample(); });
  requestAnimationFrame(tick);
})();
