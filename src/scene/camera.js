// camera.js — ORE Quarry camera rig.
//
// The camera is a physics actor (concept §2.3): damped springs on
// azimuth / polar / radius, a noise-driven shake whose amplitude is
// tied to eruption size, and punch-ins that dive at the winning
// tile at settlement. All motion classes pass the framework's
// strobe guard: under reduced motion, shake and punch are refused
// outright (guard.motion()) and the rig parks in a calm orbit —
// the fact survives, the assault does not (hole X-1).
//
// Modes: 'orbit' (the user drives; drag + wheel feed orbitBy /
// zoomBy) and 'ambient' (a slow cinematic drift for wall screens —
// an explicit, documented non-interactive state per hole I-3: any
// pointer press wakes it back to 'orbit').

import * as THREE from 'three';
import { tileCenter, TILE_TOP } from './pit.js';

export function createCameraRig({ camera, strobeGuard } = {}) {
  const target = new THREE.Vector3(0, 0.8, 0);
  const goal = { azimuth: 0.65, polar: 0.98, radius: 21.5 };
  const cur = { ...goal };
  let mode = 'orbit';
  let shakeAmp = 0;
  let punch = null; // { x, z, t, strength }
  let elapsed = 0;

  function motionAllowed() {
    return !strobeGuard || strobeGuard.motion();
  }

  return {
    orbitBy(dAz, dPol) {
      goal.azimuth += dAz;
      goal.polar = Math.max(0.35, Math.min(1.35, goal.polar + dPol));
    },
    zoomBy(f) {
      goal.radius = Math.max(9, Math.min(34, goal.radius * f));
    },
    shake(amount) {
      if (!motionAllowed()) return;
      shakeAmp = Math.min(1.2, shakeAmp + amount);
    },
    punchTo(tile, strength = 0.6) {
      if (!motionAllowed()) return;
      const c = tileCenter(tile);
      punch = { x: c.x, z: c.z, t: 0, strength };
    },
    setMode(next) {
      if (next === 'orbit' || next === 'ambient') mode = next;
    },
    get mode() { return mode; },
    update(dtMs) {
      const dt = Math.min(dtMs, 50) / 1000;
      elapsed += dt;
      if (mode === 'ambient') {
        goal.azimuth += dt * 0.021;
        goal.radius = 21.5 + Math.sin(elapsed * 0.05) * 2.6;
        goal.polar = 0.98 + Math.sin(elapsed * 0.037) * 0.07;
      }
      const k = 1 - Math.exp(-dt * 4.2);
      cur.azimuth += (goal.azimuth - cur.azimuth) * k;
      cur.polar += (goal.polar - cur.polar) * k;
      cur.radius += (goal.radius - cur.radius) * k;

      let tx = 0, tz = 0, tr = 0, tPolar = 0;
      if (punch) {
        punch.t += dt / 2.6;
        if (punch.t >= 1) punch = null;
        else {
          const s = Math.sin(Math.min(1, punch.t) * Math.PI) * punch.strength;
          tx = punch.x * s * 0.55;
          tz = punch.z * s * 0.55;
          tr = -5.2 * s;
          tPolar = -0.1 * s;
        }
      }
      shakeAmp = Math.max(0, shakeAmp - dt * 1.5);
      const shX = shakeAmp * (Math.sin(elapsed * 61.7) + Math.sin(elapsed * 47.3) * 0.6) * 0.09;
      const shY = shakeAmp * (Math.sin(elapsed * 55.1 + 2.0) + Math.sin(elapsed * 71.9) * 0.5) * 0.07;

      const polar = cur.polar + tPolar;
      const radius = Math.max(6, cur.radius + tr);
      const sp = Math.sin(polar), y = Math.cos(polar);
      camera.position.set(
        target.x + tx + radius * sp * Math.sin(cur.azimuth) + shX,
        target.y + radius * y + shY,
        target.z + tz + radius * sp * Math.cos(cur.azimuth),
      );
      camera.lookAt(target.x + tx * 0.7, target.y + TILE_TOP * 0.4, target.z + tz * 0.7);
    },
  };
}
