// power.js — Seeker Platform Framework
//
// LIMIT ANSWERED: battery. A 3D scene at full tilt is one of the fastest
// ways to drain a handset, and a title that eats the user's battery gets
// uninstalled, not admired. When power pressure is real, the scene drops
// to a low-power profile preemptively — frame cap, halved particles,
// post off — instead of waiting for the user (or the OS) to notice.
//
// HOLE ANSWERED: P-1 — the Battery API mostly doesn't exist where the
// framework runs. navigator.getBattery() is not exposed in Android
// WebView, the framework's primary habitat; a guard that silently
// no-ops there is a feature the docs claim and the device doesn't have.
// So the guard is capability-gated and HONEST about its own state. It
// senses in one of three modes and REPORTS which:
//
//   'api'   — a Battery API object (or an injected battery from a
//             native-shell bridge — the dApp shell can supply battery
//             state the WebView hides; same object shape).
//   'proxy' — no battery object, but pressure signals exist: the guard
//             infers power pressure from the governor's own evidence
//             (sustained thermal-proxy step-downs, fps trend) via
//             options.proxy.read() → { pressure: 0..1 }. See
//             proxySignalFromGovernor() for the reference signal.
//   'none'  — neither. The guard says so, in start()'s result and in
//             guard.sensingMode, and never changes mode. A guard that
//             cannot run must say so, never silently pass.
//
// HOLE ANSWERED: P-2 — charging state flaps (loose cable, charge
// renegotiation) and a naive guard flaps the whole profile with it.
// Mode flips therefore require the triggering state to be SUSTAINED
// for dwellMs (injectable clock). Adoption sets dwellMs in minutes;
// the default of 0 keeps the raw signal (documented, deliberate).
//
// HOLE ANSWERED: P-4 (profile half) — shedding bloom in low power
// turns the lights off, because the scene's light IS its emissive +
// bloom. LOW_POWER_PROFILE therefore carries an emissiveLift the
// scene applies while post is off: legibility invariance across
// power modes, not pixel invariance.
//
// The guard only reports mode; the adopter wires mode → governor clamp /
// frame cap (see FRAMEWORK.md attach points). Product-agnostic, no
// imports. Thresholds are ESTIMATES until the adopting title's on-device
// measurement pass runs (see PLATFORM.md honesty clause).

export const LOW_POWER_PROFILE = { fpsCap: 30, particleFraction: 0.5, post: false, emissiveLift: 1.3 };
export const FULL_PROFILE = { fpsCap: 60, particleFraction: 1.0, post: true, emissiveLift: 1.0 };

export const SENSING_MODES = Object.freeze({ API: 'api', PROXY: 'proxy', NONE: 'none' });

// Reference proxy signal (P-1 ladder rung b): derives a 0..1 pressure
// reading from a governor-shaped object ({ state: { lastWindowFps,
// level }, tier }). Sustained fps shortfall weighs most; already
// having stepped down for thermal reasons is corroborating evidence.
export function proxySignalFromGovernor(governor, { targetFps = 60 } = {}) {
  return {
    read() {
      const s = governor?.state ?? {};
      const fps = typeof s.lastWindowFps === 'number' ? s.lastWindowFps : targetFps;
      const shortfall = Math.max(0, (targetFps - fps) / targetFps);
      const stepped = Math.min(0.3, (s.level ?? 0) * 0.1);
      return { pressure: Math.min(1, shortfall * 2 + stepped) };
    },
  };
}

export function createPowerGuard(options = {}) {
  const enterAt = options.enterAt ?? 0.4;  // ≤40% and discharging → low-power
  const exitAt = options.exitAt ?? 0.45;   // hysteresis band: no flapping at the line
  const proxyEnter = options.proxyEnter ?? 0.7;  // pressure ≥ → low-power
  const proxyExit = options.proxyExit ?? 0.4;    // pressure ≤ → full
  const dwellMs = options.dwellMs ?? 0;          // P-2 sustained-state window
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;

  let battery = null;
  let proxy = options.proxy ?? null;
  let sensing = SENSING_MODES.NONE;
  let mode = 'full';
  let listening = false;
  // P-2: the candidate mode and when its triggering state was first seen.
  let candidate = null;
  let candidateSince = 0;

  function snapshot() {
    if (sensing === SENSING_MODES.API && battery) {
      return { sensing, level: battery.level, charging: !!battery.charging, pressure: null };
    }
    if (sensing === SENSING_MODES.PROXY && proxy) {
      return { sensing, level: null, charging: null, pressure: proxy.read().pressure };
    }
    return { sensing, level: null, charging: null, pressure: null };
  }

  function desiredMode() {
    if (sensing === SENSING_MODES.API && battery) {
      if (!battery.charging && battery.level <= enterAt) return 'low-power';
      if (battery.charging || battery.level > exitAt) return 'full';
      return mode; // inside the hysteresis band: hold
    }
    if (sensing === SENSING_MODES.PROXY && proxy) {
      const { pressure } = proxy.read();
      if (pressure >= proxyEnter) return 'low-power';
      if (pressure <= proxyExit) return 'full';
      return mode;
    }
    return mode;
  }

  function evaluate() {
    if (sensing === SENSING_MODES.NONE) return mode;
    const next = desiredMode();
    if (next === mode) { candidate = null; return mode; }
    // P-2: a flip must be sustained for dwellMs before it lands.
    const t = now();
    if (candidate !== next) { candidate = next; candidateSince = t; }
    if (dwellMs > 0 && t - candidateSince < dwellMs) return mode;
    candidate = null;
    mode = next;
    if (onChange) {
      onChange(mode, mode === 'low-power' ? LOW_POWER_PROFILE : FULL_PROFILE, snapshot());
    }
    return mode;
  }

  const onBatteryEvent = () => evaluate();

  return {
    // Resolves to { supported, sensing, mode }. supported is false ONLY
    // in 'none' mode — and then sensing says why, out loud.
    async start() {
      if (options.battery) {
        battery = options.battery;
        sensing = SENSING_MODES.API;
      } else if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
        try {
          battery = await navigator.getBattery();
          if (battery) sensing = SENSING_MODES.API;
        } catch {
          battery = null;
        }
      }
      if (sensing !== SENSING_MODES.API && proxy && typeof proxy.read === 'function') {
        sensing = SENSING_MODES.PROXY;
      }
      if (sensing === SENSING_MODES.NONE) return { supported: false, sensing, mode };
      if (battery && typeof battery.addEventListener === 'function') {
        battery.addEventListener('levelchange', onBatteryEvent);
        battery.addEventListener('chargingchange', onBatteryEvent);
        listening = true;
      }
      evaluate();
      return { supported: true, sensing, mode };
    },
    stop() {
      if (battery && listening && typeof battery.removeEventListener === 'function') {
        battery.removeEventListener('levelchange', onBatteryEvent);
        battery.removeEventListener('chargingchange', onBatteryEvent);
      }
      listening = false;
    },
    // Re-evaluate now (bridges that poll, proxy signals, and tests,
    // drive mode this way).
    refresh() {
      return evaluate();
    },
    get mode() {
      return mode;
    },
    get profile() {
      return mode === 'low-power' ? LOW_POWER_PROFILE : FULL_PROFILE;
    },
    // P-1 honesty surface: 'api' | 'proxy' | 'none'. A title can log
    // it, show it in diagnostics, or gate features on it — what it
    // cannot do is mistake 'none' for protection.
    get sensingMode() {
      return sensing;
    },
    get supported() {
      return sensing !== SENSING_MODES.NONE;
    },
    get snapshot() {
      return snapshot();
    },
  };
}
