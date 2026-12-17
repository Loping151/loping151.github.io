// Interactive MLS-MPM in WebGL2 with the per-particle parameters estimated for the pulling clip.
// Constitutive model as in the paper code: fixed-corotated elasticity (mu, lambda from E, nu)
// plus the viscous Kirchhoff stress J * eta * sym(grad v). Fixed borders are the cuboid boundary
// conditions of the experiment config. Only the front (reconstructed) surface can be grabbed.
(function () {
  let cv = document.getElementById('sim');
  const box = cv.parentElement, msg = document.getElementById('sim-msg');
  const hint = box.querySelector('.sim-hint'), legend = box.querySelector('.sim-legend');
  const qs = new URLSearchParams(location.search);
  const say = (text, action, label = 'Try again') => {
    msg.textContent = ''; const p = document.createElement('span'); p.textContent = text; msg.appendChild(p);
    if (action) { const b = document.createElement('button'); b.className = 'btn small'; b.textContent = label; b.onclick = action; msg.appendChild(b); }
    msg.hidden = false;
  };
  const freshCanvas = () => { const c = cv.cloneNode(false); cv.replaceWith(c); cv = c; };

  // ---------- data (fetched once, with progress) ----------
  const base = 'static/interactive/';
  let data = null;
  async function load() {
    const names = ['meta.json', 'particles.f32', 'colors.u8', 'gauss.f32'];
    say('Loading the tissue model…');
    const rs = await Promise.all(names.map(n => fetch(base + n).then(r => { if (!r.ok) throw new Error(`${n}: HTTP ${r.status}`); return r; })));
    const tot = rs.reduce((s, r) => s + (+r.headers.get('content-length') || 0), 0);
    let got = 0;
    const bufs = await Promise.all(rs.map(async r => {
      if (!r.body || !tot) return r.arrayBuffer();
      const rd = r.body.getReader(), parts = []; let n = 0;
      for (;;) {
        const { done, value } = await rd.read(); if (done) break;
        parts.push(value); n += value.length; got += value.length;
        say(`Loading the tissue model… ${Math.min(99, Math.round(got / tot * 100))}%`);
      }
      const u = new Uint8Array(n); let o = 0; for (const p of parts) { u.set(p, o); o += p.length; } return u.buffer;
    }));
    data = { meta: JSON.parse(new TextDecoder().decode(bufs[0])), P: new Float32Array(bufs[1]), COLS: new Uint8Array(bufs[2]), G: new Float32Array(bufs[3]) };
  }

  // ---------- one GL session (re-run after a lost context) ----------
  let session = 0;
  function start() {
    const my = ++session;
    let why = '';
    cv.addEventListener('webglcontextcreationerror', e => { why = e.statusMessage || ''; }, { once: true });
    const gl = cv.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) {
      const retry = () => { freshCanvas(); start(); };
      return say('This browser did not give the page a WebGL 2 context. Usually hardware acceleration is turned off, ' +
        'or the browser switched WebGL off after a graphics driver reset; restarting the browser brings it back.' + (why ? ` (${why})` : ''), retry);
    }
    if (!gl.getExtension('EXT_color_buffer_float') || !gl.getExtension('EXT_float_blend'))
      return say('This GPU or browser cannot blend into float textures (EXT_color_buffer_float, EXT_float_blend), which the simulation needs.');
    cv.addEventListener('webglcontextlost', e => {
      e.preventDefault(); if (session === my) session++;
      say('The graphics context was lost (the GPU was reset or ran out of memory). It usually comes back by itself.', () => { freshCanvas(); start(); }, 'Restart');
    }, { once: true });
    cv.addEventListener('webglcontextrestored', () => { msg.hidden = true; start(); }, { once: true });

    const { meta, P: P0, COLS, G } = data;
    const N = meta.n, T = 256, ROWS = Math.ceil(N / T);            // particle textures T x T
    const NG = meta.grid, DX = 2 / NG, TILES = 8, GT = NG * TILES;   // grid tiled in a GT x GT texture
    const MASS = meta.density * meta.vol, VOL = meta.vol;
    const DT = +(qs.get('dt') || 8e-4);
    const RATE = 1200 * 4e-4 / DT;                                   // substeps per wall-clock second
    let maxSteps = +(qs.get('steps') || 40);

    // ---------- GL helpers ----------
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = (vs, fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
      const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
      for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name.replace('[0]', '')] = gl.getUniformLocation(p, a.name); }
      return { p, u }; };
    const tex = (w, h, d, fmt = gl.RGBA32F) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, gl.RGBA, fmt === gl.RGBA8 ? gl.UNSIGNED_BYTE : gl.FLOAT, d);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE); return t; };
    const put = (t, d) => { gl.bindTexture(gl.TEXTURE_2D, t); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, T, T, gl.RGBA, gl.FLOAT, d); };
    const fbo = texs => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
      gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); return f; };
    const bindTex = (pr, list) => list.forEach(([name, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(pr.u[name], i); });

    // ---------- particle data ----------
    const arr = () => new Float32Array(T * T * 4);
    const P = P0.slice();
    const X0 = arr(), PAR = arr(), F0 = arr(), F1 = arr(), F2 = arr(), COL = new Uint8Array(T * T * 4), ZERO = arr();
    // Time scaling for interaction: the estimated E is kept relative between particles but scaled up
    // (and nu capped) so that the tissue responds at hand speed; eta is scaled by the same time factor.
    const KS = meta.stiffness_scale, KV = meta.viscosity_scale, NU_MAX = meta.nu_max;
    const bounds = [1e9, 1e9, -1e9, -1e9];
    for (let i = 0; i < N; i++) {
      { const E = P[i * 8 + 7] * KS, mu0 = P[i * 8 + 3], nu = Math.min(NU_MAX, E / KS / (2 * mu0) - 1);
        P[i * 8 + 3] = E / (2 * (1 + nu)); P[i * 8 + 4] = E * nu / ((1 + nu) * (1 - 2 * nu)); P[i * 8 + 5] *= KV; }
      X0.set([P[i * 8], P[i * 8 + 1], P[i * 8 + 2], P[i * 8 + 6]], i * 4);          // xyz, surface flag
      PAR.set([P[i * 8 + 3], P[i * 8 + 4], P[i * 8 + 5], P[i * 8 + 7]], i * 4);     // mu, lambda, eta, E
      F0[i * 4] = 1; F1[i * 4 + 1] = 1; F2[i * 4 + 2] = 1;
      COL.set([COLS[i * 3], COLS[i * 3 + 1], COLS[i * 3 + 2], 255], i * 4);
      if (P[i * 8 + 6] > .5) { bounds[0] = Math.min(bounds[0], P[i * 8]); bounds[1] = Math.min(bounds[1], P[i * 8 + 1]); bounds[2] = Math.max(bounds[2], P[i * 8]); bounds[3] = Math.max(bounds[3], P[i * 8 + 1]); }
    }
    const CA = arr(), CB = arr();                       // rest covariance (xx xy xz yy | yz zz opacity)
    for (let i = 0; i < N; i++) { CA.set(G.subarray(i * 8, i * 8 + 4), i * 4); CB.set([G[i * 8 + 4], G[i * 8 + 5], G[i * 8 + 6], 0], i * 4); }
    const tRest = tex(T, T, X0), tPar = tex(T, T, PAR), tCol = tex(T, T, COL, gl.RGBA8), tCovA = tex(T, T, CA), tCovB = tex(T, T, CB);
    const mkState = () => ({ X: tex(T, T, X0), V: tex(T, T, ZERO), C0: tex(T, T, ZERO), C1: tex(T, T, ZERO), C2: tex(T, T, ZERO),
      F0: tex(T, T, F0), F1: tex(T, T, F1), F2: tex(T, T, F2) });
    const resetState = s => { put(s.X, X0); for (const k of ['V', 'C0', 'C1', 'C2']) put(s[k], ZERO); put(s.F0, F0); put(s.F1, F1); put(s.F2, F2); };
    let A = mkState(), B = mkState();
    const fbVC = s => s._vc || (s._vc = fbo([s.V, s.C0, s.C1, s.C2]));
    const fbXF = s => s._xf || (s._xf = fbo([s.X, s.F0, s.F1, s.F2]));
    const tS = [tex(T, T, ZERO), tex(T, T, ZERO), tex(T, T, ZERO)]; const fbS = fbo(tS);     // affine momentum rows
    const tG = tex(GT, GT, null), fbG = fbo([tG]);                                             // grid momentum / mass
    const tGV = tex(GT, GT, null), fbGV = fbo([tGV]);                                          // grid velocity

    const QUAD_VS = `#version 300 es
    void main(){ vec2 p = vec2(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.); gl_Position = vec4(p,0,1); }`;
    const HEAD = `#version 300 es
    precision highp float; precision highp int; precision highp sampler2D;
    const float DX = ${DX.toFixed(8)}, INV_DX = ${(1 / DX).toFixed(6)}, DT = ${DT.toExponential(4)};
    const int NG = ${NG}, TILES = ${TILES}; const float MASS = ${MASS.toExponential(6)}, VOL = ${VOL.toExponential(6)};
    ivec2 gridTexel(ivec3 c){ return ivec2((c.z % TILES) * NG + c.x, (c.z / TILES) * NG + c.y); }
    mat3 rows(vec4 a, vec4 b, vec4 c){ return transpose(mat3(a.xyz, b.xyz, c.xyz)); }
    `;

    // 1) stress -> affine momentum rows: A = -dt * vol * 4/dx^2 * tau + m * C
    const pStress = prog(QUAD_VS, HEAD + `
    uniform sampler2D tF0, tF1, tF2, tC0, tC1, tC2, tPar;
    layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; layout(location=2) out vec4 o2;
    mat3 polarR(mat3 F){ mat3 R = F; for(int i=0;i<10;i++){ R = .5*(R + transpose(inverse(R))); } return R; }
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy);
      mat3 F = rows(texelFetch(tF0,p,0), texelFetch(tF1,p,0), texelFetch(tF2,p,0));
      mat3 C = rows(texelFetch(tC0,p,0), texelFetch(tC1,p,0), texelFetch(tC2,p,0));
      vec4 par = texelFetch(tPar,p,0); float mu = par.x, la = par.y, eta = par.z;
      float J = determinant(F);
      mat3 R = J > 1e-4 ? polarR(F) : mat3(1.);
      mat3 tau = 2.*mu*(F - R)*transpose(F) + la*J*(J-1.)*mat3(1.);
      tau += J * eta * .5*(C + transpose(C));        // viscous term, D = sym(grad v)
      tau = .5*(tau + transpose(tau));
      mat3 Af = -DT * VOL * 4. * INV_DX * INV_DX * tau + MASS * C;
      mat3 At = transpose(Af);
      o0 = vec4(At[0],0.); o1 = vec4(At[1],0.); o2 = vec4(At[2],0.);
    }`);

    // 2) P2G: each particle scatters to its 27 nodes (one instance per node), additive blending
    const pP2G = prog(`#version 300 es
    precision highp float; precision highp int; precision highp sampler2D;
    const float DX = ${DX.toFixed(8)}, INV_DX = ${(1 / DX).toFixed(6)};
    const int NG = ${NG}, TILES = ${TILES}, T = ${T}, N = ${N}; const float MASS = ${MASS.toExponential(6)};
    uniform sampler2D tX, tV, tS0, tS1, tS2;
    flat out vec4 val;
    void main(){
      if (gl_VertexID >= N) { gl_Position = vec4(2.,2.,2.,1.); return; }
      ivec2 p = ivec2(gl_VertexID % T, gl_VertexID / T);
      vec3 x = texelFetch(tX,p,0).xyz, v = texelFetch(tV,p,0).xyz;
      mat3 Am = transpose(mat3(texelFetch(tS0,p,0).xyz, texelFetch(tS1,p,0).xyz, texelFetch(tS2,p,0).xyz));
      vec3 g = x * INV_DX; ivec3 b = ivec3(floor(g - .5)); vec3 fx = g - vec3(b);
      vec3 w0 = .5*(1.5-fx)*(1.5-fx), w1 = .75-(fx-1.)*(fx-1.), w2 = .5*(fx-.5)*(fx-.5);
      int k = gl_InstanceID; ivec3 o = ivec3(k%3, (k/3)%3, k/9);
      float w = (o.x==0?w0.x:o.x==1?w1.x:w2.x) * (o.y==0?w0.y:o.y==1?w1.y:w2.y) * (o.z==0?w0.z:o.z==1?w1.z:w2.z);
      ivec3 c = b + o;
      if (any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, ivec3(NG)))) { gl_Position = vec4(2.,2.,2.,1.); return; }
      vec3 dpos = (vec3(o) - fx) * DX;
      val = vec4(w * (MASS * v + Am * dpos), w * MASS);
      ivec2 t = ivec2((c.z % TILES) * NG + c.x, (c.z / TILES) * NG + c.y);
      gl_Position = vec4((vec2(t) + .5) / float(NG*TILES) * 2. - 1., 0., 1.);
      gl_PointSize = 1.;
    }`, `#version 300 es
    precision highp float; flat in vec4 val; out vec4 o; void main(){ o = val; }`);

    // 3) grid update + boundary conditions
    const nc = meta.cuboids.length, cubP = new Float32Array(meta.cuboids.flatMap(c => c.point)), cubS = new Float32Array(meta.cuboids.flatMap(c => c.size));
    const pGrid = prog(QUAD_VS, HEAD + `
    uniform sampler2D tG; uniform vec3 cubP[${nc}], cubS[${nc}];
    out vec4 o;
    void main(){
      ivec2 t = ivec2(gl_FragCoord.xy);
      ivec3 c = ivec3(t.x % NG, t.y % NG, (t.y / NG) * TILES + t.x / NG);
      vec4 g = texelFetch(tG, t, 0);
      vec3 v = g.w > 1e-12 ? g.xyz / g.w : vec3(0.);
      vec3 xn = vec3(c) * DX;
      for (int i = 0; i < ${nc}; i++) if (all(lessThan(abs(xn - cubP[i]), cubS[i]))) v = vec3(0.);
      for (int a = 0; a < 3; a++) { if (c[a] < 3 && v[a] < 0.) v[a] = 0.; if (c[a] > NG-4 && v[a] > 0.) v[a] = 0.; }
      o = vec4(v, g.w);
    }`);

    // 4) G2P: velocity and APIC matrix; grabbed particles follow the cursor (track boundary condition)
    const pG2P = prog(QUAD_VS, HEAD + `
    uniform sampler2D tX, tGV, tRest; uniform vec3 uAnchor, uDragV; uniform float uR, uGrab;
    layout(location=0) out vec4 oV; layout(location=1) out vec4 oC0; layout(location=2) out vec4 oC1; layout(location=3) out vec4 oC2;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec3 x = texelFetch(tX,p,0).xyz;
      vec3 g = x * INV_DX; ivec3 b = ivec3(floor(g - .5)); vec3 fx = g - vec3(b);
      vec3 w[3]; w[0] = .5*(1.5-fx)*(1.5-fx); w[1] = .75-(fx-1.)*(fx-1.); w[2] = .5*(fx-.5)*(fx-.5);
      vec3 nv = vec3(0.); mat3 Bm = mat3(0.);
      for (int i=0;i<3;i++) for (int j=0;j<3;j++) for (int k=0;k<3;k++){
        ivec3 c = clamp(b + ivec3(i,j,k), ivec3(0), ivec3(NG-1));
        float ww = w[i].x * w[j].y * w[k].z;
        vec3 gv = texelFetch(tGV, gridTexel(c), 0).xyz;
        vec3 dpos = (vec3(i,j,k) - fx) * DX;
        nv += ww * gv; Bm += ww * outerProduct(gv, dpos);
      }
      mat3 C = 4. * INV_DX * INV_DX * Bm;
      float sp = length(nv);                              // safety: no runaway particle
      if (!(sp < 1e3)) { nv = vec3(0.); C = mat3(0.); } else if (sp > 6.) nv *= 6. / sp;
      vec3 r = texelFetch(tRest,p,0).xyz - uAnchor;
      if (uGrab > .5 && dot(r*vec3(1.,1.,.5), r*vec3(1.,1.,.5)) < uR*uR) nv = uDragV;
      mat3 Ct = transpose(C);
      oV = vec4(nv,0.); oC0 = vec4(Ct[0],0.); oC1 = vec4(Ct[1],0.); oC2 = vec4(Ct[2],0.);
    }`);

    // 5) advect and update F = (I + dt C) F; an update that would invert or blow up an element is skipped
    const pAdv = prog(QUAD_VS, HEAD + `
    uniform sampler2D tX, tV, tC0, tC1, tC2, tF0, tF1, tF2;
    layout(location=0) out vec4 oX; layout(location=1) out vec4 oF0; layout(location=2) out vec4 oF1; layout(location=3) out vec4 oF2;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 x = texelFetch(tX,p,0); vec3 v = texelFetch(tV,p,0).xyz;
      mat3 C = rows(texelFetch(tC0,p,0), texelFetch(tC1,p,0), texelFetch(tC2,p,0));
      mat3 F = rows(texelFetch(tF0,p,0), texelFetch(tF1,p,0), texelFetch(tF2,p,0));
      mat3 Fn = (mat3(1.) + DT * C) * F;
      float J = determinant(Fn);
      if (J > .2 && J < 5. && abs(Fn[0][0]) + abs(Fn[1][1]) + abs(Fn[2][2]) < 15.) F = Fn;
      x.xyz = clamp(x.xyz + DT * v, vec3(3.*DX), vec3(2. - 3.*DX));
      mat3 Ft = transpose(F);
      oX = x; oF0 = vec4(Ft[0],0.); oF1 = vec4(Ft[1],0.); oF2 = vec4(Ft[2],0.);
    }`);

    // background: soft studio gradient
    const pBG = prog(QUAD_VS, `#version 300 es
    precision highp float; uniform vec2 uView; out vec4 o;
    void main(){ vec2 q = gl_FragCoord.xy / uView - vec2(.5,.55); q.x *= uView.x / uView.y;
      float r = length(q); vec3 c = mix(vec3(.150,.158,.172), vec3(.050,.055,.062), smoothstep(.05,.95,r)); o = vec4(c,1.); }`);

    // render: 3D Gaussian splatting with covariances deformed by F (Sigma' = F Sigma F^T), back-to-front.
    // Shading follows the endoscope's headlight: a surface that turns away from the camera gets darker.
    const pGS = prog(`#version 300 es
    precision highp float; precision highp int; precision highp sampler2D;
    uniform sampler2D tX, tF0, tF1, tF2, tCovA, tCovB, tCol, tPar, tRest;
    uniform mat4 uVP; uniform vec3 uEye, uXA, uYA, uZA; uniform vec2 uView; uniform float uFocal, uHeat, uR, uGrab; uniform vec3 uAnchor; uniform vec4 uBounds;
    in uint aIdx;
    out vec3 vCol; out vec2 vPos; out float vOp;
    const int T = ${T};
    void main(){
      int id = int(aIdx); ivec2 p = ivec2(id % T, id / T);
      vec3 x = texelFetch(tX,p,0).xyz;
      mat3 F = transpose(mat3(texelFetch(tF0,p,0).xyz, texelFetch(tF1,p,0).xyz, texelFetch(tF2,p,0).xyz));
      vec4 ca = texelFetch(tCovA,p,0), cb = texelFetch(tCovB,p,0);
      mat3 S0 = mat3(ca.x, ca.y, ca.z,  ca.y, ca.w, cb.x,  ca.z, cb.x, cb.y);
      mat3 S = F * S0 * transpose(F);
      vec3 d = x - uEye; vec3 t = vec3(dot(uXA,d), dot(uYA,d), dot(uZA,d));
      float tz = -t.z;
      vec4 clip = uVP * vec4(x,1.);
      if (tz < .05 || clip.w <= 0.) { gl_Position = vec4(0.,0.,2.,1.); return; }
      mat3 Wm = transpose(mat3(uXA, uYA, uZA));                 // world -> view rotation
      mat3 J = mat3(uFocal/tz, 0., 0.,   0., uFocal/tz, 0.,   uFocal*t.x/(tz*tz), uFocal*t.y/(tz*tz), 0.);
      mat3 T2 = J * Wm;
      mat3 c2 = T2 * S * transpose(T2);
      float a = c2[0][0] + .3, b = c2[0][1], c = c2[1][1] + .3;
      float mid = .5*(a+c), rad = length(vec2(.5*(a-c), b));
      float l1 = mid + rad, l2 = max(mid - rad, .1);
      float cap = .08 * uView.y;                                 // no splat larger than this (in pixels)
      vec2 v1 = normalize(abs(b) > 1e-8 ? vec2(b, l1 - a) : (a >= c ? vec2(1.,0.) : vec2(0.,1.)));
      vec2 major = min(sqrt(2.*l1), cap) * v1, minor = min(sqrt(2.*l2), cap) * vec2(v1.y, -v1.x);
      vec2 corner = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 4. - 2.;
      vec2 ndc = clip.xy / clip.w + (corner.x * major + corner.y * minor) / uView * 2.;
      gl_Position = vec4(ndc, clip.z / clip.w, 1.);
      vPos = corner;
      vec4 rest = texelFetch(tRest,p,0);
      vec3 L = normalize(uEye - x);
      vec3 nr = vec3(0.,0.,-1.), nn = normalize(transpose(inverse(F)) * nr);
      float shade = clamp((max(dot(nn, L), 0.) + .3) / (max(dot(nr, L), 0.) + .3), .45, 1.12);
      vec3 col = texelFetch(tCol,p,0).rgb * shade;
      float e = (log(texelFetch(tPar,p,0).w) - log(2.8e4)) / (log(9.1e4) - log(2.8e4));
      // softer (blue) / stiffer (red) than the initial value, over the desaturated tissue
      float gy = dot(col, vec3(.3,.55,.15)); vec3 base = mix(vec3(gy), col, .35) * .9;
      vec3 hc = mix(base, (e < .5 ? vec3(.22,.48,.95) : vec3(.97,.36,.22)) * (.6 + .4 * shade), clamp(abs(e - .5) * 2.6, 0., 1.) * .9);
      vec3 r = rest.xyz - uAnchor;
      float h = (uGrab > .5 && dot(r*vec3(1.,1.,.5), r*vec3(1.,1.,.5)) < uR*uR) ? 1. : 0.;
      vCol = mix(mix(col, hc, uHeat), vec3(.75,.88,1.), h*.12);
      vec2 eg = min(rest.xy - uBounds.xy, uBounds.zw - rest.xy) / ((uBounds.zw - uBounds.xy) * .04);
      vOp = cb.z * clamp(min(eg.x, eg.y), 0., 1.);               // soft border instead of ragged edge splats
    }`, `#version 300 es
    precision highp float; in vec3 vCol; in vec2 vPos; in float vOp; out vec4 o;
    void main(){ float A = -dot(vPos, vPos); if (A < -4.) discard;
      float al = min(.99, exp(A) * vOp); if (al < 1./255.) discard; o = vec4(vCol * al, al); }`);

    // cursor ring at the grabbed / hovered point
    const pRing = prog(`#version 300 es
    uniform vec2 uC, uView; uniform float uS; out vec2 vQ;
    void main(){ vec2 k = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.; vQ = k; gl_Position = vec4(uC + k * uS / uView * 2., 0., 1.); }`,
    `#version 300 es
    precision highp float; in vec2 vQ; uniform float uA; out vec4 o;
    void main(){ float r = length(vQ); float ring = 1. - smoothstep(.0, .07, abs(r - .8)); float a = (ring * .85 + (1. - smoothstep(.0, .8, r)) * .08) * uA; o = vec4(vec3(a), a); }`);

    const idxBuf = gl.createBuffer(), order = new Uint32Array(N);
    for (let i = 0; i < N; i++) order[i] = i;
    const vaoGS = gl.createVertexArray(); gl.bindVertexArray(vaoGS);
    gl.bindBuffer(gl.ARRAY_BUFFER, idxBuf); gl.bufferData(gl.ARRAY_BUFFER, order, gl.DYNAMIC_DRAW);
    const loc = gl.getAttribLocation(pGS.p, 'aIdx'); gl.enableVertexAttribArray(loc);
    gl.vertexAttribIPointer(loc, 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(loc, 1);
    gl.bindVertexArray(null);
    // depth sort (16-bit counting sort) on positions read back from the GPU
    const keys = new Uint16Array(N), counts = new Uint32Array(65536), dep = new Float32Array(N);
    function sortSplats(X, eye, fwd) {
      let lo = 1e9, hi = -1e9;
      for (let i = 0; i < N; i++) { const d = (X[i * 4] - eye[0]) * fwd[0] + (X[i * 4 + 1] - eye[1]) * fwd[1] + (X[i * 4 + 2] - eye[2]) * fwd[2]; dep[i] = d; if (d < lo) lo = d; if (d > hi) hi = d; }
      const sc = 65535 / Math.max(1e-6, hi - lo); counts.fill(0);
      for (let i = 0; i < N; i++) { const k = 65535 - ((dep[i] - lo) * sc | 0); keys[i] = k; counts[k]++; }   // far first
      for (let i = 1; i < 65536; i++) counts[i] += counts[i - 1];
      for (let i = N - 1; i >= 0; i--) order[--counts[keys[i]]] = i;
      gl.bindBuffer(gl.ARRAY_BUFFER, idxBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, order);
    }

    // ---------- positions read back without stalling (PBO + fence) ----------
    const pbo = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, T * ROWS * 16, gl.STREAM_READ); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const Xc = new Float32Array(T * ROWS * 4), Xprev = new Float32Array(T * ROWS * 4); let fence = null, haveX = false;
    function kickRead() {
      if (fence) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbXF(A)); gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.readPixels(0, 0, T, ROWS, gl.RGBA, gl.FLOAT, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    }
    function pollRead() {
      if (!fence) return false;
      const s = gl.clientWaitSync(fence, 0, 0);
      if (s === gl.TIMEOUT_EXPIRED || s === gl.WAIT_FAILED) return false;
      gl.deleteSync(fence); fence = null;
      Xprev.set(Xc);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, Xc); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      haveX = true; return true;
    }
    const readXSync = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, fbXF(A)); gl.readBuffer(gl.COLOR_ATTACHMENT0);
      const out = new Float32Array(T * T * 4); gl.readPixels(0, 0, T, T, gl.RGBA, gl.FLOAT, out); return out; };

    // ---------- simulation step ----------
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const drag = { on: false, anchor: [0, 0, 0], cur: [0, 0, 0], target: [0, 0, 0], v: [0, 0, 0], r: .07 };
    function substep() {
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbS); gl.viewport(0, 0, T, T); gl.useProgram(pStress.p);
      bindTex(pStress, [['tF0', A.F0], ['tF1', A.F1], ['tF2', A.F2], ['tC0', A.C0], ['tC1', A.C1], ['tC2', A.C2], ['tPar', tPar]]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbG); gl.viewport(0, 0, GT, GT); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.useProgram(pP2G.p);
      bindTex(pP2G, [['tX', A.X], ['tV', A.V], ['tS0', tS[0]], ['tS1', tS[1]], ['tS2', tS[2]]]);
      gl.drawArraysInstanced(gl.POINTS, 0, N, 27); gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbGV); gl.useProgram(pGrid.p); bindTex(pGrid, [['tG', tG]]);
      gl.uniform3fv(pGrid.u.cubP, cubP); gl.uniform3fv(pGrid.u.cubS, cubS);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbVC(B)); gl.viewport(0, 0, T, T); gl.useProgram(pG2P.p);
      bindTex(pG2P, [['tX', A.X], ['tGV', tGV], ['tRest', tRest]]);
      gl.uniform3fv(pG2P.u.uAnchor, drag.anchor); gl.uniform3fv(pG2P.u.uDragV, drag.v); gl.uniform1f(pG2P.u.uR, drag.r); gl.uniform1f(pG2P.u.uGrab, drag.on ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbXF(B)); gl.useProgram(pAdv.p);
      bindTex(pAdv, [['tX', A.X], ['tV', B.V], ['tC0', B.C0], ['tC1', B.C1], ['tC2', B.C2], ['tF0', A.F0], ['tF1', A.F1], ['tF2', A.F2]]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      [A, B] = [B, A];
    }

    // ---------- camera (sim coords: x right, y down, z into the scene) ----------
    const cam = { yaw: 0, pitch: 0, dist: .95, target: [1, 1, .95] };
    const FOVY = .70;
    function viewProj() {
      const W = cv.width, H = cv.height, f = 1 / Math.tan(.5 * FOVY), a = W / H, n = .05, fa = 10;
      const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
      const fwd = [sy * cp, -sp, cy * cp];
      const eye = cam.target.map((t, i) => t - fwd[i] * cam.dist);
      const up = [0, -1, 0];
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const norm = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
      const zA = norm(fwd.map(x => -x)), xA = norm(cross(up, zA)), yA = cross(zA, xA);
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const V = [xA[0], yA[0], zA[0], 0, xA[1], yA[1], zA[1], 0, xA[2], yA[2], zA[2], 0, -dot(xA, eye), -dot(yA, eye), -dot(zA, eye), 1];
      const Pm = [f / a, 0, 0, 0, 0, f, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, 2 * fa * n / (n - fa), 0];
      const M = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += Pm[k * 4 + r] * V[c * 4 + k]; M[c * 4 + r] = s; }
      return { M, eye, xA, yA, zA };
    }
    const project = (M, p) => { const x = M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12], y = M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13], w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15];
      return [(x / w * .5 + .5) * cv.width, (1 - (y / w * .5 + .5)) * cv.height, w]; };

    // ---------- picking: only the reconstructed front surface ----------
    function pick(mx, my) {
      const { M } = viewProj(), X = haveX ? Xc : readXSync(); let best = -1, bd = 1e9;
      const R2 = (18 * cv.height / 600) ** 2;
      for (let i = 0; i < N; i++) {
        if (X0[i * 4 + 3] < .5) continue;                                     // not on the reconstructed surface
        const s = project(M, [X[i * 4], X[i * 4 + 1], X[i * 4 + 2]]);
        const d2 = (s[0] - mx) ** 2 + (s[1] - my) ** 2;
        if (d2 < R2 && d2 + s[2] * 400 < bd) { bd = d2 + s[2] * 400; best = i; }   // prefer the closest to the camera
      }
      if (best < 0) return null;
      return { i: best, anchor: [X0[best * 4], X0[best * 4 + 1], X0[best * 4 + 2]], cur: [X[best * 4], X[best * 4 + 1], X[best * 4 + 2]] };
    }
    function unproject(mx, my, depthW) {             // point on the plane facing the camera through the grabbed point
      const { eye, xA, yA, zA } = viewProj(), f = 1 / Math.tan(FOVY / 2), a = cv.width / cv.height;
      const nx = (mx / cv.width * 2 - 1) * a / f, ny = (1 - my / cv.height * 2) / f;
      return [0, 1, 2].map(i => eye[i] + (xA[i] * nx + yA[i] * ny - zA[i]) * depthW);
    }

    // ---------- state shared with the loop ----------
    let heat = 0, heatTarget = +(legend && !legend.hidden), frameNo = 0, sleeping = false, still = 0, dirty = true, hover = null, wantSort = true;
    const wake = () => { sleeping = false; still = 0; dirty = true; };

    // ---------- input ----------
    let mode = null, last = null, hoverAt = null;
    const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId); last = pos(e); wake();
      if (hint) hint.classList.add('gone');
      const hit = e.button === 0 && !e.shiftKey ? pick(...last) : null;
      if (hit) {
        Object.assign(drag, { on: true, anchor: hit.anchor, cur: hit.cur, target: hit.cur.slice() });
        drag.depth = project(viewProj().M, hit.cur)[2]; mode = 'drag'; cv.style.cursor = 'grabbing';
      } else mode = 'orbit';
    });
    cv.addEventListener('pointermove', e => {
      const p = pos(e);
      if (mode === 'drag') drag.target = unproject(p[0], p[1], drag.depth);
      else if (mode === 'orbit') { cam.yaw = Math.max(-1.1, Math.min(1.1, cam.yaw + (p[0] - last[0]) * .005)); cam.pitch = Math.max(-.8, Math.min(.8, cam.pitch + (p[1] - last[1]) * .005)); wantSort = dirty = true; }
      else hoverAt = p;
      last = p;
    });
    const up = () => { mode = null; drag.on = false; drag.v = [0, 0, 0]; cv.style.cursor = ''; still = 0; };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', () => { hoverAt = null; if (hover) { hover = null; dirty = true; } });
    cv.addEventListener('wheel', e => { e.preventDefault(); cam.dist = Math.max(.55, Math.min(3, cam.dist * Math.exp(e.deltaY * .001))); wantSort = dirty = true; }, { passive: false });
    document.getElementById('sim-reset').onclick = () => { resetState(A); resetState(B); drag.on = false; cam.yaw = cam.pitch = 0; cam.dist = .95; wantSort = true; wake(); };
    const hb = document.getElementById('sim-heat');
    hb.onclick = () => { heatTarget = 1 - heatTarget; hb.setAttribute('aria-pressed', heatTarget ? 'true' : 'false'); if (legend) legend.hidden = !heatTarget; dirty = true; };

    // ---------- loop ----------
    let visible = false, lastT = performance.now(), acc = 0, slow = 0;
    new IntersectionObserver(es => es.forEach(e => { visible = e.isIntersecting; })).observe(cv);
    function resize() {
      const r = cv.getBoundingClientRect(); let d = Math.min(1.5, devicePixelRatio || 1);
      if (r.width * r.height * d * d > 1.8e6) d = Math.sqrt(1.8e6 / (r.width * r.height));
      const w = Math.round(r.width * d), h = Math.round(r.height * d);
      if (w > 0 && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; dirty = true; }
    }
    function frame(now) {
      if (session !== my) return;
      requestAnimationFrame(frame);
      const dtw = Math.min(.05, Math.max(0, (now - lastT) / 1000)); lastT = now;
      if (!visible || document.hidden) return;
      resize();
      // adapt the work to the GPU: if frames get slow, take fewer substeps (the motion slows down)
      slow = slow * .95 + (dtw > .034 ? 1 : 0) * .05;
      if (slow > .5 && maxSteps > 8) { maxSteps -= 4; slow = 0; }
      if (drag.on) wake();
      let n = 0;
      if (!sleeping) {
        acc = Math.min(acc + dtw * RATE, maxSteps); n = Math.floor(acc); acc -= n;
        const simT = DT * Math.max(1, n);
        if (drag.on) {                                 // move the grabbed region toward the cursor, speed-limited
          const d = drag.target.map((t, i) => t - drag.cur[i]), L = Math.hypot(...d), vmax = 1.5;
          const s = L > 1e-6 ? Math.min(vmax, L / (simT * 4)) / L : 0;
          drag.v = d.map(x => x * s); drag.cur = drag.cur.map((c, i) => c + drag.v[i] * simT);
        }
        for (let i = 0; i < n; i++) substep();
        if (pollRead()) {
          wantSort = true;
          if (!drag.on && frameNo > 30) {               // sleep once the tissue has settled
            let m = 0; for (let i = 0; i < N * 4; i += 4) { const dx = Math.abs(Xc[i] - Xprev[i]) + Math.abs(Xc[i + 1] - Xprev[i + 1]) + Math.abs(Xc[i + 2] - Xprev[i + 2]); if (dx > m) m = dx; }
            still = m < 4e-5 ? still + 1 : 0;
            if (still > 20) sleeping = true;
          }
        }
        kickRead(); dirty = true;
      } else if (!haveX || fence) { pollRead(); }
      if (Math.abs(heatTarget - heat) > .002) { heat += (heatTarget - heat) * .15; dirty = true; } else heat = heatTarget;
      if (hoverAt && !mode) {                          // hover feedback: grab cursor and a ring on the surface
        const h = pick(...hoverAt); hoverAt = null;
        const nh = h ? h.cur : null; if (!!nh !== !!hover || (nh && hover && nh !== hover)) dirty = true; hover = nh;
        cv.style.cursor = h ? 'grab' : 'move';
      }
      if (!dirty) return;
      dirty = false; frameNo++;
      const vp = viewProj();
      if (wantSort && haveX) { sortSplats(Xc, vp.eye, vp.zA.map(v => -v)); wantSort = false; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, cv.width, cv.height);
      gl.disable(gl.BLEND); gl.useProgram(pBG.p); gl.uniform2f(pBG.u.uView, cv.width, cv.height); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(pGS.p);
      bindTex(pGS, [['tX', A.X], ['tF0', A.F0], ['tF1', A.F1], ['tF2', A.F2], ['tCovA', tCovA], ['tCovB', tCovB], ['tCol', tCol], ['tPar', tPar], ['tRest', tRest]]);
      gl.uniformMatrix4fv(pGS.u.uVP, false, vp.M); gl.uniform3fv(pGS.u.uEye, vp.eye);
      gl.uniform3fv(pGS.u.uXA, vp.xA); gl.uniform3fv(pGS.u.uYA, vp.yA); gl.uniform3fv(pGS.u.uZA, vp.zA);
      gl.uniform2f(pGS.u.uView, cv.width, cv.height); gl.uniform1f(pGS.u.uFocal, cv.height / 2 / Math.tan(FOVY / 2));
      gl.uniform1f(pGS.u.uHeat, heat); gl.uniform3fv(pGS.u.uAnchor, drag.anchor); gl.uniform1f(pGS.u.uR, drag.r); gl.uniform1f(pGS.u.uGrab, drag.on ? 1 : 0);
      gl.uniform4fv(pGS.u.uBounds, bounds);
      gl.bindVertexArray(vaoGS); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N); gl.bindVertexArray(vao);
      const ringAt = drag.on ? drag.cur : hover;
      if (ringAt) {
        const s = project(vp.M, ringAt);
        gl.useProgram(pRing.p); gl.uniform2f(pRing.u.uC, s[0] / cv.width * 2 - 1, 1 - s[1] / cv.height * 2); gl.uniform2f(pRing.u.uView, cv.width, cv.height);
        gl.uniform1f(pRing.u.uS, drag.r * (cv.height / 2 / Math.tan(FOVY / 2)) / Math.max(.05, s[2]) * 1.15); gl.uniform1f(pRing.u.uA, drag.on ? .9 : .55);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.disable(gl.BLEND);
    }
    msg.hidden = true;
    if (hint) hint.hidden = false;
    // test hook: window.__vdsim.bench(k) runs k substeps without drawing
    window.__vdsim = { substep, drag, readX: readXSync, N, X0, pick, project, viewProj, bench: k => { for (let i = 0; i < k; i++) substep(); gl.finish(); } };
    if (!qs.has('bench')) requestAnimationFrame(frame);
  }

  load().then(start).catch(e => {
    console.error(e);
    say('The interactive demo could not start: ' + e.message, () => { freshCanvas(); (data ? Promise.resolve() : load()).then(start).catch(err => say('The interactive demo could not start: ' + err.message)); });
  });
})();
