// Interactive MLS-MPM in WebGL2 with the per-particle parameters estimated for the pulling clip.
// Constitutive model as in the paper code: fixed-corotated elasticity (mu, lambda from E, nu)
// plus the viscous Kirchhoff stress J * eta * sym(grad v). Fixed borders are the cuboid boundary
// conditions of the experiment config. Only the front (reconstructed) surface can be grabbed.
(async function () {
  const cv = document.getElementById('sim'), msg = document.getElementById('sim-msg');
  const gl = cv.getContext('webgl2', { antialias: true, premultipliedAlpha: false });
  const fail = t => { msg.textContent = t; msg.hidden = false; };
  if (!gl) return fail('This demo needs WebGL2.');
  if (!gl.getExtension('EXT_color_buffer_float') || !gl.getExtension('EXT_float_blend'))
    return fail('This demo needs float render targets (EXT_color_buffer_float, EXT_float_blend).');

  const base = 'static/interactive/';
  const [meta, pbuf, cbuf] = await Promise.all([
    fetch(base + 'meta.json').then(r => r.json()),
    fetch(base + 'particles.f32').then(r => r.arrayBuffer()),
    fetch(base + 'colors.u8').then(r => r.arrayBuffer()),
  ]);
  const N = meta.n, T = 256;                      // particle textures T x T
  const NG = meta.grid, DX = 2 / NG, TILES = 8, GT = NG * TILES;   // grid tiled in a GT x GT texture
  const MASS = meta.density * meta.vol, VOL = meta.vol;
  const DT = 5e-4, SUBSTEPS = +(new URLSearchParams(location.search).get('steps') || 16);
  const P = new Float32Array(pbuf), COLS = new Uint8Array(cbuf);

  // ---------- GL helpers ----------
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + src); return s; };
  const prog = (vs, fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name.replace('[0]', '')] = gl.getUniformLocation(p, a.name); }
    return { p, u }; };
  const tex = (w, h, data, fmt = gl.RGBA32F) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, gl.RGBA, fmt === gl.RGBA8 ? gl.UNSIGNED_BYTE : gl.FLOAT, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE); return t; };
  const fbo = texs => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); return f; };
  const bindTex = (pr, list) => list.forEach(([name, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(pr.u[name], i); });

  // ---------- particle data ----------
  const arr = () => new Float32Array(T * T * 4);
  const X0 = arr(), PAR = arr(), F0 = arr(), F1 = arr(), F2 = arr(), COL = new Uint8Array(T * T * 4);
  for (let i = 0; i < N; i++) {
    X0.set([P[i * 8], P[i * 8 + 1], P[i * 8 + 2], P[i * 8 + 6]], i * 4);          // xyz, surface flag
    PAR.set([P[i * 8 + 3], P[i * 8 + 4], P[i * 8 + 5], P[i * 8 + 7]], i * 4);     // mu, lambda, eta, E
    F0[i * 4] = 1; F1[i * 4 + 1] = 1; F2[i * 4 + 2] = 1;
    COL.set([COLS[i * 3], COLS[i * 3 + 1], COLS[i * 3 + 2], 255], i * 4);
  }
  const tRest = tex(T, T, X0), tPar = tex(T, T, PAR), tCol = tex(T, T, COL, gl.RGBA8);
  const mkState = () => ({ X: tex(T, T, X0), V: tex(T, T, arr()), C0: tex(T, T, arr()), C1: tex(T, T, arr()), C2: tex(T, T, arr()),
    F0: tex(T, T, F0), F1: tex(T, T, F1), F2: tex(T, T, F2) });
  let A = mkState(), B = mkState();
  const fbVC = s => s._vc || (s._vc = fbo([s.V, s.C0, s.C1, s.C2]));
  const fbXF = s => s._xf || (s._xf = fbo([s.X, s.F0, s.F1, s.F2]));
  const tS = [tex(T, T, arr()), tex(T, T, arr()), tex(T, T, arr())]; const fbS = fbo(tS);   // affine momentum rows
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
  const nc = meta.cuboids.length;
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
    vec3 r = texelFetch(tRest,p,0).xyz - uAnchor;
    if (uGrab > .5 && dot(r*vec3(1.,1.,.5), r*vec3(1.,1.,.5)) < uR*uR) nv = uDragV;
    mat3 Ct = transpose(C);
    oV = vec4(nv,0.); oC0 = vec4(Ct[0],0.); oC1 = vec4(Ct[1],0.); oC2 = vec4(Ct[2],0.);
  }`);

  // 5) advect and update F = (I + dt C) F
  const pAdv = prog(QUAD_VS, HEAD + `
  uniform sampler2D tX, tV, tC0, tC1, tC2, tF0, tF1, tF2;
  layout(location=0) out vec4 oX; layout(location=1) out vec4 oF0; layout(location=2) out vec4 oF1; layout(location=3) out vec4 oF2;
  void main(){
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec4 x = texelFetch(tX,p,0); vec3 v = texelFetch(tV,p,0).xyz;
    mat3 C = rows(texelFetch(tC0,p,0), texelFetch(tC1,p,0), texelFetch(tC2,p,0));
    mat3 F = rows(texelFetch(tF0,p,0), texelFetch(tF1,p,0), texelFetch(tF2,p,0));
    F = (mat3(1.) + DT * C) * F;
    x.xyz = clamp(x.xyz + DT * v, vec3(3.*DX), vec3(2. - 3.*DX));
    mat3 Ft = transpose(F);
    oX = x; oF0 = vec4(Ft[0],0.); oF1 = vec4(Ft[1],0.); oF2 = vec4(Ft[2],0.);
  }`);

  // render: gaussian splats
  const pDraw = prog(`#version 300 es
  precision highp float; precision highp sampler2D;
  uniform sampler2D tX, tCol, tPar, tRest; uniform mat4 uVP; uniform float uSize, uHeat; uniform vec3 uAnchor; uniform float uR, uGrab;
  out vec3 vc; out float vh;
  const int T = ${T}, N = ${N};
  vec3 ramp(float t){ vec3 a=vec3(.20,.36,.62), b=vec3(.10,.55,.58), c=vec3(.93,.80,.50), d=vec3(.90,.36,.25);
    t=clamp(t,0.,1.)*3.; return t<1.?mix(a,b,t):t<2.?mix(b,c,t-1.):mix(c,d,t-2.); }
  void main(){
    if (gl_VertexID >= N) { gl_Position = vec4(2.,2.,2.,1.); return; }
    ivec2 p = ivec2(gl_VertexID % T, gl_VertexID / T);
    vec3 x = texelFetch(tX,p,0).xyz;
    vec3 col = texelFetch(tCol,p,0).rgb;
    float e = (log(texelFetch(tPar,p,0).w) - log(2.8e4)) / (log(9.1e4) - log(2.8e4));
    vc = mix(col, ramp(e), uHeat);
    vec3 r = texelFetch(tRest,p,0).xyz - uAnchor;
    vh = (uGrab > .5 && dot(r*vec3(1.,1.,.5), r*vec3(1.,1.,.5)) < uR*uR) ? 1. : 0.;
    vec4 q = uVP * vec4(x, 1.);
    gl_Position = q; gl_PointSize = uSize / q.w;
  }`, `#version 300 es
  precision highp float; in vec3 vc; in float vh; uniform float uPass; out vec4 o;
  void main(){ vec2 q = gl_PointCoord - .5; float r2 = dot(q,q); if (r2 > .25) discard;
    if (uPass < .5) { gl_FragDepth = gl_FragCoord.z + .0006; o = vec4(0.); return; }   // depth pre-pass, pushed back slightly
    float w = exp(-r2 * 10.);
    vec3 c = mix(vc, vec3(.55,.75,1.), vh*.25);
    o = vec4(c * w, w); }`);

  // surface splatting: accumulate weighted colours of the front-most splats, then normalise
  const tAcc = gl.createTexture(), tDep = gl.createTexture(), fbAcc = gl.createFramebuffer();
  let accW = 0, accH = 0;
  function ensureAcc() {
    if (accW === cv.width && accH === cv.height) return; accW = cv.width; accH = cv.height;
    gl.bindTexture(gl.TEXTURE_2D, tAcc); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, accW, accH, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, tDep); gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, accW, accH, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbAcc);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tAcc, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tDep, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  }
  const pNorm = prog(QUAD_VS, `#version 300 es
  precision highp float; uniform sampler2D tAcc; out vec4 o;
  void main(){ vec4 a = texelFetch(tAcc, ivec2(gl_FragCoord.xy), 0);
    if (a.a < 1e-3) discard;
    vec3 c = a.rgb / a.a;
    o = vec4(c, smoothstep(.02, .25, a.a)); }`);

  // ---------- simulation step ----------
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const drag = { on: false, anchor: [0, 0, 0], cur: [0, 0, 0], target: [0, 0, 0], v: [0, 0, 0], r: .07 };
  function substep() {
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    // stress
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbS); gl.viewport(0, 0, T, T); gl.useProgram(pStress.p);
    bindTex(pStress, [['tF0', A.F0], ['tF1', A.F1], ['tF2', A.F2], ['tC0', A.C0], ['tC1', A.C1], ['tC2', A.C2], ['tPar', tPar]]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // P2G
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbG); gl.viewport(0, 0, GT, GT); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.useProgram(pP2G.p);
    bindTex(pP2G, [['tX', A.X], ['tV', A.V], ['tS0', tS[0]], ['tS1', tS[1]], ['tS2', tS[2]]]);
    gl.drawArraysInstanced(gl.POINTS, 0, N, 27); gl.disable(gl.BLEND);
    // grid
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbGV); gl.useProgram(pGrid.p); bindTex(pGrid, [['tG', tG]]);
    gl.uniform3fv(pGrid.u.cubP, meta.cuboids.flatMap(c => c.point)); gl.uniform3fv(pGrid.u.cubS, meta.cuboids.flatMap(c => c.size));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // G2P -> B.V, B.C
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbVC(B)); gl.viewport(0, 0, T, T); gl.useProgram(pG2P.p);
    bindTex(pG2P, [['tX', A.X], ['tGV', tGV], ['tRest', tRest]]);
    gl.uniform3fv(pG2P.u.uAnchor, drag.anchor); gl.uniform3fv(pG2P.u.uDragV, drag.v); gl.uniform1f(pG2P.u.uR, drag.r); gl.uniform1f(pG2P.u.uGrab, drag.on ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // advect -> B.X, B.F
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbXF(B)); gl.useProgram(pAdv.p);
    bindTex(pAdv, [['tX', A.X], ['tV', B.V], ['tC0', B.C0], ['tC1', B.C1], ['tC2', B.C2], ['tF0', A.F0], ['tF1', A.F1], ['tF2', A.F2]]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    [A, B] = [B, A];
  }

  // ---------- camera (sim coords: x right, y down, z into the scene) ----------
  const cam = { yaw: 0, pitch: 0, dist: 1.35, target: [1, 1, .9] };
  function viewProj() {
    const W = cv.width, H = cv.height, f = 1 / Math.tan(0.5 * 0.70), a = W / H, n = .05, fa = 10;
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    // camera looks along +z (into the tissue), y down in sim -> flip y for screen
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
  const readX = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, fbXF(A)); gl.readBuffer(gl.COLOR_ATTACHMENT0);
    const out = new Float32Array(T * T * 4); gl.readPixels(0, 0, T, T, gl.RGBA, gl.FLOAT, out); return out; };
  function pick(mx, my) {
    const { M } = viewProj(), X = readX(); let best = -1, bd = 1e9;
    for (let i = 0; i < N; i++) {
      if (X0[i * 4 + 3] < .5) continue;                                     // not on the reconstructed surface
      const s = project(M, [X[i * 4], X[i * 4 + 1], X[i * 4 + 2]]);
      const d2 = (s[0] - mx) ** 2 + (s[1] - my) ** 2;
      if (d2 < 18 * 18 && d2 + s[2] * 400 < bd) { bd = d2 + s[2] * 400; best = i; }   // prefer the closest to the camera
    }
    if (best < 0) return false;
    drag.anchor = [X0[best * 4], X0[best * 4 + 1], X0[best * 4 + 2]];
    drag.cur = [X[best * 4], X[best * 4 + 1], X[best * 4 + 2]]; drag.target = drag.cur.slice(); drag.depth = project(M, drag.cur)[2];
    return true;
  }
  function unproject(mx, my, depthW) {             // point on the plane facing the camera through the grabbed point
    const { eye, xA, yA, zA } = viewProj(), f = 1 / Math.tan(.35), a = cv.width / cv.height;
    const nx = (mx / cv.width * 2 - 1) * a / f, ny = (1 - my / cv.height * 2) / f;
    return [0, 1, 2].map(i => eye[i] + (xA[i] * nx + yA[i] * ny - zA[i]) * depthW);
  }

  // ---------- input ----------
  let mode = null, last = null;
  const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId); last = pos(e);
    if (e.button === 0 && !e.shiftKey && pick(...last)) { mode = 'drag'; drag.on = true; cv.style.cursor = 'grabbing'; }
    else mode = 'orbit';
  });
  cv.addEventListener('pointermove', e => {
    const p = pos(e);
    if (mode === 'drag') drag.target = unproject(p[0], p[1], drag.depth);
    else if (mode === 'orbit') { cam.yaw = Math.max(-1.1, Math.min(1.1, cam.yaw + (p[0] - last[0]) * .005)); cam.pitch = Math.max(-.8, Math.min(.8, cam.pitch + (p[1] - last[1]) * .005)); }
    last = p;
  });
  const up = () => { mode = null; drag.on = false; drag.v = [0, 0, 0]; cv.style.cursor = ''; };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); cam.dist = Math.max(1.2, Math.min(4, cam.dist * Math.exp(e.deltaY * .001))); }, { passive: false });
  let heat = 0, heatTarget = 0;
  document.getElementById('sim-reset').onclick = () => { A = mkState(); B = mkState(); drag.on = false; };
  const hb = document.getElementById('sim-heat');
  hb.onclick = () => { heatTarget = 1 - heatTarget; hb.setAttribute('aria-pressed', heatTarget ? 'true' : 'false'); };

  // ---------- loop ----------
  let visible = false;
  new IntersectionObserver(es => es.forEach(e => visible = e.isIntersecting)).observe(cv);
  function resize() { const r = cv.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(r.width * d), h = Math.round(r.height * d); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } }
  function frame() {
    requestAnimationFrame(frame);
    if (!visible) return;
    resize();
    const simT = DT * SUBSTEPS;
    if (drag.on) {                                 // move the grabbed region toward the cursor, speed-limited
      const d = drag.target.map((t, i) => t - drag.cur[i]), L = Math.hypot(...d), vmax = 1.5;
      const s = L > 1e-6 ? Math.min(vmax, L / (simT * 4)) / L : 0;
      drag.v = d.map(x => x * s); drag.cur = drag.cur.map((c, i) => c + drag.v[i] * simT);
    }
    for (let i = 0; i < SUBSTEPS; i++) substep();
    heat += (heatTarget - heat) * .12;
    ensureAcc();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbAcc); gl.viewport(0, 0, cv.width, cv.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(pDraw.p); bindTex(pDraw, [['tX', A.X], ['tCol', tCol], ['tPar', tPar], ['tRest', tRest]]);
    const { M } = viewProj();
    gl.uniformMatrix4fv(pDraw.u.uVP, false, M); gl.uniform1f(pDraw.u.uSize, 16.0 * cv.height / 600); gl.uniform1f(pDraw.u.uHeat, heat);
    gl.uniform3fv(pDraw.u.uAnchor, drag.anchor); gl.uniform1f(pDraw.u.uR, drag.r); gl.uniform1f(pDraw.u.uGrab, drag.on ? 1 : 0);
    // pass 1: depth of the front-most splats
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.colorMask(false, false, false, false);
    gl.uniform1f(pDraw.u.uPass, 0); gl.drawArrays(gl.POINTS, 0, N);
    // pass 2: blend all splats lying on that front surface
    gl.colorMask(true, true, true, true); gl.depthMask(false); gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform1f(pDraw.u.uPass, 1); gl.drawArrays(gl.POINTS, 0, N);
    gl.disable(gl.BLEND); gl.depthMask(true); gl.disable(gl.DEPTH_TEST);
    // pass 3: normalise to the canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, cv.width, cv.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(pNorm.p); bindTex(pNorm, [['tAcc', tAcc]]); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }
  msg.hidden = true;
  requestAnimationFrame(frame);
})().catch(e => { const m = document.getElementById('sim-msg'); m.textContent = 'The interactive demo could not start: ' + e.message; m.hidden = false; console.error(e); });
