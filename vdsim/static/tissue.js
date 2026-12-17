// The reconstructed "pulling" tissue (3D Gaussians + estimated parameters), shared by the overview
// film and the interactive demo. Fetched and decoded once; ~0.8 MB over the wire.
// tissue.bin holds byte planes (see meta.json "format"): 16-bit positions in the MPM domain,
// log-quantized Gaussian scales, int8 rotations, opacity, colour, and the estimated E, nu, eta.
(function () {
  const base = 'static/interactive/';
  const listeners = new Set();
  let promise = null;

  function decode(meta, buf) {
    const N = meta.n, u = new Uint8Array(buf), s = new Int8Array(buf);
    let o = 0; const plane = () => { const a = o; o += N; return a; };
    const xl = [plane(), plane(), plane()], xh = [plane(), plane(), plane()], sc = [plane(), plane(), plane()];
    const qq = [plane(), plane(), plane(), plane()], op = plane(), rgb = [plane(), plane(), plane()];
    const pE = plane(), pNu = plane(), pEta = plane();
    const [lo, hi] = meta.box, L = meta.log_scale, LE = meta.log_E, NU = meta.nu, LH = meta.log_eta;
    // P: x y z mu lambda eta surface E   G: cov xx xy xz yy yz zz, opacity   COLS: rgb
    const P = new Float32Array(N * 8), G = new Float32Array(N * 8), COLS = new Uint8Array(N * 3);
    for (let i = 0; i < N; i++) {
      for (let k = 0; k < 3; k++) P[i * 8 + k] = lo[k] + (u[xl[k] + i] | (u[xh[k] + i] << 8)) / 65535 * (hi[k] - lo[k]);
      const E = Math.exp(LE[0] + u[pE + i] / 255 * (LE[1] - LE[0])), nu = NU[0] + u[pNu + i] / 255 * (NU[1] - NU[0]);
      P[i * 8 + 3] = E / (2 * (1 + nu)); P[i * 8 + 4] = E * nu / ((1 + nu) * (1 - 2 * nu));
      P[i * 8 + 5] = Math.exp(LH[0] + u[pEta + i] / 255 * (LH[1] - LH[0])); P[i * 8 + 6] = i < meta.n_surface ? 1 : 0; P[i * 8 + 7] = E;
      let x = s[qq[0] + i], y = s[qq[1] + i], z = s[qq[2] + i], w = s[qq[3] + i];
      const n = Math.hypot(x, y, z, w) || 1; x /= n; y /= n; z /= n; w /= n;
      const R = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
        2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
        2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
      const s0 = Math.exp(2 * (L[0] + u[sc[0] + i] / 255 * (L[1] - L[0]))), s1 = Math.exp(2 * (L[0] + u[sc[1] + i] / 255 * (L[1] - L[0]))), s2 = Math.exp(2 * (L[0] + u[sc[2] + i] / 255 * (L[1] - L[0])));
      const c = (a, b) => R[a * 3] * s0 * R[b * 3] + R[a * 3 + 1] * s1 * R[b * 3 + 1] + R[a * 3 + 2] * s2 * R[b * 3 + 2];
      const g = i * 8; G[g] = c(0, 0); G[g + 1] = c(0, 1); G[g + 2] = c(0, 2); G[g + 3] = c(1, 1); G[g + 4] = c(1, 2); G[g + 5] = c(2, 2); G[g + 6] = u[op + i] / 255;
      COLS[i * 3] = u[rgb[0] + i]; COLS[i * 3 + 1] = u[rgb[1] + i]; COLS[i * 3 + 2] = u[rgb[2] + i];
    }
    return { meta, P, G, COLS };
  }

  async function fetchBytes(url, total) {
    const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    if (!r.body) return r.arrayBuffer();
    const rd = r.body.getReader(), parts = []; let n = 0;
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      parts.push(value); n += value.length; listeners.forEach(f => f(Math.min(.99, n / total)));
    }
    const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out.buffer;
  }

  // window.vdsimTissue(onProgress?) -> Promise<{ meta, P, G, COLS }>
  window.vdsimTissue = onProgress => {
    if (onProgress) listeners.add(onProgress);
    return promise || (promise = (async () => {
      const meta = await fetch(base + 'meta.json').then(r => { if (!r.ok) throw new Error(`meta.json: HTTP ${r.status}`); return r.json(); });
      const buf = await fetchBytes(base + 'tissue.bin', meta.n * 20);
      return decode(meta, buf);
    })().catch(e => { promise = null; throw e; }));
  };
})();
