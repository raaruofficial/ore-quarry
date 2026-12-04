// particles.js — ORE Quarry particle system.
//
// The spectacle lives here, and it lives on the GPU: two texture
// pairs (position + velocity) ping-ponged through fragment shaders,
// so the CPU never touches per-particle state. Curl-flavoured flow
// gives the drift; impulse fields are the eruption mechanism — at
// settlement an impulse + upward jet is injected at the winning
// tile and the geyser IS the particle system responding, not a
// canned animation.
//
// Particle classes (assigned by index at init, fixed for life):
//   dust  — ambient motes over the pit, always resident
//   ember — rises off hot tiles (respawns at the live emitters)
//   jet   — eruption class: parked below the floor until a burst
//           arms its emitter, then it is the geyser
//
// Where the profile names the cpu-sprites path (no float
// framebuffer, hole D-4), the same API drives a small CPU point
// system instead — behaviour survives, counts shrink. The scene
// cannot tell the difference except in `path`.
//
// Counts are the governor's (setBudget), never the scene's: the
// budget sets the draw range; the facts never ride on particles
// (facts-floor: ember-density and geyser-particles carry floors in
// the HUD, and the governor may shed them).

import * as THREE from 'three';

const MAX_EMITTERS = 8;
const MAX_IMPULSES = 4;

function hash1(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// Class of particle i of N: 0 dust (55%), 1 ember (30%), 2 jet (15%).
function classOf(i, n) {
  const f = i / n;
  return f < 0.55 ? 0 : f < 0.85 ? 1 : 2;
}

const SIM_VERT = `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const NOISE_GLSL = `
vec3 flowField(vec3 p, float t) {
  float a = sin(p.y * 0.35 + t * 0.7) + cos(p.z * 0.28 - t * 0.5);
  float b = sin(p.z * 0.31 - t * 0.6) + cos(p.x * 0.24 + t * 0.45);
  float c = sin(p.x * 0.29 + t * 0.55) + cos(p.y * 0.33 - t * 0.65);
  return vec3(a, b * 0.6 + 0.35, c) * 0.55;
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

const VEL_FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uPos;
uniform sampler2D uVel;
uniform float uDt;
uniform float uTime;
uniform vec4 uEmitters[${MAX_EMITTERS}];   // xyz + intensity
uniform vec4 uImpPos[${MAX_IMPULSES}];     // xyz + radius
uniform vec4 uImpVec[${MAX_IMPULSES}];     // xyz dir + strength
uniform vec3 uBurstPos;
uniform float uBurstIntensity;
${NOISE_GLSL}
void main() {
  vec4 pos = texture2D(uPos, vUv);
  vec4 vel = texture2D(uVel, vUv);
  float cls = pos.w;
  float life = vel.w;
  vec3 v = vel.xyz;
  v += flowField(pos.xyz, uTime) * uDt * (cls == 0.0 ? 0.35 : 0.8);
  if (cls == 1.0) v.y += 1.15 * uDt;                    // embers rise
  if (cls == 2.0) v.y -= 2.6 * uDt;                     // jet debris falls
  for (int i = 0; i < ${MAX_IMPULSES}; i++) {
    float r = uImpPos[i].w;
    if (r > 0.0 && uImpVec[i].w > 0.0) {
      vec3 d = pos.xyz - uImpPos[i].xyz;
      float dist = length(d);
      float fall = clamp(1.0 - dist / r, 0.0, 1.0);
      v += (normalize(d + vec3(0.0, 0.35, 0.0)) * uImpVec[i].xyz * 6.0 + vec3(0.0, uImpVec[i].w, 0.0)) * fall * uDt * 3.0;
    }
  }
  // Containment: soft walls on the pit disc, ceiling above.
  float rad = length(pos.xz);
  if (rad > 26.0) v.xz -= normalize(pos.xz) * (rad - 26.0) * uDt * 2.0;
  if (pos.y > 15.0) v.y -= (pos.y - 15.0) * uDt * 2.0;
  v *= (1.0 - min(uDt * (cls == 0.0 ? 0.25 : 0.9), 0.9)); // drag
  life -= uDt;
  gl_FragColor = vec4(v, life);
}
`;

const POS_FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uPos;
uniform sampler2D uVel;
uniform float uDt;
uniform float uTime;
uniform vec4 uEmitters[${MAX_EMITTERS}];
uniform vec3 uBurstPos;
uniform float uBurstIntensity;
${NOISE_GLSL}
vec3 pickEmitter(float h) {
  float total = 0.0;
  for (int i = 0; i < ${MAX_EMITTERS}; i++) total += uEmitters[i].w;
  if (total <= 0.001) return vec3(0.0, 0.2, 0.0);
  float pick = h * total;
  for (int i = 0; i < ${MAX_EMITTERS}; i++) {
    pick -= uEmitters[i].w;
    if (pick <= 0.0) return uEmitters[i].xyz;
  }
  return vec3(0.0, 0.2, 0.0);
}
void main() {
  vec4 pos = texture2D(uPos, vUv);
  vec4 vel = texture2D(uVel, vUv);
  float cls = pos.w;
  vec3 p = pos.xyz + vel.xyz * uDt;
  float life = vel.w;
  if (life <= 0.0) {
    float h1 = hash12(vUv * 91.7 + fract(uTime) * 13.13);
    float h2 = hash12(vUv * 57.3 + fract(uTime) * 7.71);
    float h3 = hash12(vUv * 39.9 + fract(uTime) * 3.37);
    if (cls == 0.0) {
      float ang = h1 * 6.28318;
      float rr = sqrt(h2) * 24.0;
      p = vec3(cos(ang) * rr, 0.3 + h3 * 9.0, sin(ang) * rr);
    } else if (cls == 1.0) {
      vec3 e = pickEmitter(h1);
      p = e + vec3((h2 - 0.5) * 1.6, 0.15, (h3 - 0.5) * 1.6);
    } else {
      if (uBurstIntensity > 0.02) {
        p = uBurstPos + vec3((h1 - 0.5) * 1.2, 0.1, (h2 - 0.5) * 1.2);
      } else {
        p = vec3(0.0, -60.0, 0.0); // parked below the floor until a burst arms it
      }
    }
  }
  if (p.y < 0.03 && p.y > -59.0) p.y = 0.03; // debris settles on the floor; only parked jets sit at -60
  gl_FragColor = vec4(p, cls);
}
`;

const POINTS_VERT = `
uniform sampler2D uPos;
uniform sampler2D uVel;
uniform float uPixelRatio;
uniform float uTime;
attribute vec2 aRef;
varying float vCls;
varying float vFade;
void main() {
  vec4 pos = texture2D(uPos, aRef);
  vec4 vel = texture2D(uVel, aRef);
  vCls = pos.w;
  float speed = length(vel.xyz);
  vFade = clamp(vel.w * 0.8, 0.0, 1.0);
  vec4 mv = modelViewMatrix * vec4(pos.xyz, 1.0);
  float size = vCls == 0.0 ? 1.6 : vCls == 1.0 ? 2.6 : 3.6;
  // ~2-5 px at pit distance: the scale constant is the lesson of
  // the first GPU-path capture (140 made every point a 20-40 px
  // sun and the additive field white-out the board).
  gl_PointSize = size * uPixelRatio * (26.0 / max(1.0, -mv.z)) * (0.75 + min(speed * 0.12, 0.6));
  gl_Position = projectionMatrix * mv;
}
`;

const POINTS_FRAG = `
precision highp float;
varying float vCls;
varying float vFade;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.05, length(d));
  vec3 col = vCls == 0.0 ? vec3(0.55, 0.48, 0.38)
           : vCls == 1.0 ? vec3(1.0, 0.62, 0.16)
           : vec3(1.0, 0.78, 0.34);
  float alpha = a * (vCls == 0.0 ? 0.16 : 0.5) * (0.35 + 0.65 * vFade);
  gl_FragColor = vec4(col * (vCls == 0.0 ? 1.0 : 1.4), alpha);
}
`;

function makeDataTexture(size, fill) {
  const data = new Float32Array(size * size * 4);
  fill(data, size);
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

export function createParticles({ renderer, scene, profile } = {}) {
  const path = profile?.particlePath ?? 'cpu-sprites';
  const emitters = Array.from({ length: MAX_EMITTERS }, () => new THREE.Vector4(0, -100, 0, 0));
  const impulses = Array.from({ length: MAX_IMPULSES }, () => ({ pos: new THREE.Vector4(0, 0, 0, 0), vec: new THREE.Vector4(0, 0, 0, 0), ttl: 0 }));
  let impulseCursor = 0;
  const burstState = { pos: new THREE.Vector3(0, -100, 0), intensity: 0 };
  let budget = 0;
  let elapsed = 0;

  function setEmitters(list) {
    for (let i = 0; i < MAX_EMITTERS; i++) {
      const e = list?.[i];
      if (e) emitters[i].set(e.x, e.y, e.z, Math.max(0, e.intensity ?? 0));
      else emitters[i].set(0, -100, 0, 0);
    }
  }

  function burst(pos, strength = 1) {
    const slot = impulses[impulseCursor];
    impulseCursor = (impulseCursor + 1) % MAX_IMPULSES;
    slot.pos.set(pos.x, pos.y ?? 0.4, pos.z, 6 + strength * 5);
    slot.vec.set(0.4, 0, 0.4, 9 * strength); // xyz is a small radial bias; w is the up-jet
    slot.ttl = 0.9;
    burstState.pos.set(pos.x, pos.y ?? 0.2, pos.z);
    burstState.intensity = Math.min(1.5, strength);
  }

  function decayImpulses(dt) {
    for (const s of impulses) {
      if (s.ttl > 0) {
        s.ttl -= dt;
        if (s.ttl <= 0) { s.pos.w = 0; s.vec.set(0, 0, 0, 0); }
      }
    }
    if (burstState.intensity > 0) {
      burstState.intensity = Math.max(0, burstState.intensity - dt * 0.45);
    }
  }

  // ---------------------------------------------------------------- GPU
  if (path === 'gpu-fbo' && renderer) {
    const size = profile.tier === 'desktop' ? 384 : 256;
    const capacity = size * size;
    const posTexA = makeDataTexture(size, (data) => {
      for (let i = 0; i < size * size; i++) {
        const cls = classOf(i, size * size);
        const h1 = hash1(i * 3 + 1), h2 = hash1(i * 3 + 2), h3 = hash1(i * 3 + 3);
        const ang = h1 * Math.PI * 2, rr = Math.sqrt(h2) * 24;
        data[i * 4] = Math.cos(ang) * rr;
        data[i * 4 + 1] = cls === 2 ? -60 : 0.3 + h3 * 9;
        data[i * 4 + 2] = Math.sin(ang) * rr;
        data[i * 4 + 3] = cls;
      }
    });
    const velTexA = makeDataTexture(size, (data) => {
      for (let i = 0; i < size * size; i++) {
        data[i * 4 + 3] = hash1(i * 7 + 5) * 6; // life
      }
    });
    const rtOpts = {
      type: THREE.FloatType, format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: false, stencilBuffer: false,
    };
    let rtPos = [new THREE.WebGLRenderTarget(size, size, rtOpts), new THREE.WebGLRenderTarget(size, size, rtOpts)];
    let rtVel = [new THREE.WebGLRenderTarget(size, size, rtOpts), new THREE.WebGLRenderTarget(size, size, rtOpts)];
    // Seed the targets from the data textures via a copy pass.
    const simScene = new THREE.Scene();
    const simCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const simMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
    simScene.add(simMesh);
    const copyMat = new THREE.ShaderMaterial({
      uniforms: { uSrc: { value: null } },
      vertexShader: SIM_VERT,
      fragmentShader: 'precision highp float; varying vec2 vUv; uniform sampler2D uSrc; void main(){ gl_FragColor = texture2D(uSrc, vUv); }',
      depthTest: false, depthWrite: false,
    });
    function seedTarget(rt, tex) {
      copyMat.uniforms.uSrc.value = tex;
      simMesh.material = copyMat;
      renderer.setRenderTarget(rt);
      renderer.render(simScene, simCam);
      renderer.setRenderTarget(null);
    }
    seedTarget(rtPos[0], posTexA); seedTarget(rtPos[1], posTexA);
    seedTarget(rtVel[0], velTexA); seedTarget(rtVel[1], velTexA);

    const sharedUniforms = () => ({
      uPos: { value: null }, uVel: { value: null },
      uDt: { value: 0 }, uTime: { value: 0 },
      uEmitters: { value: emitters },
      uImpPos: { value: impulses.map((s) => s.pos) },
      uImpVec: { value: impulses.map((s) => s.vec) },
      uBurstPos: { value: burstState.pos },
      uBurstIntensity: { value: 0 },
    });
    const velMat = new THREE.ShaderMaterial({ uniforms: sharedUniforms(), vertexShader: SIM_VERT, fragmentShader: VEL_FRAG, depthTest: false, depthWrite: false });
    const posMat = new THREE.ShaderMaterial({ uniforms: sharedUniforms(), vertexShader: SIM_VERT, fragmentShader: POS_FRAG, depthTest: false, depthWrite: false });

    const geo = new THREE.BufferGeometry();
    const refs = new Float32Array(capacity * 2);
    const verts = new Float32Array(capacity * 3); // unused positions; the texture is the position
    for (let i = 0; i < capacity; i++) {
      refs[i * 2] = (i % size + 0.5) / size;
      refs[i * 2 + 1] = (Math.floor(i / size) + 0.5) / size;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setAttribute('aRef', new THREE.BufferAttribute(refs, 2));
    const pointsMat = new THREE.ShaderMaterial({
      uniforms: { uPos: { value: null }, uVel: { value: null }, uPixelRatio: { value: 1 }, uTime: { value: 0 } },
      vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geo, pointsMat);
    points.frustumCulled = false;
    scene?.add(points);
    budget = capacity;

    function stepSim(mat, targets, otherTex) {
      mat.uniforms.uPos.value = otherTex.pos;
      mat.uniforms.uVel.value = otherTex.vel;
      mat.uniforms.uDt.value = Math.min(0.033, lastDt);
      mat.uniforms.uTime.value = elapsed;
      mat.uniforms.uBurstIntensity.value = burstState.intensity;
      simMesh.material = mat;
      renderer.setRenderTarget(targets[1]);
      renderer.render(simScene, simCam);
      renderer.setRenderTarget(null);
      targets.reverse();
    }
    let lastDt = 0.016;

    return {
      path, capacity,
      object: points,
      setBudget(n) { budget = Math.max(0, Math.min(capacity, Math.round(n))); geo.setDrawRange(0, budget); },
      get budget() { return budget; },
      setEmitters, burst,
      setPixelRatio(pr) { pointsMat.uniforms.uPixelRatio.value = pr; },
      update(dt) {
        lastDt = dt;
        elapsed += dt;
        decayImpulses(dt);
        stepSim(velMat, rtVel, { pos: rtPos[0].texture, vel: rtVel[0].texture });
        stepSim(posMat, rtPos, { pos: rtPos[0].texture, vel: rtVel[0].texture });
        pointsMat.uniforms.uPos.value = rtPos[0].texture;
        pointsMat.uniforms.uVel.value = rtVel[0].texture;
        pointsMat.uniforms.uTime.value = elapsed;
      },
      dispose() {
        for (const rt of [...rtPos, ...rtVel]) rt.dispose();
        geo.dispose(); pointsMat.dispose(); velMat.dispose(); posMat.dispose();
        scene?.remove(points);
      },
    };
  }

  // ---------------------------------------------------------------- CPU
  const capacity = 6000;
  const positions = new Float32Array(capacity * 3);
  const velocities = new Float32Array(capacity * 3);
  const lifes = new Float32Array(capacity);
  const classes = new Uint8Array(capacity);
  for (let i = 0; i < capacity; i++) {
    classes[i] = classOf(i, capacity);
    const ang = hash1(i * 3 + 1) * Math.PI * 2, rr = Math.sqrt(hash1(i * 3 + 2)) * 15;
    positions[i * 3] = Math.cos(ang) * rr;
    positions[i * 3 + 1] = classes[i] === 2 ? -60 : 0.3 + hash1(i * 3 + 3) * 5;
    positions[i * 3 + 2] = Math.sin(ang) * rr;
    lifes[i] = hash1(i * 7 + 5) * 6;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const colors = new Float32Array(capacity * 3);
  for (let i = 0; i < capacity; i++) {
    const c = classes[i] === 0 ? [0.42, 0.37, 0.28] : classes[i] === 1 ? [0.92, 0.55, 0.14] : [1.0, 0.72, 0.3];
    colors.set(c, i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.1, vertexColors: true, transparent: true, opacity: 0.34,
    depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene?.add(points);
  budget = capacity;

  function respawn(i) {
    const cls = classes[i];
    const h1 = Math.random(), h2 = Math.random(), h3 = Math.random();
    if (cls === 0) {
      const ang = h1 * Math.PI * 2, rr = Math.sqrt(h2) * 15;
      positions[i * 3] = Math.cos(ang) * rr; positions[i * 3 + 1] = 0.3 + h3 * 5; positions[i * 3 + 2] = Math.sin(ang) * rr;
    } else if (cls === 1) {
      // Pick among LIVE emitters only (weight > 0): parked slots sit
      // at y=-100 and must never receive a respawn.
      let best = null, total = 0;
      for (const e of emitters) if (e.w > 0) total += e.w;
      if (total > 0) {
        let pick = h1 * total;
        for (const e of emitters) {
          if (e.w <= 0) continue;
          pick -= e.w;
          if (pick <= 0) { best = e; break; }
        }
        best = best ?? emitters.find((e) => e.w > 0);
      }
      const e = best ?? { x: 0, y: 1, z: 0 };
      positions[i * 3] = e.x + (h2 - 0.5) * 1.6; positions[i * 3 + 1] = e.y + 0.15; positions[i * 3 + 2] = e.z + (h3 - 0.5) * 1.6;
    } else if (burstState.intensity > 0.02) {
      positions[i * 3] = burstState.pos.x + (h1 - 0.5) * 1.2; positions[i * 3 + 1] = 0.1; positions[i * 3 + 2] = burstState.pos.z + (h2 - 0.5) * 1.2;
    } else {
      positions[i * 3 + 1] = -60;
    }
    velocities[i * 3] = 0; velocities[i * 3 + 1] = 0; velocities[i * 3 + 2] = 0;
    lifes[i] = 2 + Math.random() * 5;
  }

  return {
    path: 'cpu-sprites', capacity,
    object: points,
    setBudget(n) { budget = Math.max(0, Math.min(capacity, Math.round(n))); geo.setDrawRange(0, budget); },
    get budget() { return budget; },
    setEmitters, burst,
    setPixelRatio() {},
    update(dt) {
      elapsed += dt;
      decayImpulses(dt);
      const t = elapsed;
      for (let i = 0; i < budget; i++) {
        const cls = classes[i];
        lifes[i] -= dt;
        if (lifes[i] <= 0) { respawn(i); continue; }
        const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
        let vx = velocities[i * 3], vy = velocities[i * 3 + 1], vz = velocities[i * 3 + 2];
        vx += Math.sin(py * 0.35 + t * 0.7) * dt * 0.4;
        vz += Math.cos(px * 0.24 + t * 0.45) * dt * 0.4;
        if (cls === 1) vy += 1.15 * dt;
        if (cls === 2) vy -= 2.6 * dt;
        for (const s of impulses) {
          if (s.pos.w <= 0 || s.vec.w <= 0) continue;
          const dx = px - s.pos.x, dy = py - s.pos.y, dz = pz - s.pos.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
          const fall = Math.max(0, 1 - dist / s.pos.w);
          vy += s.vec.w * fall * dt * 3;
          vx += (dx / dist) * fall * dt * 8;
          vz += (dz / dist) * fall * dt * 8;
        }
        const drag = 1 - Math.min(dt * (cls === 0 ? 0.25 : 0.9), 0.9);
        velocities[i * 3] = vx * drag; velocities[i * 3 + 1] = vy * drag; velocities[i * 3 + 2] = vz * drag;
        positions[i * 3] = px + velocities[i * 3] * dt;
        positions[i * 3 + 1] = Math.max(cls === 2 && burstState.intensity <= 0.02 ? -60 : 0.03, py + velocities[i * 3 + 1] * dt);
        positions[i * 3 + 2] = pz + velocities[i * 3 + 2] * dt;
      }
      geo.attributes.position.needsUpdate = true;
    },
    dispose() { geo.dispose(); mat.dispose(); scene?.remove(points); },
  };
}
