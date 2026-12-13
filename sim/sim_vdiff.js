// All rights reserved. (c) 2026 //
// =============================================================================
// sim_vdiff.js — differential bus level (Vdiff) for display only (spec §10.6).
// The simulation itself uses the digital wired-AND of TX_bus (sim_channel.js).
// Driver state of one transceiver on bus time (at its own bus pins):
//   'z'    high ohmic (FAST_RX)                      — passive
//   'rec'  recessive (SIC, level 1)                  — passive
//   'arec' active recessive (SIC, t_pas_rec_start)   — treated as passive here
//   'dom'  dominant (SIC, level 0)
//   'l0' / 'l1'  FAST_TX level_0 / level_1
// Bus level at a node = combination of its own driver and the far driver (after t_cable):
//   both passive -> 'rec'; one passive -> the other; equal -> that level;
//   dom + l0 -> 'dom'; dom + l1 -> 'x'; l0 + l1 -> 'x' (undetermined).
// =============================================================================

import { levelAt } from './sim_channel.js';

export const VDIFF_DOM = 'dom';
export const VDIFF_L0 = 'l0';
export const VDIFF_REC = 'rec';
export const VDIFF_L1 = 'l1';
export const VDIFF_X = 'x';

const PASSIVE = new Set(['z', 'rec', 'arec']);

const inSegs = (segs, t) => segs.some((s) => t >= s.t0 && t < s.t1);

// Driver state of transceiver `trx` (class Transceiver) at bus time t. trx.txdrv is recorded together with
// TX_bus (same edge times, incl. delay and asymmetry), so Vdiff changes exactly with TX_bus.
function driveAt(trx, hiZ, actRec, t) {
  if (inSegs(hiZ, t)) return 'z';
  const v = levelAt(trx.txdrv, t, VDIFF_REC);
  return v === VDIFF_REC && inSegs(actRec, t) ? 'arec' : v;
}

export function combineDrive(a, b) {
  const pa = PASSIVE.has(a);
  const pb = PASSIVE.has(b);
  if (pa && pb) return VDIFF_REC;
  if (pa) return b;
  if (pb) return a;
  if (a === b) return a;
  const pair = new Set([a, b]);
  if (pair.has(VDIFF_DOM) && pair.has(VDIFF_L0)) return VDIFF_DOM;
  return VDIFF_X;  // dom + l1, l0 + l1
}

// Times at which the driver state of a transceiver may change (bus time).
function driveTimes(trx, hiZ, actRec) {
  const ts = trx.txdrv.map((e) => e.t);
  for (const s of [...hiZ, ...actRec]) ts.push(s.t0, s.t1);
  return ts;
}

// Vdiff as seen at node i: edge list [{ t, v }] with v in dom / l0 / rec / l1 / x (initial 'rec'),
// plus the undetermined intervals [{ t0, t1 }].
// drv[k] = { trx, hiZ, actRec } of node k; c = t_cable; endT = end of the simulation.
export function busVdiff(drv, i, c, endT) {
  const me = drv[i];
  const far = drv[1 - i];
  const times = [...driveTimes(me.trx, me.hiZ, me.actRec),
    ...driveTimes(far.trx, far.hiZ, far.actRec).map((t) => t + c)]
    .filter((t) => t >= 0 && t <= endT)
    .sort((a, b) => a - b);
  const sig = [];
  let prev = VDIFF_REC;
  for (const t of times) {
    const v = combineDrive(driveAt(me.trx, me.hiZ, me.actRec, t), driveAt(far.trx, far.hiZ, far.actRec, t - c));
    if (v === prev) continue;
    if (sig.length && Math.abs(sig[sig.length - 1].t - t) < 1e-9) {
      sig.pop();  // several changes at the same time: keep the last one
      prev = sig.length ? sig[sig.length - 1].v : VDIFF_REC;
      if (v === prev) continue;
    }
    sig.push({ t, v });
    prev = v;
  }
  const undef = [];
  sig.forEach((e, k) => {
    if (e.v === VDIFF_X) undef.push({ t0: e.t, t1: sig[k + 1]?.t ?? endT });
  });
  return { sig, undef };
}
