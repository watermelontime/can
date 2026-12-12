// All rights reserved. (c) 2026 //
// =============================================================================
// sim_rxd_sync.js — synchronization of RXD to the CAN clock of the node (§7.0).
// Shift register of RXD_SYNC_STAGES flip-flops, clocked by the node clock:
//   RXD (asynchronous, after t_cc_tc_rx) -> FF1 -> FF2 -> RX_CC (synchronous)
// An RXD edge appears on RX_CC 1 .. 2 clock periods later (2 flip-flops).
// The CAN controller runs on the same clock, so at a clock edge it sees the
// RX_CC level from before this edge. Metastability is not modelled.
// =============================================================================

import { RECESSIVE, clkPeriodNs } from './sim_bittiming.js';
import { pushEdge } from './sim_channel.js';

export const RXD_SYNC_STAGES = 2;

// FF1 takes the RXD level from just before the clock edge (ns): an RXD change exactly at the clock edge is
// only taken at the next one. Otherwise the result would depend on the order in which the nodes are processed.
const SETUP = 1e-6;

// Worst case delay RXD -> RX_CC in ns (clock of the node incl. df).
export function rxdSyncDelayNs(node) {
  return RXD_SYNC_STAGES * clkPeriodNs(node.clkMHz, node.df);
}

export class RxdSync {
  constructor(clkPer) {
    this.clkPer = clkPer;
    this.ff = new Array(RXD_SYNC_STAGES).fill(RECESSIVE);
    this.rxcc = [];   // output signal (edge list)
  }

  get out() {
    return this.ff[this.ff.length - 1];
  }

  // Clock edge at time t; rxdAt(t) = RXD level at time t. Returns the RX_CC level
  // from before the edge, i.e. the level the CAN controller samples at t.
  clock(t, rxdAt) {
    const before = this.out;
    this.ff.pop();
    this.ff.unshift(rxdAt(t - SETUP));
    if (this.out !== before) pushEdge(this.rxcc, t, this.out);
    return before;
  }

  // Time at which an RXD change at time t becomes visible on RX_CC.
  outTime(t) {
    return (Math.floor((t + SETUP) / this.clkPer) + RXD_SYNC_STAGES) * this.clkPer;
  }
}
