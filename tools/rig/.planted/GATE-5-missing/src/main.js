// ORE Quarry — scaffold smoke stub.
// Proves the Vite + Three.js toolchain builds and renders. This is NOT the
// pit scene: the scene shell is a separate specialist's whole commission,
// built against FEED_CONTRACT.md and the fixtures under fixtures/.

import * as THREE from 'three';

const label = document.getElementById('label');
label.textContent =
  'ORE QUARRY — scaffold smoke stub (not the pit scene)\n' +
  'three ' + THREE.REVISION + ' · toolchain check only';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050505);

const camera = new THREE.PerspectiveCamera(
  50, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 2.2, 6);

// A 5x5 grid of wireframe plots — the board's footprint, nothing more.
const plotGeo = new THREE.BoxGeometry(0.9, 0.18, 0.9);
const plotMat = new THREE.MeshBasicMaterial({
  color: 0xffb000, wireframe: true, transparent: true, opacity: 0.55,
});
const plots = new THREE.Group();
for (let r = 0; r < 5; r++) {
  for (let c = 0; c < 5; c++) {
    const m = new THREE.Mesh(plotGeo, plotMat);
    m.position.set(c - 2, 0, r - 2);
    plots.add(m);
  }
}
scene.add(plots);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

renderer.setAnimationLoop((t) => {
  plots.rotation.y = t * 0.00012;
  renderer.render(scene, camera);
});
