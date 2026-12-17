// VDSim overview film, rendered live with three.js on the EndoNeRF "pulling" clip.
// Real data: input frames, instrument masks, inpainted frames, smoothed matched depth of frame 0
// (larger = farther), the tracked instrument trajectory, and the simulation renders.
// The parameter fields shown are illustrative.
import * as THREE from './film/three.min.js';

const out = document.getElementById('film'), octx = out.getContext('2d');
const W = out.width, H = out.height;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1); renderer.setSize(W, H, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
const BG = new THREE.Color('#0c0e11');
renderer.setClearColor(BG);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(BG, 6, 14);
const camera = new THREE.PerspectiveCamera(32, W / H, .05, 50);

// ---------------- assets ----------------
const S = 'static/film/';
const mkVideo = src => { const v = document.createElement('video'); v.src = src; v.muted = true; v.loop = false; v.playsInline = true; v.preload = 'auto'; return v; };
const vIn = mkVideo(S + 'in.mp4'), vMask = mkVideo(S + 'mask.mp4'), vMae = mkVideo(S + 'mae.mp4');
const vSim = mkVideo('static/demo/1-1.mp4');
const vNew = [mkVideo('static/demo/1-2.mp4'), mkVideo('static/demo/1-3.mp4'), mkVideo('static/demo/1-4.mp4')];
[vSim, ...vNew].forEach(v => { v.preload = 'none'; });   // fetched in the background later, see onChapter
const vtex = v => { const t = new THREE.VideoTexture(v); t.colorSpace = THREE.SRGBColorSpace; return t; };
const tIn = vtex(vIn), tMask = vtex(vMask), tMae = vtex(vMae);
const tStill = new THREE.TextureLoader().load(S + 'tex.jpg'); tStill.colorSpace = THREE.SRGBColorSpace;
await document.fonts.load('600 40px "Source Serif 4"').catch(() => {});
const [depthJ, trajJ] = await Promise.all([fetch(S + 'depth.json').then(r => r.json()), fetch(S + 'traj.json').then(r => r.json())]);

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
uniform vec2 uGrab; uniform vec3 uPull; uniform float uSigma;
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
vec3 pullDisp(vec2 uv, float soft){
  vec2 d = (uv-uGrab)*vec2(1.25,1.);
  float w = exp(-dot(d,d)/(uSigma*uSigma));
  return uPull * w * soft;
}
`;

// ---------------- surface ----------------
const surfU = {
  uDepth: { value: tDepth }, uRelief: { value: 0 }, uTime: { value: 0 },
  uGrab: { value: grabUV }, uPull: { value: new THREE.Vector3() }, uSigma: { value: .22 },
  uIn: { value: tIn }, uMae: { value: tMae }, uStill: { value: tStill }, uMask: { value: tMask },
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
      p += pullDisp(uv, 1.25 - .5*heatField(uv)) * uRelief;
      vPos = p;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.);
    }`,
  fragmentShader: GLSL_COMMON + /* glsl */`
    uniform sampler2D uIn, uMae, uStill, uMask;
    uniform float uWipe, uStillMix, uMaskViz, uDepthViz, uHeat, uOpacity, uLight;
    varying vec2 vUv; varying vec3 vPos; varying float vD;
    void main(){
      vec3 cin = texture2D(uIn, vUv).rgb, cmae = texture2D(uMae, vUv).rgb, cst = texture2D(uStill, vUv).rgb;
      float m = texture2D(uMask, vUv).r;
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

// ---------------- gaussian particles ----------------
const GX = 200, GY = 160, LAYERS = 9;
const pos = [], uvA = [], layerA = [], rndA = [];
for (let L = LAYERS - 1; L >= 0; L--) for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {   // surface layer drawn last
  if (L > 0 && ((i * 7 + j * 13 + L * 5) % 3)) continue;
  const u = (i + .5) / GX, v = (j + .5) / GY;
  pos.push((u - .5) * SX, (v - .5) * SY, 0);
  uvA.push(u, v); layerA.push(L); rndA.push(Math.random(), Math.random(), Math.random());
}
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
pGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvA, 2));
pGeo.setAttribute('layer', new THREE.Float32BufferAttribute(layerA, 1));
pGeo.setAttribute('rnd', new THREE.Float32BufferAttribute(rndA, 3));
const layerCount = new Array(LAYERS).fill(0); layerA.forEach(l => layerCount[l]++);
const partU = {
  uDepth: { value: tDepth }, uRelief: { value: 1 }, uTime: { value: 0 },
  uGrab: { value: grabUV }, uPull: surfU.uPull, uSigma: surfU.uSigma,
  uStill: { value: tStill }, uScatter: { value: 1 }, uLayers: { value: 0 }, uHeat: { value: 0 },
  uOpacity: { value: 0 }, uSize: { value: 34 }, uLayerGap: { value: .045 },
};
const partMat = new THREE.ShaderMaterial({
  uniforms: partU, transparent: true, depthWrite: true,
  vertexShader: GLSL_COMMON + /* glsl */`
    uniform float uScatter, uLayers, uSize, uLayerGap;
    attribute float layer; attribute vec3 rnd;
    varying vec2 vUv; varying float vA; varying float vL;
    void main(){
      vUv = uv; vL = layer;
      vec4 dg = texture2D(uDepth, uv);
      float d = dg.r, grad = dg.g;
      // depth-guided order: low-gradient surface points are thickened first
      float appear = clamp(uLayers - layer - grad*.9 + 1., 0., 1.);
      vA = layer < .5 ? 1. : appear;
      vec3 p = position;
      p.z = -${KZ.toFixed(2)} * d - layer * uLayerGap * appear;
      float soft = (1.25 - .5*heatField(uv)) * (1. - .06*layer);
      p += pullDisp(uv, soft);
      vec3 s = (rnd - .5) * vec3(1.4, 1.2, 2.4);
      p += s * uScatter + vec3(0., 0., .6) * uScatter * rnd.x;
      p += .004 * sin(uTime*2. + rnd*30.);
      vec4 mv = modelViewMatrix * vec4(p,1.);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = uSize * (1. + .6*rnd.y) / -mv.z;
    }`,
  fragmentShader: GLSL_COMMON + /* glsl */`
    uniform sampler2D uStill; uniform float uHeat, uOpacity;
    varying vec2 vUv; varying float vA; varying float vL;
    void main(){
      vec2 q = gl_PointCoord - .5; float r2 = dot(q,q);
      if (r2 > .25 || vA * uOpacity < .02) discard;
      float g = exp(-r2*12.);
      vec3 c = texture2D(uStill, vUv).rgb * (1. - vL*.045);
      c = mix(c, heatTint(c, heatField(vUv)), uHeat);
      gl_FragColor = vec4(c, g * vA * uOpacity);
      #include <colorspace_fragment>
    }`,
});
const parts = new THREE.Points(pGeo, partMat);
scene.add(parts);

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
  K(41.5, 3.0, .52, .22, .1, .1, -.2), K(46.5, 3.15, -.22, .2, .1, .08, -.2), K(49.5, 4.6, 0, 0, 0, 0, 0), K(55, 4.75, 0, 0, 0, 0, 0), K(59.5, 5.6, .30, .10, 0, 0, -.6),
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
  surfU.uDepthViz.value = 0; surfU.uHeat.value = 0; surfU.uOpacity.value = 1; surfU.uLight.value = 0;
  partU.uOpacity.value = 0; partU.uScatter.value = 1; partU.uLayers.value = 0; partU.uHeat.value = 0;
  boxMat.opacity = gridMat.opacity = 0; tubeMat.uniforms.uOpacity.value = 0; tubeMat.uniforms.uDraw.value = 0;
  probe.material.opacity = 0; glyphs.forEach(g => g.material.opacity = 0); panels.forEach(p => { p.material.opacity = 0; p.visible = false; });
}
const pullAt = s => {
  const f = Math.min(TN - 1, Math.max(0, s * (TN - 1))), i = Math.floor(f), k = f - i;
  return new THREE.Vector3().lerpVectors(trajPts[i], trajPts[Math.min(TN - 1, i + 1)], k).sub(grab0);
};
let lastPull = new THREE.Vector3();

const scenes = [
  (t, d) => { setRig(CAM.wide, CAM.front, t / d); surfU.uOpacity.value = .35 + .65 * e01(t, d - 1.6, d); surfU.uPull.value.set(0, 0, 0);
    st.title = e01(t, .3, 1.2) * (1 - e01(t, d - .9, d - .1)); },
  (t, d) => { setRig(CAM.front, CAM.frontNear, t / d);
    surfU.uMaskViz.value = e01(t, 1.2, 2.2) * (.7 + .3 * Math.sin(t * 5));
    st.caption = ['01', 'Input', 'A monocular surgical video; instruments are segmented from one box prompt.']; },
  (t, d) => { setRig(CAM.frontNear, CAM.front, t / d);
    surfU.uMaskViz.value = .8 * (1 - e01(t, 2.6, 3.4)); surfU.uWipe.value = e01(t, .3, 3.2) * 1.0001;
    st.caption = ['02', 'Inpainting', 'Instruments are removed so that the tissue can be reconstructed.']; },
  (t, d) => { surfU.uWipe.value = 1.0001; surfU.uStillMix.value = e01(t, 0, .5);
    surfU.uDepthViz.value = e01(t, .3, 1.3) * (1 - e01(t, 4.2, 5.4));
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
    let c = 0; for (let l = 0; l < LAYERS; l++) c += layerCount[l] * Math.min(1, Math.max(0, partU.uLayers.value - l));
    st.counter = Math.round(c * 2.5);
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
    tubeMat.uniforms.uOpacity.value = e01(t, .4, 1); probe.material.opacity = e01(t, .4, 1);
    const s = e01(t, 1.2, 6.6); tubeMat.uniforms.uDraw.value = Math.max(.002, s);
    const tt = Math.max(0, t - 6.6), wob = t > 6.6 ? 1 + .12 * Math.exp(-tt * 2.2) * Math.sin(tt * 11) : 1;
    const P = pullAt(s).multiplyScalar(wob); surfU.uPull.value.copy(P); lastPull.copy(P);
    probe.position.copy(grab0).add(P);
    st.caption = ['07', 'Simulation', 'The tracked instrument trajectory drives the tissue, which answers with its own material.']; },
  (t, d) => { const o = e01(t, 0, 1.2);
    surfU.uStillMix.value = 1; surfU.uWipe.value = 1.0001; surfU.uRelief.value = 1; surfU.uLight.value = .35;
    surfU.uOpacity.value = 1 - o; partU.uOpacity.value = 0; tubeMat.uniforms.uDraw.value = 1; tubeMat.uniforms.uOpacity.value = 1 - o; probe.material.opacity = 1 - o;
    surfU.uPull.value.copy(lastPull).multiplyScalar(1 - o); probe.position.copy(grab0).add(surfU.uPull.value);
    setRig(CAM.grab2, CAM.panels, e01(t, 0, 2));
    panels.forEach((p, k) => {
      p.visible = true; const a = e01(t, .6 + k * .35, 1.6 + k * .35); p.material.opacity = a;
      const ang = (k - 1.5) * .38 + .05 * Math.sin(t * .6);
      p.position.set(Math.sin(ang) * 3.4, .05 + .03 * Math.sin(t + k), Math.cos(ang) * 3.4 - 3.4 - (1 - a) * .8);
      p.rotation.y = ang;
    });
    st.caption = ['08', 'New interactions', 'With the estimated parameters, the tissue can be pushed, pulled and lifted anywhere.']; },
  (t, d) => { surfU.uOpacity.value = 0;
    panels.forEach((p, k) => { p.visible = true; p.material.opacity = 1 - e01(t, 0, .8); });
    setRig(CAM.panels, CAM.far, t / d); st.end = e01(t, .4, 1.2); },
];

// ---------------- 2D overlay ----------------
const FONT = '"Source Serif 4",Georgia,serif', SANS = 'system-ui,-apple-system,"Segoe UI",sans-serif';
const ACC = '#ee8a6c', INK = '#f6f1ea', SOFT = '#cfc8bd', MUTE = '#a7a094';
function sub(base, idx, x, y, size, col) {
  octx.fillStyle = col; octx.font = `italic ${size}px ${FONT}`; octx.fillText(base, x, y);
  const w = octx.measureText(base).width; octx.font = `italic ${Math.round(size * .62)}px ${FONT}`; octx.fillText(idx, x + w + 2, y + size * .25);
}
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
    o.save(); o.globalAlpha = a;
    const x = 84, y = H - 112;
    const sc = o.createLinearGradient(0, H - 300, 0, H); sc.addColorStop(0, 'rgba(6,7,9,0)'); sc.addColorStop(1, 'rgba(6,7,9,.78)');
    o.fillStyle = sc; o.fillRect(0, H - 300, W, 300);                 // scrim so light text never sits on bright tissue
    o.translate(0, 10 * (1 - a));
    o.shadowColor = 'rgba(0,0,0,.55)'; o.shadowBlur = 14;
    o.font = `600 44px ${FONT}`; o.fillStyle = INK; o.fillText(h, x, y);
    o.font = `400 28px ${FONT}`; o.fillStyle = SOFT; o.fillText(s, x, y + 44);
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
const allV = [vIn, vMask, vMae, vSim, ...vNew];
let clock = 0, last = performance.now(), playing = true, cur = -1, prevClock = 0, recDone = null, visible = true;
function onChapter(i) {
  if (i === 0) [vIn, vMask, vMae].forEach(v => { v.currentTime = 0; v.playbackRate = .3; v.play().catch(() => {}); });
  if (i === 3) [vIn, vMask, vMae].forEach(v => v.pause());
  if (i === 4) [vSim, ...vNew].forEach(v => { if (v.preload !== 'auto') { v.preload = 'auto'; v.load(); } });
  if (i === 8) [vSim, ...vNew].forEach(v => { v.currentTime = 0; v.play().catch(() => {}); });
}
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.max(0, Math.min(.1, (now - last) / 1000)); last = now;
  if (!visible) return;
  if (playing) clock = (clock + dt) % TOT;
  let i = CH.length - 1; while (i > 0 && T0[i] > clock) i--;
  if (i !== cur) { cur = i; onChapter(i); }
  const t = clock - T0[i];
  reset(); surfU.uTime.value = partU.uTime.value = now / 1000;
  scenes[i](t, CH[i][1]); cameraAt(clock); placeCamera();
  surf.visible = surfU.uOpacity.value > .005; surfMat.depthWrite = surfU.uOpacity.value > .99;
  boxL.visible = boxMat.opacity > .005; gridL.visible = gridMat.opacity > .005; tube.visible = tubeMat.uniforms.uOpacity.value > .005;
  probe.visible = probe.material.opacity > .005; glyphs.forEach(g => g.visible = g.material.opacity > .005); parts.visible = partU.uOpacity.value > .005;
  renderer.render(scene, camera);
  if (!out._live) { out._live = true; out.closest('.stage').classList.add('live'); }
  octx.drawImage(renderer.domElement, 0, 0, W, H);
  overlay(i, t);
  const e = Math.min(t, CH[i][1] - t);
  if ((i === CH.length - 1 && CH[i][1] - t < .6) || (i === 0 && t < .6)) { const k = i === 0 ? 1 - t / .6 : 1 - (CH[i][1] - t) / .6; octx.fillStyle = `rgba(0,0,0,${k})`; octx.fillRect(0, 0, W, H); }
  if (false) { octx.fillStyle = `rgba(0,0,0,${(1 - e / .2) * .8})`; octx.fillRect(0, 0, W, H); }
  bars.forEach((b, k) => b.style.width = (k < i ? 100 : k > i ? 0 : 100 * t / CH[i][1]) + '%');
    prevClock = clock;
}
const play = document.getElementById('fplay');
out.addEventListener('click', () => play.click()); out.style.cursor = 'pointer';
play.onclick = () => { playing = !playing; play.textContent = playing ? 'Pause' : 'Play'; allV.forEach(v => playing ? v.play().catch(() => {}) : v.pause()); };
new IntersectionObserver(es => es.forEach(e => { visible = e.isIntersecting; })).observe(out);
const qs = new URLSearchParams(location.search);
if (qs.has('t')) { clock = +qs.get('t'); playing = false; }   // for previews: ?t=<seconds>
requestAnimationFrame(tick);
