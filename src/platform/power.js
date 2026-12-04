// power.js — Seeker Platform Framework
//
// LIMIT ANSWERED: battery. A 3D scene at full tilt is one of the fastest
// ways to drain a handset, and a title that eats the user's battery gets
// uninstalled, not admired. When the battery is low AND the device is not
// charging, the scene drops to a low-power profile preemptively — frame
// cap, halved particles, post off — instead of waiting for the user (or
// the OS) to notice.
//
// Charging, or charge above the threshold, means the full profile. Where
// the Battery API is absent (some WebViews, desktop browsers), the guard
// is a graceful no-op: it reports unsupported and never changes mode.
//
// The guard only reports mode; the adopter wires mode → governor clamp /
// frame cap (see FRAMEWORK.md attach points). Product-agnostic, no
// imports. Thresholds are ESTIMATES until the adopting title's on-device
// measurement pass runs (see PLATFORM.md honesty clause).

export const LOW_POWER_PROFILE = { fpsCap: 30, particleFraction: 0.5, post: false };
export const FULL_PROFILE = { fpsCap: 60, particleFraction: 1.0, post: true };

export function createPowerGuard(options = {}) {
  const enterAt = options.enterAt ?? 0.4;  // ≤40% and discharging → low-power
  const exitAt = options.exitAt ?? 0.45;   // hysteresis band: no flapping at the line
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;

  let battery = null;
  let mode = 'full';
  let listening = false;

  function snapshot() {
    return battery
      ? { level: battery.level, charging: !!battery.charging }
      : { level: null, charging: null };
  }

  function evaluate() {
    if (!battery) return mode;
    let next = mode;
    if (!battery.charging && battery.level <= enterAt) next = 'low-power';
    else if (battery.charging || battery.level > exitAt) next = 'full';
    if (next !== mode) {
      mode = next;
      if (onChange) onChange(mode, mode === 'low-power' ? LOW_POWER_PROFILE : FULL_PROFILE, snapshot());
    }
    return mode;
  }

  const onBatteryEvent = () => evaluate();

  return {
    // Resolves to { supported, mode }. An injected options.battery (test
    // doubles, native bridges) is used directly; otherwise the Battery
    // API is queried. Absent API → supported:false, permanent no-op.
    async start() {
      if (options.battery) {
        battery = options.battery;
      } else if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
        try {
          battery = await navigator.getBattery();
        } catch {
          battery = null;
        }
      }
      if (!battery) return { supported: false, mode };
      if (typeof battery.addEventListener === 'function') {
        battery.addEventListener('levelchange', onBatteryEvent);
        battery.addEventListener('chargingchange', onBatteryEvent);
        listening = true;
      }
      evaluate();
      return { supported: true, mode };
    },
    stop() {
      if (battery && listening && typeof battery.removeEventListener === 'function') {
        battery.removeEventListener('levelchange', onBatteryEvent);
        battery.removeEventListener('chargingchange', onBatteryEvent);
      }
      listening = false;
    },
    // Re-evaluate now (bridges that poll, and tests, drive mode this way).
    refresh() {
      return evaluate();
    },
    get mode() {
      return mode;
    },
    get profile() {
      return mode === 'low-power' ? LOW_POWER_PROFILE : FULL_PROFILE;
    },
    get supported() {
      return !!battery;
    },
  };
}
