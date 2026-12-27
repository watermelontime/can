// All rights reserved. (c) 2026 //
// =============================================================================
// sim_engine.js — clocked co-simulation of both nodes (spec §12).
// Each node's RXD synchronizer, BTL, BSP and PWM encoder tick on the node's own clock (incl. df).
// Clock ticks of both nodes are processed in global time order; transceivers,
// channel and bus are evaluated online from the edges produced so far. All
// paths have a positive delay, so every RXD sample only depends on the past.
// =============================================================================

import { DOMINANT, RECESSIVE, derivePwm, bitLenNs } from './sim_bittiming.js';
import { buildBitSequence, Bsp, IDLE_BIT } from './sim_bsp.js';
import { Btl } from './sim_btl.js';
import { PwmEncoder } from './sim_pwm.js';
import { RxdSync } from './sim_rxd_sync.js';
import { Transceiver, STATE_SIC } from './sim_transceiver.js';
import { busVdiff } from './sim_vdiff.js';
import { tcWupDetection } from './sim_tc_wup.js';
import {
  levelAt, dominantIn, pushEdge, delaySignal, wiredAnd,
} from './sim_channel.js';

class SimNode {
  constructor(node, idx, ownSeq, otherSeq, cfg) {
    this.node = node;
    this.idx = idx;
    this.ch = node.channel;
    // Node is idle until txStartT, then sends one Idle bit (recessive) before its SOF. At the SP of
    // the Idle bit it decides: recessive => transmitter, dominant => receiver. A recessive->dominant
    // edge before that SP is a hard sync: before txStartT the Idle bit starts at the edge, during the
    // Idle bit its PhaseSeg1 is lengthened by the full phase error.
    this.txStartT = node.txStartDelay || 0;
    this.idle = true;      // before the Idle bit
    this.inIdleBit = false;
    this.roles = [{ t: 0, role: 'idle' }];
    this.btl = new Btl(node);
    this.rxdSync = new RxdSync(this.btl.clkPer);
    this.bsp = new Bsp(ownSeq, otherSeq);
    const pwm = derivePwm(node);
    this.pwm = pwm ? new PwmEncoder(pwm) : null;
    this.trx = new Transceiver(node.transceiver);
    this.k = 0;
    this.txLevel = RECESSIVE;
    this.txcc = [];
    this.bits = [];
    this.syncEdges = [];   // synchronizing edges (phase error band)
    this.rec = null;
    this.done = false;
    this.errorAt = null;
    this.lostAt = null;
  }

  get nextT() {
    return this.k * this.btl.clkPer;
  }

  setRole(t, role) {
    this.roles.push({ t, role });
  }

  // Idle: evaluate RX_CC at the end of every (arb) tq; a recessive->dominant
  // edge is a hard sync, the edge tq becomes the SyncSeg of the Idle bit.
  idleTick(t, level) {
    const brp = this.node.bt.arb.brp;
    if (this.k === 0 || this.k % brp !== 0) return;
    const edge = this.btl.prevRx === RECESSIVE && level === DOMINANT;
    this.btl.prevRx = level;
    if (!edge) return;
    this.idle = false;
    this.beginIdleBit(t - brp * this.btl.clkPer, 1);
    this.btl.synced = true;
  }

  beginIdleBit(t, startPos = 0) {
    this.inIdleBit = true;
    this.beginBit(t, startPos, IDLE_BIT, RECESSIVE);
  }

  beginBit(t, startPos = 0, b = this.bsp.bit, value = this.bsp.drive()) {
    this.btl.begin(b.phase, startPos);
    this.rec = {
      name: b.name, field: b.field, subfield: b.subfield, phase: b.phase, stuff: b.stuff, value,
      t0: t, t1: null, spTime: null, sampled: null, error: false,
      prop: this.btl.cfg.prop, ps1: this.btl.ps1, tqNs: this.btl.tqNs,
      nomPs1: this.btl.cfg.ps1, nomPs2: this.btl.cfg.ps2,
      noSync: !this.inIdleBit && this.bsp.isTx && b.phase === 'data', // a transmitter does not synchronize in the data phase
    };
    this.bits.push(this.rec);
    if (b.name === 'ADH' && this.pwm) this.pwm.start(this.bsp.isTx);
  }

  closeRec(t1) {
    this.rec.t1 = t1;
    this.rec.ps1 = this.btl.ps1;
  }

  // End the current bit at t and start the next one; startPos tq of the next
  // bit already elapsed.
  endBit(t, startPos = 0) {
    this.closeRec(t);
    if (this.inIdleBit) {
      // transmitter: its own SOF follows; receiver: the Idle bit was the other node's SOF
      this.inIdleBit = false;
      if (!this.bsp.isTx) this.bsp.next();
      this.beginBit(t, startPos);
      return;
    }
    if (this.rec.name === 'FCP0' && this.pwm) this.pwm.stop();
    this.bsp.next();
    if (this.bsp.done) this.finish();
    else this.beginBit(t, startPos);
  }

  finish() {
    this.done = true;
    if (this.pwm) this.pwm.stop();
  }

  // The edge tq (which just elapsed) becomes the SyncSeg of the bit starting at the edge.
  hardSync(t, mode) {
    const tEdge = t - this.btl.tqNs;
    if (mode === 'next') {
      this.endBit(tEdge, 1);
    } else {
      if (this.bits.length > 1) this.bits[this.bits.length - 2].t1 = tEdge;
      this.btl.begin(this.rec.phase, 1);
      Object.assign(this.rec, { t0: tEdge, spTime: null, sampled: null });
    }
    this.btl.synced = true;
  }

  samplePoint(t, rx) {
    this.rec.spTime = t;
    this.rec.sampled = rx;
    if (this.inIdleBit) {
      if (rx === DOMINANT) this.bsp.becomeReceiver();
      this.setRole(t, this.bsp.role);
      return;
    }
    const res = this.bsp.sample(rx);
    this.rec.name = this.bsp.bit.name;
    if (res.lost) {
      this.lostAt = t;
      this.setRole(t, 'receiver');
    }
    if (res.error) {
      this.rec.error = true;
      this.errorAt = t;
      this.closeRec(this.rec.t0 + this.btl.len * this.btl.tqNs);
      this.finish();
    }
  }

  // rxdAt(t) = RXD level at time t (input of the synchronizer).
  tick(t, rxdAt) {
    const rx = this.rxdSync.clock(t, rxdAt); // RX_CC level seen by the CAN controller
    if (this.idle) {
      // An edge seen in the elapsed tq has priority over the start of the Idle bit at this tick.
      this.idleTick(t, rx);
      if (this.idle) {
        if (t < this.txStartT) {
          this.k++;
          return;
        }
        this.idle = false;
        this.beginIdleBit(t);
      }
    } else {
      const ctx = {
        isTx: this.bsp.isTx,
        phase: this.bsp.bit.phase,
        drivingDominant: !this.inIdleBit && this.bsp.drive() === DOMINANT,
        // Idle bit: an edge before its SP lengthens it (PhaseSeg1), an edge after its SP starts the SOF.
        hardSyncMode: (btl) => (this.inIdleBit
          ? (btl.edgeAfterSp ? 'next' : 'lengthen')
          : this.bsp.hardSyncMode(btl.edgeAfterSp)),
        // Called before the synchronization changes the bit: t = end of the edge tq.
        onSyncEdge: (e) => {
          const tq = this.btl.tqNs;
          this.syncEdges.push({
            t, tq, ref: this.rec.t0 + e.refTq * tq, inSync: e.inSync, hard: e.hard,
            sjw: this.btl.cfg.sjw * tq,
          });
        },
      };
      const ev = this.btl.clock(() => rx, ctx);
      if (ev?.hardSync) this.hardSync(t, ev.hardSync);
      else if (ev?.sp) this.samplePoint(t, ev.rx);
      else if (ev?.end) this.endBit(t - ev.carry * this.btl.tqNs, ev.carry);
    }
    const nrz = this.inIdleBit ? RECESSIVE : this.bsp.drive();
    const pwmLevel = this.pwm ? this.pwm.tick(nrz) : null;
    const level = this.done ? RECESSIVE : (pwmLevel ?? nrz);
    if (level !== this.txLevel) {
      this.txLevel = level;
      pushEdge(this.txcc, t, level);
      this.trx.feed(t + this.ch.t_cc_tc_tx, level);
    }
    this.k++;
  }
}

// Segment lengths (ns) of a finished bit record; ps1Sync/ps2Sync flag segments
// whose length differs from nominal due to synchronization.
function segments(rec) {
  const tq = rec.tqNs;
  let rest = rec.t1 - rec.t0;
  const take = (n) => {
    const d = Math.max(0, Math.min(n, rest));
    rest -= d;
    return d;
  };
  const sync = take(tq);
  const prop = take(rec.prop * tq);
  const ps1 = take(rec.ps1 * tq);
  const ps2 = Math.max(0, rest);
  const differs = (ns, nomTq) => Math.abs(ns - nomTq * tq) > tq / 2;
  return {
    sync, prop, ps1, ps2,
    ps1Sync: differs(ps1, rec.nomPs1),
    ps2Sync: differs(ps2, rec.nomPs2),
  };
}

// Phase errors (ns) of a node's synchronizing edges, ISO 11898-1 sign:
//   late edge  (after the SyncSeg, before the SP): PE = edge - SyncSeg right end > 0
//   early edge (after the SP):                     PE = edge - nominal bit end   < 0
//   edge in the SyncSeg:                           PE = 0
// The edge time is taken from RX_CC, i.e. it is a clock edge of the node (the BTL sees it at the end of the edge tq).
// [from, to] = time span for which this edge is "the next synchronizing edge"; it
// does not reach back over bits in which the node does not synchronize.
function phaseErrors(m, rxcc) {
  const eps = 1e-6;
  const noSync = m.bits.filter((b) => b.noSync);
  const out = [];
  let j = 0;
  let from = m.bits.length ? m.bits[0].t0 : 0;
  for (const s of m.syncEdges) {
    while (j < rxcc.length && rxcc[j].t < s.t - eps) j++;
    let tEdge = s.t;
    for (let k = j - 1; k >= 0 && rxcc[k].t > s.t - s.tq - eps; k--) {
      if (rxcc[k].v === DOMINANT) { tEdge = rxcc[k].t; break; }
    }
    const pe = s.inSync ? 0 : tEdge - s.ref;
    const to = Math.max(tEdge, s.inSync ? tEdge : s.ref);
    for (const b of noSync) if (b.t0 < tEdge && b.t1 > from) from = b.t1;
    out.push({ tEdge, ref: s.inSync ? tEdge : s.ref, pe, sjw: s.sjw, hard: s.hard, from, to });
    from = to;
  }
  return out;
}

export function runSimulation(cfg) {
  const c = cfg.bus.t_cable;
  const seqs = cfg.nodes.map((n) => buildBitSequence(n));
  const nodes = cfg.nodes.map((n, i) => new SimNode(n, i, seqs[i], seqs[1 - i], cfg));

  const n0 = cfg.nodes[0];
  const nominal = seqs[0].reduce(
    (s, b) => s + bitLenNs(n0.clkMHz, n0.bt[b.phase].brp, n0.df, n0.bt[b.phase]), 0,
  );
  const idleBitT = Math.max(...cfg.nodes.map((n) => bitLenNs(n.clkMHz, n.bt.arb.brp, n.df, n.bt.arb)));
  const maxT = 2 * nominal + 10000 + idleBitT + Math.max(...nodes.map((m) => m.txStartT));

  // RXD level of node i at time t (input of the synchronizer): own TX_bus directly, far TX_bus after
  // t_cable, then t_tc_rx with rising-edge asymmetry, then t_cc_tc_rx.
  const rxdAt = (i) => (t) => {
    const me = nodes[i].trx;
    const far = nodes[1 - i].trx;
    const trx = me.trx;
    const x = t - nodes[i].ch.t_cc_tc_rx;
    const a = me.stateAt(x) === STATE_SIC ? trx.a_sic_rx : trx.a_fast_rx;
    const y = x - trx.t_tc_rx;
    if (a >= 0) {
      return dominantIn(me.txbus, y - a, y) || dominantIn(far.txbus, y - a - c, y - c)
        ? DOMINANT : RECESSIVE;
    }
    const lv = (tau) => Math.min(levelAt(me.txbus, tau), levelAt(far.txbus, tau - c));
    return Math.max(lv(y), lv(y - a));
  };
  const rxdFns = nodes.map((_, i) => rxdAt(i));

  for (;;) {
    let n = null;
    for (const m of nodes) if (!m.done && (!n || m.nextT < n.nextT)) n = m;
    if (!n || n.nextT > maxT) break;
    const t = n.nextT;
    for (const m of nodes) m.trx.advanceTo(t);
    n.tick(t, rxdFns[n.idx]);
  }

  let busTotalT = 0;
  for (const m of nodes) {
    if (m.rec && m.rec.t1 === null) m.closeRec(m.nextT);
    for (const r of m.bits) busTotalT = Math.max(busTotalT, r.t1);
  }
  for (const m of nodes) m.trx.advanceTo(busTotalT);
  // The synchronizer of a finished node continues to run (RX_CC waveform up to the end).
  for (const m of nodes) {
    for (; m.nextT <= busTotalT; m.k++) m.rxdSync.clock(m.nextT, rxdFns[m.idx]);
  }

  // RXD edges at the transceiver output (RXD_TC, before t_cc_tc_rx) for drawing (same transformation as rxdAt).
  const buildRxdTc = (i) => {
    const me = nodes[i].trx;
    const trx = me.trx;
    const seen = wiredAnd(me.txbus, delaySignal(nodes[1 - i].trx.txbus, c));
    const out = [];
    for (const e of seen) {
      let tr = e.t + trx.t_tc_rx;
      if (e.v === RECESSIVE) tr += me.stateAt(tr) === STATE_SIC ? trx.a_sic_rx : trx.a_fast_rx;
      pushEdge(out, tr, e.v);
    }
    return out;
  };

  const actRec = nodes.map((m) => m.trx.actRecSegments(busTotalT));
  // Driver states for Vdiff (display only, sim_vdiff.js).
  const drv = nodes.map((m, i) => ({ trx: m.trx, hiZ: m.trx.hiZSegments(busTotalT), actRec: actRec[i] }));

  const nodesOut = nodes.map((m, i) => {
    const roleSegs = m.roles
      .map((r, j) => ({ t0: r.t, t1: m.roles[j + 1]?.t ?? busTotalT, role: r.role }))
      .filter((s) => s.t1 > s.t0);
    const { rxcc } = m.rxdSync;
    // "Active recessive" phases on RXD_TC: own phases plus the far node's phases after t_cable, through the own
    // transceiver. The start is a rising edge, so it gets the RX asymmetry like the RXD edge (buildRxdTc); the end does not.
    const rxdPhases = (segs, extra) => segs.map(({ t0, t1 }) => {
      let s = t0 + extra + m.trx.trx.t_tc_rx;
      s += m.trx.stateAt(s) === STATE_SIC ? m.trx.trx.a_sic_rx : m.trx.trx.a_fast_rx;
      return { t0: s, t1: t1 + extra + m.trx.trx.t_tc_rx };
    }).filter((r) => r.t1 > r.t0);
    const shift = (segs, d) => segs.map(({ t0, t1 }) => ({ t0: t0 + d, t1: t1 + d }));
    const viaSync = (segs) => segs
      .map(({ t0, t1 }) => ({ t0: m.rxdSync.outTime(t0), t1: m.rxdSync.outTime(t1) }))
      .filter((r) => r.t1 > r.t0);
    const busActRec = [...actRec[i], ...shift(actRec[1 - i], c)];
    const rxdTcActRec = [...rxdPhases(actRec[i], 0), ...rxdPhases(actRec[1 - i], c)];
    const rxdActRec = shift(rxdTcActRec, m.ch.t_cc_tc_rx);
    // Vdiff and its undetermined intervals, passed on through the RX path (display only).
    const vdiff = busVdiff(drv, i, c, busTotalT);
    const rxdTcUndef = shift(vdiff.undef, m.trx.trx.t_tc_rx);
    const rxdUndef = shift(rxdTcUndef, m.ch.t_cc_tc_rx);
    const rxdTc = buildRxdTc(i);
    return {
      label: m.node.label,
      clkPer: m.btl.clkPer,  // ns, node clock period incl. df; clock edges at k * clkPer
      role: m.bsp.role,
      roleSegs,
      bits: m.bits.map((r) => ({
        name: r.name, field: r.field, subfield: r.subfield, phase: r.phase, stuff: r.stuff, value: r.value,
        t0: r.t0, t1: r.t1, spTime: r.spTime, sampled: r.sampled, error: r.error, noSync: r.noSync,
        segs: segments(r),
      })),
      pe: phaseErrors(m, rxcc),
      txcc: m.txcc,
      txdTc: delaySignal(m.txcc, m.ch.t_cc_tc_tx),  // TXD at the transceiver input
      txbus: m.trx.txbus,
      busVdiff: vdiff.sig,     // bus level at this node: dom / l0 / rec / l1 / x (display only)
      busActRec,
      busUndef: vdiff.undef,
      rxdTc,                   // RXD at the transceiver output
      rxdTcActRec,
      rxdTcUndef,
      rxd: delaySignal(rxdTc, m.ch.t_cc_tc_rx),  // RXD at the synchronizer input (RX_syn)
      rxdUndef,
      rxcc,                    // after the synchronizer
      rxUndef: viaSync(rxdUndef),
      txState: m.trx.segments(busTotalT),
      txPre: m.trx.preSegments(busTotalT),
      // WUP detection on the digital bus level at this node (display only, sim_tc_wup.js)
      tcWup: tcWupDetection(wiredAnd(m.trx.txbus, delaySignal(nodes[1 - i].trx.txbus, c)), busTotalT, m.trx.trx),
      txHiZ: m.trx.hiZSegments(busTotalT),
      txActRec: actRec[i],
      rxdActRec,
      rxActRec: viaSync(rxdActRec),
      errorAt: m.errorAt,
    };
  });

  const d = n0.bt.data;
  return {
    nodes: nodesOut,
    bus: wiredAnd(nodes[0].trx.txbus, nodes[1].trx.txbus),
    busTotalT,
    dataBitNs: bitLenNs(n0.clkMHz, d.brp, n0.df, d),
  };
}
