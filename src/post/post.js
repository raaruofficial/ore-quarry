// post.js — ORE Quarry post chain, on a budget (concept §2.4).
//
// Selective bloom at half resolution, emissive-masked (only pixels
// above the threshold bloom — the pit is emissive-led, so bloom is
// the lighting's second half); a heat-shimmer distortion folded
// into the grade pass, masked to the eruption column's screen
// position; one final grade (vignette + grain; ACES tone mapping
// and sRGB are the OutputPass's job, last in the chain). No MSAA —
// at the Seeker's ~460 ppi the panel hides the aliasing, and the
// saved bandwidth funds the bloom.
//
// Post is the governor's cheapest lever: setEnabled(false) drops
// the whole chain and the app renders direct (the scene applies
// the ladder's emissiveLift so the facts stay legible — P-4).

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uHeatPos: { value: new THREE.Vector2(0.5, 0.5) }, // uv space
    uHeatStrength: { value: 0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform vec2 uHeatPos;
    uniform float uHeatStrength;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    void main() {
      vec2 uv = vUv;
      if (uHeatStrength > 0.001) {
        float d = distance(uv * vec2(1.6, 1.0), uHeatPos * vec2(1.6, 1.0));
        float mask = smoothstep(0.42, 0.0, d) * uHeatStrength;
        uv.x += sin(uv.y * 90.0 + uTime * 9.0) * 0.0035 * mask;
        uv.y += cos(uv.x * 70.0 - uTime * 7.0) * 0.002 * mask;
      }
      vec4 col = texture2D(tDiffuse, uv);
      float vig = smoothstep(1.25, 0.45, distance(vUv, vec2(0.5, 0.46)));
      col.rgb *= mix(0.72, 1.0, vig);
      col.rgb += (hash(vUv * (913.7 + fract(uTime) * 100.0)) - 0.5) * 0.028;
      gl_FragColor = col;
    }
  `,
};

export function createPost({ renderer, scene, camera } = {}) {
  const size = renderer.getSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(Math.floor(size.x / 2), Math.floor(size.y / 2)),
    0.35, // strength — a glow on the emissive story, not a haze over it
    0.5, // radius
    0.8, // threshold — only the genuinely hot pixels bloom
  );
  composer.addPass(bloom);
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  composer.addPass(new OutputPass());

  let enabled = true;
  let heat = 0;

  return {
    get enabled() { return enabled; },
    setEnabled(v) { enabled = !!v; },
    setSize(w, h) { composer.setSize(w, h); },
    setPixelRatio(pr) { composer.setPixelRatio(pr); },
    // Heat shimmer anchor: screen-space position (uv) of the
    // erupting tile + strength 0..1. Decays on its own in render().
    setHeat(uv, strength) {
      if (uv) grade.uniforms.uHeatPos.value.set(uv.x, uv.y);
      heat = Math.max(heat, strength);
    },
    render(timeS) {
      grade.uniforms.uTime.value = timeS;
      heat = Math.max(0, heat - 0.008);
      grade.uniforms.uHeatStrength.value = heat;
      if (enabled) composer.render();
      else renderer.render(scene, camera);
    },
    dispose() {
      composer.dispose?.();
    },
  };
}
