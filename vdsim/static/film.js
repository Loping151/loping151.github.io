// VDSim overview film, rendered live with three.js on the EndoNeRF "pulling" clip.
// Real data: input frames, instrument masks, inpainted frames, smoothed matched depth of frame 0
// (larger = farther), the estimated Young's modulus projected onto the image, the MPM result along
// the tracked trajectory (baked from the release code), and the simulation renders.
import * as THREE from './film/three.min.js';

const out = document.getElementById('film'), octx = out.getContext('2d');   // 2D overlay (titles, captions)
const stage = out.closest('.stage'), statusEl = stage.querySelector('.film-status');
const W = out.width, H = out.height;
let holdShown = false;
const setStatus = t => { if (!statusEl) return; statusEl.textContent = t || ''; statusEl.hidden = !t; };
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); }
catch (e) {
  stage.classList.add('nogl');
  setStatus('The animated overview needs WebGL, which this browser has turned off. Restarting the browser usually brings it back.');
  throw e;
}
// the WebGL canvas sits under the overlay and is drawn at the displayed resolution
const glc = renderer.domElement; glc.className = 'film-gl'; out.parentNode.insertBefore(glc, out);
renderer.setPixelRatio(1);
const fitGL = () => {
  const d = Math.min(1.5, devicePixelRatio || 1);       // layout width (unaffected by the landscape rotation)
  const w = Math.round(Math.min(1920, Math.max(640, out.clientWidth * d)));
  renderer.setSize(w, Math.round(w * 9 / 16), false);
};
fitGL(); addEventListener('resize', fitGL);
glc.addEventListener('webglcontextlost', () => setStatus('The graphics context was lost; it usually comes back by itself.'));
glc.addEventListener('webglcontextrestored', () => setStatus(''));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const BG = new THREE.Color('#0c0e11');
renderer.setClearColor(BG);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(BG, 6, 14);
const camera = new THREE.PerspectiveCamera(32, W / H, .05, 50);

// ---------------- assets ----------------
const S = 'static/film/';
const mkVideo = src => { const v = document.createElement('video'); v.src = src; v.muted = true; v.loop = false; v.playsInline = true; v.preload = 'auto'; return v; };
// input frames on top and the instrument masks below, in one video so the two can never drift apart
const vIn = mkVideo(S + 'inmask.mp4');
const vSim = mkVideo('static/demo/1-1.mp4');
const vNew = [mkVideo('static/demo/1-2.mp4'), mkVideo('static/demo/1-3.mp4'), mkVideo('static/demo/1-4.mp4')];
[vSim, ...vNew].forEach(v => { v.preload = 'none'; });   // fetched in the background later, see onChapter
const vtex = v => { const t = new THREE.VideoTexture(v); t.colorSpace = THREE.SRGBColorSpace; return t; };
const tIn = vtex(vIn);
// last input frame with every instrument removed (the input stops on this frame)
const tClean = new THREE.TextureLoader().load(S + 'clean.jpg'); tClean.colorSpace = THREE.SRGBColorSpace;
const tStill = new THREE.TextureLoader().load(S + 'tex.jpg'); tStill.colorSpace = THREE.SRGBColorSpace;
await document.fonts.load('600 40px "Source Serif 4"').catch(() => {});
const [depthJ, trajJ] = await Promise.all([fetch(S + 'depth.json').then(r => r.json()), fetch(S + 'traj.json').then(r => r.json())]);
// MPM result along the tracked trajectory (release code, estimated parameters), as a displacement
// field over the image: field[frame][row][col] = scene-space offset of the surface at that pixel
const simInfo = { ready: false, w: 2, h: 2, frames: 1, data: null, src: [0], last: 62 };
const fieldIndex = f => {   // simulation frame -> index into the stored frames (piecewise linear)
  const a = simInfo.src; if (a.length < 2) return 0;
  let k = 0; while (k < a.length - 2 && a[k + 1] <= f) k++;
  return Math.min(a.length - 1, k + Math.max(0, Math.min(1, (f - a[k]) / (a[k + 1] - a[k]))));
};
const tDisp = new THREE.Data3DTexture(new Uint16Array(2 * 2 * 1 * 4), 2, 2, 1);
tDisp.format = THREE.RGBAFormat; tDisp.type = THREE.HalfFloatType; tDisp.magFilter = tDisp.minFilter = THREE.LinearFilter;
tDisp.unpackAlignment = 1; tDisp.needsUpdate = true;

// depth texture: rows reversed so that texture v=0 is the bottom of the image (same as the images)
const DW = depthJ.w, DH = depthJ.h;
const half = new Uint16Array(DW * DH * 4);
for (let j = 0; j < DH; j++) for (let i = 0; i < DW; i++) {
  const s = j * DW + i, d = ((DH - 1 - j) * DW + i) * 4;
  half[d] = THREE.DataUtils.toHalfFloat(depthJ.depth[s]);
  half[d + 1] = THREE.DataUtils.toHalfFloat(depthJ.grad[s]);
  half[d + 2] = THREE.DataUtils.toHalfFloat(depthJ.E ? depthJ.E[s] : .5);   // estimated Young's modulus (relative)
  half[d + 3] = THREE.DataUtils.toHalfFloat(1);
}
const tDepth = new THREE.DataTexture(half, DW, DH, THREE.RGBAFormat, THREE.HalfFloatType);
tDepth.flipY = false; tDepth.magFilter = tDepth.minFilter = THREE.LinearFilter; tDepth.needsUpdate = true;
const depthAt = (u, v) => { // u right, v down, in [0,1]
  const x = Math.min(DW - 1.001, Math.max(0, u * (DW - 1))), y = Math.min(DH - 1.001, Math.max(0, v * (DH - 1)));
  const i = x | 0, j = y | 0, fx = x - i, fy = y - j, d = depthJ.depth;
  const a = d[j * DW + i], b = d[j * DW + i + 1], c = d[(j + 1) * DW + i], e = d[(j + 1) * DW + i + 1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy;
};

// scene units: the image spans 2.5 x 2.0; larger depth goes away from the camera (-z)
const SX = 2.5, SY = 2.0, KZ = 0.75;
const toScene = (u, v, n) => new THREE.Vector3((u - .5) * SX, (.5 - v) * SY, -KZ * n);

const TN = trajJ.u.length;
const trajPts = trajJ.u.map((u, i) => toScene(u, trajJ.v[i], (trajJ.z[i] - depthJ.lo) / (depthJ.hi - depthJ.lo)));
const grabUV = new THREE.Vector2(trajJ.u[0], 1 - trajJ.v[0]);
const grab0 = toScene(trajJ.u[0], trajJ.v[0], depthAt(trajJ.u[0], trajJ.v[0]));
const trajOffset = grab0.clone().sub(trajPts[0]);
trajPts.forEach(p => p.add(trajOffset));

// ---------------- shared GLSL ----------------
const GLSL_COMMON = /* glsl */`
uniform sampler2D uDepth; uniform float uRelief; uniform float uTime;
uniform highp sampler3D uDisp; uniform float uFrame, uFrames, uDispAmp;
float heatField(vec2 uv){ return texture2D(uDepth, uv).b; }
vec3 heatTint(vec3 base, float e){   // softer (blue) / stiffer (red) than the initial value, over a desaturated tissue
  float g = dot(base, vec3(.3,.55,.15));
  vec3 n = mix(vec3(g), base, .35) * .9;
  vec3 hue = e < .5 ? vec3(.22,.48,.95) : vec3(.97,.36,.22);
  return mix(n, hue, clamp(abs(e - .5) * 2.4, 0., 1.) * .9);
}
vec3 ramp(float t){
  vec3 c0=vec3(.13,.23,.45), c1=vec3(.16,.55,.62), c2=vec3(.96,.86,.62), c3=vec3(.89,.33,.24);
  t=clamp(t,0.,1.)*3.;
  return t<1.?mix(c0,c1,t):t<2.?mix(c1,c2,t-1.):mix(c2,c3,t-2.);
}
vec3 depthRamp(float t){ // near: warm and bright, far: dark violet
  vec3 a=vec3(.99,.88,.60), b=vec3(.92,.40,.34), c=vec3(.40,.14,.46), d=vec3(.06,.05,.16);
  t=clamp(t,0.,1.)*3.;
  return t<1.?mix(a,b,t):t<2.?mix(b,c,t-1.):mix(c,d,t-2.);
}
vec3 simDisp(vec2 uv){ return texture(uDisp, vec3(uv.x, 1. - uv.y, (uFrame + .5) / uFrames)).xyz * uDispAmp; }
`;

// ---------------- surface ----------------
const surfU = {
  uDepth: { value: tDepth }, uRelief: { value: 0 }, uTime: { value: 0 },
  uDisp: { value: tDisp }, uFrame: { value: 0 }, uFrames: { value: 1 }, uDispAmp: { value: 0 },
  uIn: { value: tIn }, uMae: { value: tClean }, uStill: { value: tStill }, uMask: { value: tIn },
  uWipe: { value: 0 }, uStillMix: { value: 0 }, uMaskViz: { value: 0 }, uDepthViz: { value: 0 },
  uHeat: { value: 0 }, uOpacity: { value: 1 }, uLight: { value: 0 },
};
const surfMat = new THREE.ShaderMaterial({
  uniforms: surfU, transparent: true, side: THREE.DoubleSide,
  vertexShader: GLSL_COMMON + /* glsl */`
    varying vec2 vUv; varying vec3 vPos; varying float vD;
    void main(){
      vUv = uv; float d = texture2D(uDepth, uv).r; vD = d;
      vec3 p = position; p.z = -${KZ.toFixed(2)} * d * uRelief;
      p += simDisp(uv) * uRelief;
      vPos = p;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.);
    }`,
  fragmentShader: GLSL_COMMON + /* glsl */`
    uniform sampler2D uIn, uMae, uStill, uMask;
    uniform float uWipe, uStillMix, uMaskViz, uDepthViz, uHeat, uOpacity, uLight;
    varying vec2 vUv; varying vec3 vPos; varying float vD;
    void main(){
      vec3 cin = texture2D(uIn, vec2(vUv.x, max(.5 + .5 * vUv.y, .5005))).rgb;     // top half: input frame
      float m = texture2D(uMask, vec2(vUv.x, min(.5 * vUv.y, .4995))).r;            // bottom half: its mask
      vec3 cmae = texture2D(uMae, vUv).rgb, cst = texture2D(uStill, vUv).rgb;
      float wipe = smoothstep(uWipe-.02, uWipe+.02, vUv.x);
      vec3 c = mix(cmae, cin, wipe);
      c = mix(c, cst, uStillMix);
      c = mix(c, mix(c, vec3(.45,.95,.65), .55), m*uMaskViz*step(.5,wipe));
      float edge = (1.-smoothstep(0.,.006,abs(vUv.x-uWipe)))*step(.001,uWipe)*step(uWipe,.999);
      c += vec3(1.,.75,.55)*edge*1.2;
      c = mix(c, depthRamp(vD), uDepthViz);
      c = mix(c, heatTint(c, heatField(vUv)), uHeat);
      vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));
      vec3 L = normalize(vec3(-.35,.45,.85));
      float l = .55 + .45*max(dot(n, L),0.);
      float spec = pow(max(dot(reflect(-L,n), vec3(0,0,1)),0.), 24.);
      c = mix(c, c*l*1.15 + spec*.22, uLight);
      gl_FragColor = vec4(c, uOpacity);
      #include <colorspace_fragment>
    }`,
});
const surf = new THREE.Mesh(new THREE.PlaneGeometry(SX, SY, 320, 256), surfMat);
scene.add(surf);
// the tissue continues beyond the field of view: an apron around the image that follows the depth and
// the simulated motion of the image border, blurred and darker, so a moving border never uncovers a void
const APRON = 1.35;
const backU = Object.assign({}, surfU, { uBack: { value: 0 } });
const backMat = new THREE.ShaderMaterial({
  uniforms: backU, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,   // sits just behind the image mesh
  vertexShader: GLSL_COMMON + `varying vec2 vUv; varying vec3 vPos;
    void main(){ vUv = (uv - .5) * ${APRON} + .5; vec2 c = clamp(vUv, .0, 1.);
      vec3 p = position; p.z = -${KZ.toFixed(2)} * texture2D(uDepth, c).r; p += simDisp(c);
      vPos = p; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.); }`,
  fragmentShader: GLSL_COMMON + `uniform sampler2D uStill; uniform float uBack; varying vec2 vUv; varying vec3 vPos;
    void main(){ float o = length(max(abs(vUv - .5) - .5, 0.));
      if (all(lessThan(abs(vUv - .5), vec2(.49))) || uBack < .5) discard;     // overlaps the image border a little
      vec3 c = texture2D(uStill, clamp(vUv, .002, .998), 3. + o * 40.).rgb * (1. - .72 * min(1., o * 7.));
      vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));
      c *= (.55 + .45 * abs(dot(n, normalize(vec3(-.35, .45, .85))))) * 1.1;
      gl_FragColor = vec4(c, 1.);
      #include <colorspace_fragment>
    }`,
});
const back = new THREE.Mesh(new THREE.PlaneGeometry(SX * APRON, SY * APRON, 224, 180), backMat);
back.visible = false; scene.add(back);

// ---------------- 3D Gaussians of the reconstruction, splatted as in 3DGS ----------------
// The canonical model (all surface Gaussians and a subset of the thickened interior) is placed in
// the film's image-and-depth space: centres through the camera projection, covariances through
// its Jacobian. Each Gaussian is drawn as a projected 2D ellipse, sorted back to front.
const LAYERS = 8, ST = 512;     // splat data textures are ST wide
const partU = {
  uDepth: { value: tDepth }, uTime: { value: 0 },
  uDisp: surfU.uDisp, uFrame: surfU.uFrame, uFrames: surfU.uFrames, uDispAmp: surfU.uDispAmp,
  uOpacity: { value: 0 }, uScatter: { value: 1 }, uLayers: { value: 0 }, uHeat: { value: 0 },
  uA: { value: null }, uB: { value: null }, uC: { value: null }, uK: { value: null }, uNSurf: { value: 0 }, uView: { value: new THREE.Vector2(1, 1) },
};
const sGeo = new THREE.InstancedBufferGeometry();
sGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
sGeo.setIndex([0, 1, 2, 2, 1, 3]);
const partMat = new THREE.ShaderMaterial({
  uniforms: partU, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,   // the ellipse basis may flip the winding
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  vertexShader: GLSL_COMMON + /* glsl */`
    uniform sampler2D uA, uB, uC, uK; uniform vec2 uView; uniform float uOpacity, uScatter, uLayers, uHeat, uNSurf;
    attribute float aIdx;
    varying vec3 vCol; varying vec2 vPos; varying float vOp;
    void main(){
      int id = int(aIdx + .5); ivec2 p = ivec2(id % ${ST}, id / ${ST});
      vec4 A = texelFetch(uA, p, 0), B = texelFetch(uB, p, 0), C = texelFetch(uC, p, 0), K = texelFetch(uK, p, 0);
      float appear = float(id) < uNSurf ? 1. : clamp(uLayers - C.w, 0., 1.);
      float op = A.w * appear * uOpacity;
      if (op < .004) { gl_Position = vec4(0., 0., 2., 1.); return; }
      vec2 uv = vec2(A.x / ${SX.toFixed(2)} + .5, A.y / ${SY.toFixed(2)} + .5);
      vec3 x = A.xyz;
      x.z = mix(-${KZ.toFixed(2)} * texture(uDepth, uv).r, x.z, appear);     // interior Gaussians grow inward from the surface
      vec3 r = fract(sin(vec3(float(id)) * vec3(12.9898, 78.233, 37.719)) * 43758.5453);
      x += (r - .5) * vec3(1.4, 1.2, 2.4) * uScatter + vec3(0., 0., .6) * uScatter * r.x;
      x += simDisp(uv);
      vec4 t = modelViewMatrix * vec4(x, 1.);
      float tz = -t.z;
      if (tz < .05) { gl_Position = vec4(0., 0., 2., 1.); return; }
      vec4 clip = projectionMatrix * t;
      float fx = projectionMatrix[0][0] * uView.x * .5, fy = projectionMatrix[1][1] * uView.y * .5;
      mat3 J = mat3(fx / tz, 0., 0.,   0., fy / tz, 0.,   fx * t.x / (tz * tz), fy * t.y / (tz * tz), 0.);
      mat3 T2 = J * mat3(modelViewMatrix);
      mat3 S = mat3(B.x, B.y, B.z,  B.y, B.w, C.x,  B.z, C.x, C.y);
      mat3 c2 = T2 * S * transpose(T2);
      float a = c2[0][0] + .3, b = c2[0][1], c = c2[1][1] + .3;           // + 0.3 px low-pass, as in 3DGS
      float mid = .5 * (a + c), rad = length(vec2(.5 * (a - c), b));
      float l1 = mid + rad, l2 = max(mid - rad, .1), cap = .1 * uView.y;
      vec2 v1 = normalize(abs(b) > 1e-8 ? vec2(b, l1 - a) : (a >= c ? vec2(1., 0.) : vec2(0., 1.)));
      vec2 major = min(sqrt(2. * l1), cap) * v1, minor = min(sqrt(2. * l2), cap) * vec2(v1.y, -v1.x);
      vec2 corner = position.xy * 2.;
      gl_Position = vec4(clip.xy / clip.w + (corner.x * major + corner.y * minor) / uView * 2., clip.z / clip.w, 1.);
      vPos = corner;
      vCol = mix(K.rgb, heatTint(K.rgb, C.z), uHeat);
      vOp = op;
    }`,
  fragmentShader: /* glsl */`
    varying vec3 vCol; varying vec2 vPos; varying float vOp;
    void main(){
      float A = -dot(vPos, vPos); if (A < -4.) discard;
      float al = min(.99, exp(A) * vOp); if (al < 1. / 255.) discard;
      gl_FragColor = vec4(vCol * al, al);       // colours stay in display space, blended as in 3DGS
    }`,
});
const parts = new THREE.Mesh(sGeo, partMat);
parts.frustumCulled = false; parts.renderOrder = 2; parts.visible = false; scene.add(parts);
const splat = { ready: false, n: 0, nSurf: 0, pos: null, order: null, attr: null, keys: null, model: 0, modelSurf: 0 };
const dtex = (data, type, h) => { const t = new THREE.DataTexture(data, ST, h, THREE.RGBAFormat, type); t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t; };
function loadSplats() {
  if (loadSplats.started || !window.vdsimTissue) return; loadSplats.started = true;
  window.vdsimTissue().then(({ meta, P, G, COLS }) => {
    const N = meta.n, cam = meta.camera, k = 1 / cam.scale, tx = 2 * Math.tan(cam.fovx / 2), ty = 2 * Math.tan(cam.fovy / 2), zr = depthJ.hi - depthJ.lo;
    const SH = Math.ceil(N / ST), A = new Float32Array(ST * SH * 4), B = new Float32Array(ST * SH * 4), C = new Float32Array(ST * SH * 4), K = new Uint8Array(ST * SH * 4);
    const lE0 = Math.log(2.8e4), lE1 = Math.log(9.1e4), keys = new Float32Array(N - meta.n_surface), db = [];
    const gradAt = (u, v) => { const i = Math.min(DW - 1, Math.max(0, Math.round(u * (DW - 1)))), j = Math.min(DH - 1, Math.max(0, Math.round(v * (DH - 1)))); return depthJ.grad[j * DW + i]; };
    for (let i = 0; i < N; i++) {
      const X = (P[i * 8] - 1) * k + cam.mean[0], Y = (P[i * 8 + 1] - 1) * k + cam.mean[1], Z = (P[i * 8 + 2] - 1) * k + cam.mean[2];
      const u = X / (Z * tx) + .5, v = Y / (Z * ty) + .5, n = (Z - depthJ.lo) / zr;
      A[i * 4] = (u - .5) * SX; A[i * 4 + 1] = (.5 - v) * SY; A[i * 4 + 2] = -KZ * n; A[i * 4 + 3] = G[i * 8 + 6];
      // Jacobian of (sim -> camera -> film space); film covariance = J Sigma J^T
      const j00 = SX / (Z * tx) * k, j02 = -SX * X / (Z * Z * tx) * k, j11 = -SY / (Z * ty) * k, j12 = SY * Y / (Z * Z * ty) * k, j22 = -KZ / zr * k;
      const g = i * 8, sxx = G[g], sxy = G[g + 1], sxz = G[g + 2], syy = G[g + 3], syz = G[g + 4], szz = G[g + 5];
      B[i * 4] = j00 * j00 * sxx + 2 * j00 * j02 * sxz + j02 * j02 * szz;            // xx
      B[i * 4 + 1] = j00 * (j11 * sxy + j12 * sxz) + j02 * (j11 * syz + j12 * szz);   // xy
      B[i * 4 + 2] = j22 * (j00 * sxz + j02 * szz);                                   // xz
      B[i * 4 + 3] = j11 * j11 * syy + 2 * j11 * j12 * syz + j12 * j12 * szz;         // yy
      C[i * 4] = j22 * (j11 * syz + j12 * szz);                                       // yz
      C[i * 4 + 1] = j22 * j22 * szz;                                                  // zz
      C[i * 4 + 2] = (Math.log(P[i * 8 + 7]) - lE0) / (lE1 - lE0);                     // estimated E, .5 = initial value
      if (i >= meta.n_surface) db.push([i, n - depthAt(u, v), gradAt(u, v)]);
      K[i * 4] = COLS[i * 3]; K[i * 4 + 1] = COLS[i * 3 + 1]; K[i * 4 + 2] = COLS[i * 3 + 2]; K[i * 4 + 3] = 255;
    }
    // thickening order: shallow interior first, and flat (low depth gradient) regions first
    const ds = db.map(d => d[1]).sort((a, b) => a - b), hi = Math.max(1e-6, ds[Math.floor(ds.length * .95)]);
    db.forEach(([i, d, gr], j) => { const key = Math.min(1, Math.max(0, d / hi)) * (LAYERS - 1) + gr * .9 - 1; C[i * 4 + 3] = key; keys[j] = key; });
    partU.uA.value = dtex(A, THREE.FloatType, SH); partU.uB.value = dtex(B, THREE.FloatType, SH); partU.uC.value = dtex(C, THREE.FloatType, SH); partU.uK.value = dtex(K, THREE.UnsignedByteType, SH);
    partU.uNSurf.value = meta.n_surface;
    const order = new Float32Array(N); for (let i = 0; i < N; i++) order[i] = i;
    const attr = new THREE.InstancedBufferAttribute(order, 1); attr.setUsage(THREE.DynamicDrawUsage);
    sGeo.setAttribute('aIdx', attr); sGeo.instanceCount = N;
    Object.assign(splat, { ready: true, n: N, nSurf: meta.n_surface, pos: A, order, attr, keys, model: meta.n_model || N, modelSurf: meta.n_model_surface || meta.n_surface });
  }).catch(e => console.error('tissue model', e));
}
const sortCount = new Uint32Array(65536);
let sortDepth = null, sortKey = null;
function sortSplats() {     // back to front along the camera's view direction (16-bit counting sort)
  const N = splat.n, A = splat.pos, m = camera.matrixWorldInverse.elements;
  if (!sortDepth) { sortDepth = new Float32Array(N); sortKey = new Uint16Array(N); }
  let lo = 1e9, hi = -1e9;
  for (let i = 0; i < N; i++) { const z = m[2] * A[i * 4] + m[6] * A[i * 4 + 1] + m[10] * A[i * 4 + 2]; sortDepth[i] = z; if (z < lo) lo = z; if (z > hi) hi = z; }
  const sc = 65535 / Math.max(1e-6, hi - lo); sortCount.fill(0);
  for (let i = 0; i < N; i++) { const kk = (sortDepth[i] - lo) * sc | 0; sortKey[i] = kk; sortCount[kk]++; }   // most negative view z = farthest first
  for (let i = 1; i < 65536; i++) sortCount[i] += sortCount[i - 1];
  const o = splat.order; for (let i = N - 1; i >= 0; i--) o[--sortCount[sortKey[i]]] = i;
  splat.attr.needsUpdate = true;
}
const interiorShown = L => { let s = 0; const ks = splat.keys; if (!ks) return 0; for (let i = 0; i < ks.length; i++) s += Math.min(1, Math.max(0, L - ks[i])); return ks.length ? s / ks.length : 0; };

// ---------------- MPM domain ----------------
const boxMat = new THREE.LineBasicMaterial({ color: 0xee8a6c, transparent: true, opacity: 0 });
const boxL = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(SX * 1.06, SY * 1.06, 1.3)), boxMat);
boxL.position.z = -.45; scene.add(boxL);
let gridL; const gridMat = new THREE.LineBasicMaterial({ color: 0x8fb8d8, transparent: true, opacity: 0 });
{
  const g = [];
  for (let i = 0; i <= 10; i++) { const x = (i / 10 - .5) * SX * 1.06; g.push(x, -SY * .53, -1.1, x, SY * .53, -1.1); }
  for (let i = 0; i <= 8; i++) { const y = (i / 8 - .5) * SY * 1.06; g.push(-SX * .53, y, -1.1, SX * .53, y, -1.1); }
  const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(g, 3));
  gridL = new THREE.LineSegments(gg, gridMat); scene.add(gridL);
}

// ---------------- trajectory tube + contact point ----------------
const curve = new THREE.CatmullRomCurve3(trajPts);
const tubeMat = new THREE.ShaderMaterial({
  uniforms: { uDraw: { value: 0 }, uOpacity: { value: 0 } }, transparent: true, depthTest: false,
  vertexShader: `varying float vT; void main(){ vT = uv.x; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform float uDraw, uOpacity; varying float vT;
    void main(){ if (vT > uDraw) discard; gl_FragColor = vec4(mix(vec3(.36,.62,1.), vec3(1.,.55,.4), vT), uOpacity); }`,
});
const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 240, .012, 10, false), tubeMat);
tube.renderOrder = 5; scene.add(tube);
const glowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.2, 'rgba(140,190,255,.9)'); r.addColorStop(1, 'rgba(60,120,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c);
})();
const probe = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthTest: false, blending: THREE.AdditiveBlending, opacity: 0 }));
probe.scale.set(.18, .18, 1); probe.renderOrder = 6; scene.add(probe);

// ---------------- baked simulation field ----------------
const dispAt = (u, v, f) => {   // CPU sample of the field (u right, v down, f frame), same filtering as the GPU
  const r = new THREE.Vector3(); if (!simInfo.ready) return r;
  const { w, h, frames, data, scale } = simInfo;
  const x = Math.min(w - 1.001, Math.max(0, u * w - .5)), y = Math.min(h - 1.001, Math.max(0, v * h - .5)), z = Math.min(frames - 1.001, Math.max(0, f));
  const i = x | 0, j = y | 0, k = z | 0, fx = x - i, fy = y - j, fz = z - k;
  for (const [dk, wk] of [[0, 1 - fz], [1, fz]]) for (const [dj, wj] of [[0, 1 - fy], [1, fy]]) for (const [di, wi] of [[0, 1 - fx], [1, fx]]) {
    const o = (((k + dk) * h + j + dj) * w + i + di) * 3, ww = wk * wj * wi * scale / 32767;
    r.x += data[o] * ww; r.y += data[o + 1] * ww; r.z += data[o + 2] * ww;
  }
  return r;
};
const grabDisp = f => dispAt(trajJ.u[0], trajJ.v[0], f);
function loadSimField() {
  if (loadSimField.started) return; loadSimField.started = true;
  Promise.all([fetch(S + 'sim.json').then(r => r.json()), fetch(S + 'sim.i16').then(r => r.arrayBuffer())]).then(([j, ab]) => {
    const buf = new Int16Array(ab), n = j.w * j.h * j.frames, half = new Uint16Array(n * 4), k = j.scale / 32767;
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) half[i * 4 + c] = THREE.DataUtils.toHalfFloat(buf[i * 3 + c] * k);
    const t = new THREE.Data3DTexture(half, j.w, j.h, j.frames);
    t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.magFilter = t.minFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
    surfU.uDisp.value = t; surfU.uFrames.value = j.frames;
    Object.assign(simInfo, { ready: true, w: j.w, h: j.h, frames: j.frames, scale: j.scale, data: buf, src: j.src_frames, last: j.src_frames[j.src_frames.length - 1] });
    const pts = []; for (let f = 0; f <= 62; f += 2) pts.push(grab0.clone().add(grabDisp(fieldIndex(f))));   // path of the grabbed point while held
    tube.geometry.dispose(); tube.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 240, .012, 10, false);
  }).catch(e => console.error('simulation field', e));
}

// ---------------- spring–dashpot glyphs ----------------
const gTex = (() => {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128; const g = c.getContext('2d');
  g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = '#f4efe8'; g.beginPath(); g.moveTo(10, 64); g.lineTo(40, 64); g.moveTo(216, 64); g.lineTo(246, 64);
  g.moveTo(40, 34); g.lineTo(40, 94); g.moveTo(216, 34); g.lineTo(216, 94); g.stroke();
  g.strokeStyle = '#ffb547'; g.beginPath(); g.moveTo(40, 38);
  for (let k = 0; k <= 10; k++) g.lineTo(56 + k * 14, k % 2 ? 22 : 54); g.lineTo(216, 38); g.stroke();
  g.strokeStyle = '#7fdc8c'; g.beginPath(); g.moveTo(40, 92); g.lineTo(110, 92); g.moveTo(110, 76); g.lineTo(110, 108);
  g.moveTo(96, 72); g.lineTo(160, 72); g.moveTo(96, 112); g.lineTo(160, 112); g.moveTo(160, 72); g.lineTo(160, 112); g.moveTo(160, 92); g.lineTo(216, 92); g.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const glyphs = [[.28, .3], [.7, .62], [.35, .72], [.6, .82]].map(([u, v]) => {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: gTex, transparent: true, depthTest: false, opacity: 0 }));
  s.scale.set(.42, .21, 1); s.position.copy(toScene(u, v, depthAt(u, v))).add(new THREE.Vector3(0, 0, .12));
  s.renderOrder = 7; scene.add(s); return s;
});

// ---------------- result panels ----------------
const panels = [vSim, ...vNew].map(v => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 1.0), new THREE.MeshBasicMaterial({ map: vtex(v), transparent: true, opacity: 0, side: THREE.DoubleSide }));
  scene.add(m); return m;
});

// ---------------- timeline ----------------
const CH = [
  ['Title', 4], ['Input', 5.5], ['Inpainting', 4], ['Depth', 6], ['Gaussians', 6], ['Thickening', 6],
  ['Physics', 7], ['Simulation', 9], ['Results', 8], ['End', 4],
];
const T0 = []; let TOT = 0; CH.forEach(c => { T0.push(TOT); TOT += c[1]; });
const ease = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
const e01 = (t, a, b) => ease((t - a) / (b - a));
const lerp = (a, b, t) => a + (b - a) * t;

const rig = {};
const CAM = {
  front: { r: 4.1, az: 0, el: 0, tx: 0, ty: 0, tz: -.3 },
  frontNear: { r: 3.5, az: 0, el: 0, tx: 0, ty: 0, tz: -.3 },
  wide: { r: 5.6, az: 0, el: .02, tx: 0, ty: 0, tz: -.6 },
  oblique: { r: 3.9, az: -.62, el: .30, tx: 0, ty: -.05, tz: -.4 },
  oblique2: { r: 3.9, az: -.12, el: .20, tx: 0, ty: -.05, tz: -.4 },
  side: { r: 3.7, az: -1.05, el: .16, tx: .05, ty: -.05, tz: -.5 },
  top: { r: 4.4, az: .38, el: .24, tx: -.25, ty: 0, tz: -.4 },
  grab: { r: 3.1, az: .55, el: .22, tx: .1, ty: .1, tz: -.2 },
  grab2: { r: 3.2, az: -.25, el: .22, tx: .1, ty: .1, tz: -.2 },
  panels: { r: 4.6, az: 0, el: 0, tx: 0, ty: 0, tz: 0 },
  far: { r: 5.4, az: 0, el: 0, tx: 0, ty: 0, tz: 0 },
};
const setRig = () => {};   // camera follows the global path below
const K = (t, r, az, el, tx = 0, ty = 0, tz = -.4) => ({ t, c: { r, az, el, tx, ty, tz } });
const PATH = [
  K(0, 5.6, .30, .10, 0, 0, -.6), K(3.6, 4.15, .06, .02, 0, 0, -.3), K(7, 3.45, 0, 0, 0, 0, -.3), K(11, 3.7, -.04, .01, 0, 0, -.3),
  K(14, 3.75, -.12, .06), K(17.5, 3.75, -.58, .28, 0, -.05), K(21.5, 3.35, -.28, .20, .05, -.05), K(25.5, 3.4, -.72, .18, .05, -.05, -.45),
  K(29.5, 3.55, -1.02, .16, .05, -.05, -.5), K(33.5, 4.05, .05, .26, -.2, 0, -.4), K(38, 4.25, .36, .24, -.25, 0, -.4),
  K(40.6, 2.7, .12, .04, 0, .1, -.3), K(44.2, 2.5, .30, .06, .04, .13, -.3), K(47, 2.6, .44, .08, .05, .1, -.3), K(49.5, 4.6, 0, 0, 0, 0, 0), K(55, 4.75, 0, 0, 0, 0, 0), K(59.5, 5.6, .30, .10, 0, 0, -.6),
];
function cameraAt(T) {
  let i = 0; while (i < PATH.length - 2 && PATH[i + 1].t <= T) i++;
  const p0 = PATH[Math.max(0, i - 1)], p1 = PATH[i], p2 = PATH[i + 1], p3 = PATH[Math.min(PATH.length - 1, i + 2)];
  const u = Math.min(1, Math.max(0, (T - p1.t) / (p2.t - p1.t)));
  for (const k in p1.c) {   // Catmull-Rom with tangents scaled to the segment length
    const d1 = p2.t - p1.t, m1 = (p2.c[k] - p0.c[k]) / Math.max(1e-6, p2.t - p0.t) * d1, m2 = (p3.c[k] - p1.c[k]) / Math.max(1e-6, p3.t - p1.t) * d1;
    const u2 = u * u, u3 = u2 * u;
    rig[k] = (2 * u3 - 3 * u2 + 1) * p1.c[k] + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2.c[k] + (u3 - u2) * m2;
  }
}
function placeCamera() {
  camera.position.set(rig.tx + rig.r * Math.sin(rig.az) * Math.cos(rig.el), rig.ty + rig.r * Math.sin(rig.el), rig.tz + rig.r * Math.cos(rig.az) * Math.cos(rig.el));
  camera.lookAt(rig.tx, rig.ty, rig.tz);
}

const st = {};
function reset() {
  Object.assign(st, { panelA: undefined, title: 0, caption: null, counter: null, params: 0, loss: 0, losses: 0, end: 0 });
  surfU.uRelief.value = 0; surfU.uWipe.value = 0; surfU.uStillMix.value = 0; surfU.uMaskViz.value = 0;
  surfU.uDepthViz.value = 0; surfU.uHeat.value = 0; surfU.uOpacity.value = 1; surfU.uLight.value = 0; surfU.uDispAmp.value = 0; surfU.uFrame.value = 0;
  partU.uOpacity.value = 0; partU.uScatter.value = 1; partU.uLayers.value = 0; partU.uHeat.value = 0;
  boxMat.opacity = gridMat.opacity = 0; tubeMat.uniforms.uOpacity.value = 0; tubeMat.uniforms.uDraw.value = 0;
  probe.material.opacity = 0; glyphs.forEach(g => g.material.opacity = 0); panels.forEach(p => { p.material.opacity = 0; p.visible = false; });
}

const scenes = [
  (t, d) => { setRig(CAM.wide, CAM.front, t / d); surfU.uOpacity.value = .35 + .65 * e01(t, d - 1.6, d);
    st.title = e01(t, .3, 1.2) * (1 - e01(t, d - .9, d - .1)); },
  (t, d) => { setRig(CAM.front, CAM.frontNear, t / d);
    surfU.uMaskViz.value = e01(t, 1.2, 2.2) * (.7 + .3 * Math.sin(t * 5));
    st.caption = ['01', 'Input', 'A monocular surgical video; instruments are segmented from one box prompt.']; },
  (t, d) => { setRig(CAM.frontNear, CAM.front, t / d);
    surfU.uMaskViz.value = .8 * (1 - e01(t, 2.6, 3.4)); surfU.uWipe.value = e01(t, .3, 3.2) * 1.0001;
    st.caption = ['02', 'Inpainting', 'Instruments are removed so that the tissue can be reconstructed.']; },
  (t, d) => { surfU.uWipe.value = 1.0001; surfU.uStillMix.value = e01(t, .8, 1.1);   // switch to the frame-0 texture under the depth colours
    surfU.uDepthViz.value = e01(t, .1, .8) * (1 - e01(t, 4.2, 5.4));
    surfU.uRelief.value = e01(t, 1.3, 3.8); surfU.uLight.value = e01(t, 1.3, 3.8);
    setRig(CAM.front, CAM.oblique, e01(t, 1.2, d));
    st.caption = ['03', 'Depth', 'Monocular depth, aligned to the scene, gives the tissue its shape.']; },
  (t, d) => { surfU.uWipe.value = 1.0001; surfU.uStillMix.value = 1; surfU.uRelief.value = 1; surfU.uLight.value = 1;
    surfU.uOpacity.value = 1 - e01(t, .6, 2.4);
    partU.uOpacity.value = e01(t, 0, 1.2); partU.uScatter.value = 1 - e01(t, .2, 3.4);
    setRig(CAM.oblique, CAM.oblique2, t / d); st.losses = e01(t, 2.6, 3.4);
    st.caption = ['04', 'Canonical 3D Gaussians', 'Multi-stage optimization with trajectory and geometry regularization keeps the scene consistent.']; },
  (t, d) => { surfU.uOpacity.value = 0; surfU.uRelief.value = 1; partU.uOpacity.value = 1; partU.uScatter.value = 0;
    partU.uLayers.value = (LAYERS + 1) * e01(t, .6, 4.6);
    setRig(CAM.oblique2, CAM.side, e01(t, 0, 3.5));
    st.counter = Math.round(splat.modelSurf + (splat.model - splat.modelSurf) * interiorShown(partU.uLayers.value));   // counts of the full model
    st.caption = ['05', 'Depth-guided surface thickening', 'Flat surface regions are thickened first, giving MPM a volume to simulate.']; },
  (t, d) => { surfU.uOpacity.value = 0; partU.uOpacity.value = 1; partU.uScatter.value = 0; partU.uLayers.value = LAYERS + 1;
    partU.uHeat.value = e01(t, .8, 2.2);
    boxMat.opacity = .85 * e01(t, 0, 1); gridMat.opacity = .35 * e01(t, .3, 1.3);
    setRig(CAM.side, CAM.top, e01(t, 0, d));
    glyphs.forEach((g, k) => { g.material.opacity = e01(t, 1.8 + k * .3, 2.4 + k * .3); g.scale.set(.42 * (1 + .08 * Math.sin(t * 5 + k)), .21, 1); });
    st.params = e01(t, 1.2, 4.5); st.loss = e01(t, 2, d - .3);
    st.caption = ['06', 'Physical parameter estimation', 'E, ν, η and γ are estimated for every particle with differentiable MPM.']; },
  (t, d) => { // the surface is shown as a continuous textured mesh so that no gaps appear
    surfU.uStillMix.value = 1; surfU.uWipe.value = 1.0001; surfU.uRelief.value = 1; surfU.uLight.value = .35;
    surfU.uOpacity.value = e01(t, .6, 1.8); partU.uScatter.value = 0; partU.uLayers.value = LAYERS + 1;
    partU.uOpacity.value = 1 - e01(t, 1.2, 2.0);
    partU.uHeat.value = 1 - e01(t, .2, 1.8);
    glyphs.forEach(g => g.material.opacity = 1 - e01(t, 0, .8)); st.params = 1; st.panelA = 1 - e01(t, 0, .8); st.loss = 1;
    boxMat.opacity = .85 * (1 - e01(t, 0, 1.2)); gridMat.opacity = .35 * (1 - e01(t, 0, 1));
    // the MPM result frame by frame: the instrument pulls along the tracked trajectory (frames 0-62),
    // then lets go and the tissue springs back with its estimated parameters, shown in real time
    const pull = Math.min(1, Math.max(0, (t - 1.2) / 4.4)), f = t < 5.6 ? 62 * pull : 62 + (simInfo.last - 62) * Math.min(1, (t - 5.6) / 1.8);
    surfU.uFrame.value = fieldIndex(f); surfU.uDispAmp.value = 1 - e01(t, 7.4, 8.9);
    tubeMat.uniforms.uDraw.value = Math.max(.002, pull); tubeMat.uniforms.uOpacity.value = e01(t, .4, 1) * (1 - e01(t, 6.0, 7.2));
    probe.material.opacity = e01(t, .4, 1) * (1 - e01(t, 5.55, 5.85));            // the instrument releases the tissue
    probe.position.copy(grab0).add(grabDisp(fieldIndex(Math.min(f, 62))));
    st.caption = ['07', 'Simulation', 'The tracked instrument trajectory drives the tissue, which answers with its own material.']; },
  (t, d) => { const o = e01(t, 0, .9);
    surfU.uStillMix.value = 1; surfU.uWipe.value = 1.0001; surfU.uRelief.value = 1; surfU.uLight.value = .35;
    surfU.uOpacity.value = 1 - o; partU.uOpacity.value = 0;
    setRig(CAM.grab2, CAM.panels, e01(t, 0, 2));
    panels.forEach((p, k) => {
      const a = e01(t, .6 + k * .35, 1.6 + k * .35); p.material.opacity = a;
      p.visible = a > .01 && [vSim, ...vNew][k].readyState >= 2;
      const ang = (k - 1.5) * .38 + .05 * Math.sin(t * .6);   // panels rise into place in front of the tissue
      p.position.set(Math.sin(ang) * 3.4, .05 + .03 * Math.sin(t + k) - (1 - a) * .35, Math.cos(ang) * 3.4 - 3.4 + .25);
      p.rotation.y = ang;
    });
    st.caption = ['08', 'New interactions', 'With the estimated parameters, the tissue can be pushed, pulled and lifted anywhere.']; },
  (t, d) => { surfU.uOpacity.value = 0;
    panels.forEach((p, k) => { p.material.opacity = 1 - e01(t, 0, .8); p.visible = p.material.opacity > .01 && [vSim, ...vNew][k].readyState >= 2; });
    setRig(CAM.panels, CAM.far, t / d); st.end = e01(t, .4, 1.2); },
];

// ---------------- 2D overlay ----------------
const FONT = '"Source Serif 4",Georgia,serif', SANS = 'system-ui,-apple-system,"Segoe UI",sans-serif';
const ACC = '#ee8a6c', INK = '#f6f1ea', SOFT = '#cfc8bd', MUTE = '#a7a094';
function sub(base, idx, x, y, size, col) {
  octx.fillStyle = col; octx.font = `italic ${size}px ${FONT}`; octx.fillText(base, x, y);
  const w = octx.measureText(base).width; octx.font = `italic ${Math.round(size * .62)}px ${FONT}`; octx.fillText(idx, x + w + 2, y + size * .25);
}
let capLift = 0;
function overlay(i, t) {
  const o = octx;
  const g = o.createRadialGradient(W / 2, H / 2, H * .35, W / 2, H / 2, H * .95);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.55)'); o.fillStyle = g; o.fillRect(0, 0, W, H);
  if (st.title > 0) {
    o.save(); o.globalAlpha = st.title; o.textAlign = 'center';
    o.fillStyle = 'rgba(8,10,13,.45)'; o.fillRect(0, 0, W, H);
    o.font = `italic 400 26px ${FONT}`; o.fillStyle = SOFT; o.fillText('IEEE Transactions on Medical Imaging, 2026', W / 2, H / 2 - 96);
    o.font = `600 150px ${FONT}`; o.fillStyle = INK; o.fillText('VDSim', W / 2, H / 2 + 30);
    o.font = `400 34px ${FONT}`; o.fillStyle = SOFT; o.fillText('Tissue deformation simulation from a monocular surgical video', W / 2, H / 2 + 92);
    o.restore();
  }
  if (st.end > 0) {
    o.save(); o.globalAlpha = st.end; o.textAlign = 'center';
    o.font = `600 112px ${FONT}`; o.fillStyle = INK; o.fillText('VDSim', W / 2, H / 2 + 10);
    o.font = `400 26px ${FONT}`; o.fillStyle = SOFT; o.fillText('Kailing Wang · Chen Yang · Keyang Zhao · Xiaokang Yang · Wei Shen', W / 2, H / 2 + 70);
    o.font = `italic 400 24px ${FONT}`; o.fillStyle = SOFT; o.fillText('IEEE TMI 2026 · work done in summer 2024', W / 2, H / 2 + 116);
    o.restore();
  }
  if (st.caption) {
    const [, h, s] = st.caption, a = Math.max(0, Math.min(1, t * 2.2, (CH[i][1] - t) * 3));
    const k = Math.min(2, Math.max(1, 760 / Math.max(1, out.clientWidth)));   // larger type on phones
    const x = 84 * Math.min(k, 1.25), maxW = W - 2 * x, lh = 38 * k;
    o.save(); o.globalAlpha = a;
    o.font = `400 ${Math.round(28 * k)}px ${FONT}`;
    const lines = []; let line = '';
    for (const w of s.split(' ')) { const tryL = line ? line + ' ' + w : w; if (o.measureText(tryL).width > maxW && line) { lines.push(line); line = w; } else line = tryL; }
    lines.push(line);
    const ui = stage.querySelector('.film-ui'), liftTo = stage.classList.contains('ui') ? ui.offsetHeight / Math.max(1, out.clientHeight) * H * .8 : 0;
    capLift += (liftTo - capLift) * .2;
    const yLast = H - 64 * Math.min(k, 1.3) - capLift, yHead = yLast - (lines.length - 1) * lh - 48 * k;
    const top = yHead - 70 * k - 120;
    const sc = o.createLinearGradient(0, top, 0, H); sc.addColorStop(0, 'rgba(6,7,9,0)'); sc.addColorStop(1, 'rgba(6,7,9,.8)');
    o.fillStyle = sc; o.fillRect(0, top, W, H - top);                 // scrim so light text never sits on bright tissue
    o.translate(0, 10 * (1 - a));
    o.shadowColor = 'rgba(0,0,0,.55)'; o.shadowBlur = 14;
    o.font = `600 ${Math.round(44 * k)}px ${FONT}`; o.fillStyle = INK; o.fillText(h, x, yHead);
    o.font = `400 ${Math.round(28 * k)}px ${FONT}`; o.fillStyle = SOFT;
    lines.forEach((l, j) => o.fillText(l, x, yHead + 48 * k + j * lh));
    o.restore();
  }
  if (st.losses > 0) {
    o.save(); o.globalAlpha = st.losses;
    o.fillStyle = 'rgba(14,16,20,.55)'; o.beginPath(); o.roundRect(W - 360, 54, 320, 120, 16); o.fill();
    sub('ℒ', 'traj', W - 330, 110, 44, INK); sub('ℒ', 'geo', W - 170, 110, 44, INK);
    o.font = `400 24px ${FONT}`; o.fillStyle = SOFT; o.fillText('trajectory and geometry terms', W - 330, 150);
    o.restore();
  }
  if (st.counter != null) {
    o.save(); o.fillStyle = 'rgba(14,16,20,.55)'; o.beginPath(); o.roundRect(W - 330, 50, 290, 125, 16); o.fill(); o.font = `400 26px ${FONT}`; o.fillStyle = SOFT; o.fillText('particles', W - 300, 92);
    o.font = `500 56px ${FONT}`; o.fillStyle = INK; o.fillText(st.counter.toLocaleString('en-US'), W - 300, 150); o.restore();
  }
  if (st.params > 0) {
    const x0 = W - 420, y0 = 86; o.save(); o.globalAlpha = st.panelA ?? Math.min(1, st.params * 3);
    o.fillStyle = 'rgba(14,16,20,.62)'; o.strokeStyle = 'rgba(255,255,255,.12)'; o.lineWidth = 1; o.beginPath(); o.roundRect(x0 - 30, y0 - 46, 410, 490, 18); o.fill(); o.stroke();
    o.font = `600 26px ${FONT}`; o.fillStyle = INK; o.fillText('Per-particle parameters', x0, y0);
    const rows = [['E', '', 'Young’s modulus'], ['ν', '', 'Poisson’s ratio'], ['η', 'v', 'viscosity'], ['γ', 'v', 'relaxation']];
    rows.forEach(([sy, sb, name], k) => {
      const y = y0 + 50 + k * 46, a = ease(st.params * 1.6 - k * .15);
      o.globalAlpha = Math.min(o.globalAlpha, 1) * (.25 + .75 * a);
      sub(sy, sb, x0, y, 28, INK); o.font = `400 23px ${FONT}`; o.fillStyle = SOFT; o.fillText(name, x0 + 64, y);
      o.globalAlpha = st.panelA ?? Math.min(1, st.params * 3);
    });
    { const y = y0 + 238, gr = o.createLinearGradient(x0, 0, x0 + 340, 0);
      gr.addColorStop(0, '#386fe0'); gr.addColorStop(.5, '#8d8a86'); gr.addColorStop(1, '#f25c38');
      o.fillStyle = gr; o.beginPath(); o.roundRect(x0, y, 340, 10, 5); o.fill();
      o.font = `400 20px ${FONT}`; o.fillStyle = SOFT; o.fillText('softer', x0, y + 36);
      o.textAlign = 'right'; o.fillText('stiffer', x0 + 340, y + 36); o.textAlign = 'center'; o.fillText('E, shown on the tissue', x0 + 170, y + 36); o.textAlign = 'left'; }
    const ly = y0 + 334; o.font = `400 22px ${FONT}`; o.fillStyle = SOFT; o.fillText('video loss', x0, ly);
    o.strokeStyle = '#ffffff22'; o.lineWidth = 1; o.beginPath(); o.moveTo(x0, ly + 78); o.lineTo(x0 + 344, ly + 78); o.stroke();
    o.strokeStyle = ACC; o.lineWidth = 2.5; o.beginPath();
    for (let s = 0; s <= st.loss; s += .005) { const X = x0 + s * 344, Y = ly + 18 + 56 * (1 - Math.exp(-4.2 * s)) + 4 * Math.sin(s * 47) * (1 - s); s === 0 ? o.moveTo(X, Y) : o.lineTo(X, Y); }
    o.stroke(); o.restore();
  }
}

// ---------------- loop ----------------
const chapEl = document.getElementById('fchapters'), bars = [];
CH.forEach((c, i) => { const s = document.createElement('span'); s.title = c[0]; s.style.flex = c[1]; s.innerHTML = '<i></i>'; s.onclick = () => { clock = T0[i]; cur = -1; }; chapEl.appendChild(s); bars.push(s.firstChild); });
const inputs = [vIn], results = [vSim, ...vNew];
let clock = 0, last = performance.now(), lastDraw = 0, playing = true, cur = -1, visible = true, hold = 0, live = false;
const giveUp = new Set();
// the videos a chapter shows; the film waits (and says so) while they are still loading
const needs = i => (i <= 2 ? inputs : i === 8 ? results : []);
const playingNow = () => (cur <= 2 ? inputs : cur === 8 ? results : []);
function onChapter(i) {
  if (i === 0) inputs.forEach(v => { v.currentTime = 0; v.playbackRate = .3; if (playing) v.play().catch(() => {}); });
  if (i === 2) inputs.forEach(v => { v.pause(); if (v.duration) v.currentTime = Math.max(0, v.duration - .03); });   // hold the last frame
  if (i === 3) inputs.forEach(v => v.pause());
  if (i === 2 || i === 4) { loadSimField(); loadSplats(); }
  if (i === 4) results.forEach(v => { if (v.preload !== 'auto') { v.preload = 'auto'; v.load(); } });
  if (i === 8) results.forEach(v => { if (v.preload !== 'auto') { v.preload = 'auto'; v.load(); } v.currentTime = 0; if (playing) v.play().catch(() => {}); });
  if (i === 9) results.forEach(v => v.pause());
}
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.max(0, Math.min(.1, (now - last) / 1000)); last = now;
  if (!visible || document.hidden) return;
  if (now - lastDraw < 15) return;                 // at most ~60 frames per second
  const step = Math.min(.1, (now - lastDraw) / 1000); lastDraw = now;
  let i = CH.length - 1; while (i > 0 && T0[i] > clock) i--;
  const minState = i === 2 ? 2 : 3;                 // chapter 2 holds a paused frame, it needs no future data
  let waiting = playing && (needs(i).some(v => !v.ended && !v.error && v.readyState < minState) || (i === 7 && !simInfo.ready) || (i >= 4 && i <= 6 && !splat.ready));
  if (waiting && hold > 8) giveUp.add(i);           // never wait forever (e.g. data saver blocks preloading)
  if (giveUp.has(i)) waiting = false;
  if (playing && !waiting) clock = (clock + step) % TOT;
  hold = waiting ? hold + step : 0;
  if (hold > .4 && !holdShown) { holdShown = true; setStatus('Loading…'); stage.classList.add('busy'); }
  if (!waiting && holdShown) { holdShown = false; setStatus(''); stage.classList.remove('busy'); }
  i = CH.length - 1; while (i > 0 && T0[i] > clock) i--;
  if (i !== cur) { cur = i; onChapter(i); }
  const t = clock - T0[i];
  if (i <= 1 && vIn.readyState >= 1) {             // the input video follows the film clock (0.3x), also on slow machines
    const dur = vIn.duration || 2.52, want = Math.min(dur - .03, clock * .3);
    const canSeek = vIn.seekable.length && vIn.seekable.end(vIn.seekable.length - 1) >= want;
    if (canSeek && !vIn.seeking && Math.abs(vIn.currentTime - want) > .15) vIn.currentTime = want;
    const run = playing && !waiting && want < dur - .05;
    if (run && vIn.paused) vIn.play().catch(() => {}); else if (!run && !vIn.paused) vIn.pause();
  }
  reset(); surfU.uTime.value = partU.uTime.value = now / 1000;
  partU.uView.value.set(glc.width, glc.height);
  scenes[i](t, CH[i][1]); cameraAt(clock); placeCamera();
  surf.visible = surfU.uOpacity.value > .005; surfMat.depthWrite = surfU.uOpacity.value > .99;
  backU.uBack.value = (i === 7 || i === 8) && surfU.uOpacity.value > .99 ? 1 : 0; back.visible = backU.uBack.value > .5;
  boxL.visible = boxMat.opacity > .005; gridL.visible = gridMat.opacity > .005; tube.visible = tubeMat.uniforms.uOpacity.value > .005;
  probe.visible = probe.material.opacity > .005; glyphs.forEach(g => g.visible = g.material.opacity > .005); parts.visible = splat.ready && partU.uOpacity.value > .005;
  if (parts.visible) { camera.updateMatrixWorld(); sortSplats(); }
  renderer.render(scene, camera);
  if (!live && (vIn.readyState >= 2 || i > 2)) { live = true; stage.classList.add('live'); if (!holdShown) setStatus(''); }
  octx.clearRect(0, 0, W, H);
  overlay(i, t);
  if ((i === CH.length - 1 && CH[i][1] - t < .6) || (i === 0 && t < .6)) { const k = i === 0 ? 1 - t / .6 : 1 - (CH[i][1] - t) / .6; octx.fillStyle = `rgba(0,0,0,${k})`; octx.fillRect(0, 0, W, H); }
  bars.forEach((b, k) => b.style.width = (k < i ? 100 : k > i ? 0 : 100 * t / CH[i][1]) + '%');
}
const play = document.getElementById('fplay'), full = document.getElementById('ffull');
// controls: shown on interaction and hidden again after a moment while playing; on touch screens the
// first tap only shows them, so a caption is never covered by accident
let uiTimer = 0, lastPointer = 'mouse';
const showUI = () => { stage.classList.add('ui'); clearTimeout(uiTimer); if (playing) uiTimer = setTimeout(() => stage.classList.remove('ui'), 2500); };
stage.addEventListener('pointerdown', e => { lastPointer = e.pointerType; });
stage.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') showUI(); });
stage.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && playing) { clearTimeout(uiTimer); stage.classList.remove('ui'); } });
stage.querySelector('.film-ui').addEventListener('click', showUI);
out.addEventListener('click', () => { if (lastPointer !== 'mouse' && !stage.classList.contains('ui')) return showUI(); play.click(); });
out.style.cursor = 'pointer';
const setPlaying = p => {
  playing = p; play.classList.toggle('paused', !p); play.setAttribute('aria-label', p ? 'Pause' : 'Play');
  playingNow().forEach(v => p ? v.play().catch(() => {}) : v.pause()); showUI();
};
play.onclick = e => { e.stopPropagation(); setPlaying(!playing); };
// full screen: native where available (and landscape on phones), otherwise a fixed overlay, turned by
// 90 degrees when the phone is held upright
const nativeFS = () => document.fullscreenElement || document.webkitFullscreenElement;
const isFull = () => !!nativeFS() || stage.classList.contains('fs');
function layoutFull() {
  const on = isFull(); stage.classList.toggle('full', on);
  stage.classList.toggle('rot', on && innerHeight > innerWidth && Math.min(innerWidth, innerHeight) < 700);
  document.documentElement.classList.toggle('noscroll', stage.classList.contains('fs'));
  fitGL();
}
async function enterFull() {
  const req = stage.requestFullscreen || stage.webkitRequestFullscreen;
  let ok = false;
  if (req) { try { await req.call(stage, { navigationUI: 'hide' }); ok = true; } catch (e) {} }
  if (!ok) stage.classList.add('fs');
  if (ok && screen.orientation && screen.orientation.lock) await screen.orientation.lock('landscape').catch(() => {});
  layoutFull();
}
function exitFull() {
  if (nativeFS()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  stage.classList.remove('fs');
  if (screen.orientation && screen.orientation.unlock) try { screen.orientation.unlock(); } catch (e) {}
  layoutFull();
}
full.onclick = e => { e.stopPropagation(); isFull() ? exitFull() : enterFull(); showUI(); };
document.addEventListener('fullscreenchange', layoutFull); document.addEventListener('webkitfullscreenchange', layoutFull);
addEventListener('resize', () => { if (isFull()) layoutFull(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && stage.classList.contains('fs')) exitFull(); });
new IntersectionObserver(es => es.forEach(e => {
  visible = e.isIntersecting;
  playingNow().forEach(v => (visible && playing && !v.ended ? v.play().catch(() => {}) : v.pause()));
})).observe(stage);
const qs = new URLSearchParams(location.search);
if (qs.has('t')) { clock = +qs.get('t'); playing = false; play.classList.add('paused'); loadSimField(); loadSplats(); }   // for previews: ?t=<seconds>
requestAnimationFrame(tick);
