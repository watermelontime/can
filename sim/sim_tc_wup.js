// All rights reserved. (c) 2026 //
// =============================================================================
// sim_tc_wup.js — transceiver wake-up pattern (WUP) detection, display only (spec §10.7).
// ISO 11898-2 Figure A.16 (WUP4) / A.17, timings Table A.16. Evaluated after the simulation on the
// digital bus level at the node (wired-AND of both TX_bus, the far one after t_cable); no feedback.
//   wait --rec > t_filter--> INI --dom > t_filter--> A --rec--> B --dom--> C --rec--> D (final)
//   A, B, C: t_wake (started on entering A) expired -> wait.
//   The t_filter timer restarts with every bus edge and on entering the wait state (also at t = 0).
// TC mode: low-power until D, then "WUP detected" for t_flag, then "wake flagged".
// =============================================================================

import { DOMINANT, RECESSIVE } from './sim_bittiming.js';

export const WUP_WAIT = 'wait';
export const WUP_INI = 'INI';
export const WUP_A = 'A';
export const WUP_B = 'B';
export const WUP_C = 'C';
export const WUP_D = 'D';

export const TC_MODE_LOW_POWER = 'low-power';
export const TC_MODE_WUP_DETECTED = 'WUP detected';
export const TC_MODE_WAKE_FLAGGED = 'wake flagged';

// Level that has to last longer than t_filter in a state, and the following state.
const STEP = {
  [WUP_WAIT]: [RECESSIVE, WUP_INI],
  [WUP_INI]: [DOMINANT, WUP_A],
  [WUP_A]: [RECESSIVE, WUP_B],
  [WUP_B]: [DOMINANT, WUP_C],
  [WUP_C]: [RECESSIVE, WUP_D],
};
const T_WAKE_STATES = new Set([WUP_A, WUP_B, WUP_C]);

// Constant-level runs [{ t0, t1, v }] of an edge list (initial level recessive) up to endT.
function runs(bus, endT) {
  const out = [];
  let t = 0;
  let v = RECESSIVE;
  for (const e of bus) {
    if (e.t >= endT) break;
    if (e.v === v) continue;
    if (e.t > t) out.push({ t0: t, t1: e.t, v });
    t = Math.max(t, e.t);
    v = e.v;
  }
  if (endT > t) out.push({ t0: t, t1: endT, v });
  return out;
}

// bus = digital bus level at the node ([{ t, v }]); trx = transceiver parameters
// (t_filter [ns], t_wake [µs], t_flag [ns]). Returns { states, modes } as segment lists [{ t0, t1, state }].
export function tcWupDetection(bus, endT, trx) {
  const tFilter = trx.t_filter;
  const tWake = trx.t_wake * 1000;
  const marks = [{ t: 0, state: WUP_WAIT }];
  let state = WUP_WAIT;
  let filterStart = 0;  // t_filter timer reset (entering the wait state)
  let wakeStart = 0;
  let detectedAt = null;
  for (const r of runs(bus, endT)) {
    while (state !== WUP_D) {
      const [need, next] = STEP[state];
      const from = Math.max(r.t0, filterStart);
      const tStep = r.v === need && r.t1 - from > tFilter ? from + tFilter : Infinity;
      const tExpire = T_WAKE_STATES.has(state) ? wakeStart + tWake : Infinity;
      if (tExpire < r.t1 && tExpire <= tStep) {
        state = WUP_WAIT;
        filterStart = tExpire;
        marks.push({ t: tExpire, state });
      } else if (tStep < Infinity) {
        state = next;
        if (state === WUP_A) wakeStart = tStep;
        if (state === WUP_D) detectedAt = tStep;
        marks.push({ t: tStep, state });
      } else {
        break;
      }
    }
  }
  const segs = (list) => list
    .map((m, i) => ({ t0: m.t, t1: Math.min(list[i + 1]?.t ?? endT, endT), state: m.state }))
    .filter((s) => s.t1 > s.t0);
  const modes = [{ t: 0, state: TC_MODE_LOW_POWER }];
  if (detectedAt !== null) {
    modes.push({ t: detectedAt, state: TC_MODE_WUP_DETECTED });
    modes.push({ t: detectedAt + trx.t_flag, state: TC_MODE_WAKE_FLAGGED });
  }
  return { states: segs(marks), modes: segs(modes) };
}
