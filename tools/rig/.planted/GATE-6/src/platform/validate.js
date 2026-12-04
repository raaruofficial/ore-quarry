// validate.js — Seeker Platform Framework
//
// HOLES ANSWERED: X-5 + X-7 — the scene trusted the feed completely,
// and JS numbers silently break the contract's integer promise.
// Contract fields arrive unvalidated at most consumers: a cell index
// out of range, a negative amount, an event for a segment never
// opened, a display string carrying markup. One malformed event can
// corrupt state, throw inside the render loop, or inject HTML — in
// every adopting title the same way. And amounts are integers in the
// smallest unit, but a JS number is a double: past 2^53 the integers
// stop being exact, and float division rounds silently — in the one
// product family whose credibility is its numbers.
//
// THE LAYER: every event crosses validateEvent() at the feed boundary
// before any fold sees it.
//   - Schema + range checks per kind (envelope always; kind fields
//     when the title registers a schema for the kind).
//   - Money/integer fields must be SAFE integers within the schema's
//     declared envelope (max) — never floats, never beyond 2^53.
//   - REJECT-AND-LOG, never throw, never apply partially: a bad event
//     returns { ok:false, errors } and is dropped whole; the stream
//     survives it.
//   - Display strings are data, never markup: consumers render them
//     via textContent only (the facts board does; the rule is the
//     framework's, stated in FRAMEWORK.md).
//
// Schemas: { fields: { name: { type:'int'|'string'|'bool'|'any',
//   required?, min?, max?, money? } } }. `money:true` = must be a safe
// integer ≥ 0 and ≤ max (the field's numeric envelope, X-7).
// Product-agnostic, no imports.

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

export function validateEvent(event, schemas = {}) {
  const errors = [];
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return { ok: false, errors: ['event is not an object'] };
  }
  // Envelope — every event, every title.
  if (typeof event.kind !== 'string' || !event.kind) errors.push('kind must be a non-empty string');
  if (event.seq !== undefined && (!Number.isSafeInteger(event.seq) || event.seq < 0)) {
    errors.push('seq must be a non-negative safe integer');
  }
  const schema = typeof event.kind === 'string' ? schemas[event.kind] : undefined;
  if (schema?.fields) {
    for (const [name, rule] of Object.entries(schema.fields)) {
      const value = event[name];
      if (value === undefined || value === null) {
        if (rule.required) errors.push(`${event.kind}.${name} is required`);
        continue;
      }
      checkField(`${event.kind}.${name}`, value, rule, errors);
    }
  }
  return { ok: errors.length === 0, errors };
}

function checkField(label, value, rule, errors) {
  switch (rule.type) {
    case 'int': {
      if (!Number.isSafeInteger(value)) { errors.push(`${label} must be a safe integer`); return; }
      if (rule.min !== undefined && value < rule.min) errors.push(`${label} ${value} is below min ${rule.min}`);
      if (rule.max !== undefined && value > rule.max) errors.push(`${label} ${value} exceeds max ${rule.max}`);
      if (rule.money) {
        if (value < 0) errors.push(`${label} is a money field and must not be negative`);
        if (Math.abs(value) > (rule.max ?? MAX_SAFE)) {
          errors.push(`${label} exceeds the numeric envelope — carry it as string/BigInt above the envelope (X-7)`);
        }
      }
      return;
    }
    case 'string': {
      if (typeof value !== 'string') { errors.push(`${label} must be a string`); return; }
      if (rule.maxLength !== undefined && value.length > rule.maxLength) {
        errors.push(`${label} exceeds maxLength ${rule.maxLength}`);
      }
      return;
    }
    case 'bool': {
      if (typeof value !== 'boolean') errors.push(`${label} must be a boolean`);
      return;
    }
    default:
      return; // 'any' — presence was the only claim
  }
}

// createValidator({ schemas, onReject }) — a boundary object for a
// feed adapter: push(event) returns the event when valid, null when
// rejected (and reports it). Rejections are counted, never thrown.
export function createValidator({ schemas = {}, onReject } = {}) {
  let rejected = 0;
  return {
    push(event) {
      const { ok, errors } = validateEvent(event, schemas);
      if (ok) return event;
      rejected += 1;
      if (typeof onReject === 'function') onReject(event, errors);
      return null;
    },
    get rejectedCount() { return rejected; },
  };
}
