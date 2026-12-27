// All rights reserved. (c) 2026 //
// =============================================================================
// sim_main.js — DOM wiring. Builds the configuration form from defaultConfig(),
// runs the simulation and injects the SVG. Only this file and sim_draw.js touch
// the DOM.
// =============================================================================

import {
  defaultConfig, validateConfig, BT_PRESETS, applyPreset, SLIDER_RANGES, EXAMPLE_CONFIGS,
  PROBE_KEYS, defaultProbes,
} from './sim_config.js';
import { runSimulation } from './sim_engine.js';
import { renderResult, timeAxis } from './sim_draw.js';
import { tqPerBit, derivePwm } from './sim_bittiming.js';
import * as drawBt from '../draw_bits_svg.js';
import { RXD_SYNC_STAGES, rxdSyncDelayNs } from './sim_rxd_sync.js';
import { chipSvg, so8Svg } from './sim_chip.js';

const APP_VERSION = 'V0.6.0';
const cfg = defaultConfig();
const SVG_NS = 'http://www.w3.org/2000/svg';

// ---- small form helpers ----------------------------------------------------

function el(tag, attrs = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) e.append(c);
  return e;
}

function svgEl(id, width, height) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('id', id);
  s.setAttribute('width', width);
  s.setAttribute('height', height);
  return s;
}

// ---- value binding ----------------------------------------------------------
// Every displayed value registers a view function; after any change all views
// are refreshed from cfg, so copies (setup / configuration) stay in sync.

const views = [];
function refreshViews() {
  for (const f of views) f();
}
function changed() {
  refreshViews();
  scheduleRun();
}

const hex = (v, digits) => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(digits, '0');

// Bind an <input> to get/set. kind: 'num' | 'hex' | 'check'.
function bind(input, kind, get, set, hexDigits = 1) {
  const show = () => {
    if (kind === 'check') input.checked = !!get();
    else if (document.activeElement !== input) input.value = kind === 'hex' ? hex(get(), hexDigits) : String(get());
  };
  views.push(show);
  show();
  input.addEventListener(kind === 'check' ? 'change' : 'input', () => {
    let v;
    if (kind === 'check') v = input.checked;
    else if (kind === 'hex') v = parseInt(input.value.trim().replace(/^0x/i, ''), 16);
    else v = parseFloat(input.value);
    const bad = kind !== 'check' && Number.isNaN(v);
    input.classList.toggle('input-error', bad);
    if (bad) return;
    set(v);
    changed();
  });
  input.addEventListener('blur', show);
  return input;
}

const numInput = (get, set, attrs = {}) => bind(el('input', { type: 'number', class: 'input-field', ...attrs }), 'num', get, set);
const hexInput = (get, set, digits, width) => bind(el('input', { type: 'text', class: 'input-field', style: `width:${width}ch` }), 'hex', get, set, digits);
const checkInput = (get, set) => bind(el('input', { type: 'checkbox', class: 'input-field' }), 'check', get, set);

function resultField(get) {
  const f = el('input', { type: 'text', class: 'result-field', readonly: '' });
  views.push(() => { f.value = get(); });
  return f;
}

// Slider row (label | range | number) for SLIDER_RANGES[key] of getObj().
function sliderRow(label, getObj, key) {
  const [min, max] = SLIDER_RANGES[key];
  const range = el('input', { type: 'range', min, max, step: 1, class: 'sim-slider' });
  views.push(() => { range.value = String(getObj()[key]); });
  range.addEventListener('input', () => { getObj()[key] = parseFloat(range.value); changed(); });
  const num = numInput(() => getObj()[key], (v) => { getObj()[key] = v; }, { min, max, step: 1 });
  return el('tr', {}, [el('td', { text: label }), el('td', {}, [range]), el('td', {}, [num])]);
}

// Parse a comma/space separated hex byte list into an array.
function parseBytes(str) {
  return str.split(/[,\s]+/).filter(Boolean).map((s) => parseInt(s.replace(/^0x/i, ''), 16) & 0xFF);
}

const fix = (v, n) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(n) : String(v));
const round = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v)) : String(v));

// Derived bit timing values of a node (same formulas as xl_bt/script_main.js).
function nodeResults(node) {
  const { arb, data } = node.bt;
  const clkP = 1000 / node.clkMHz;
  const tqA = tqPerBit(arb);
  const tqD = tqPerBit(data);
  const r = {
    clkP,
    tqA, tqD,
    rateA: node.clkMHz / (arb.brp * tqA),
    rateD: node.clkMHz / (data.brp * tqD),
    spA: (1 - arb.ps2 / tqA) * 100,
    spD: (1 - data.ps2 / tqD) * 100,
    tqLen: clkP * arb.brp,
  };
  r.bitLenA = 1000 / r.rateA;
  r.bitLenD = 1000 / r.rateD;
  if (!node.tdc) r.sspOffset = 'TDC off';
  else if (node.tms) r.sspOffset = 'TMS on';
  else r.sspOffset = (data.prop + data.ps1 + 1) * data.brp - 1;
  r.ssp = typeof r.sspOffset === 'number' ? r.sspOffset / (tqD * data.brp) * 100 : r.sspOffset;
  r.pwm = derivePwm(node);
  return r;
}

// Number shown with at most `n` decimals (trailing zeros dropped).
const short = (v, n) => String(Number(v.toFixed(n)));

// ---- Part 1: setup (node / transceiver / bus overview) -----------------------

// Geometry of the node schematic [px]. The side columns (style_sim.css, .sim-setup-side)
// use the rows: rates, df | TXD/RXD | transceiver.
const SCH = {
  W: 250, H: 232,
  mcu: { x: 40, y: 10, w: 170, h: 120 },   // MCU package
  cc:  { x: 60, y: 30, w: 130, h: 54 },    // CAN controller inside the MCU
  sync: { w: 49, h: 16 },                  // sync flip-flop on RXD, same size as a probe grip
  trx: { x: 91, y: 172, w: 68, h: 51 },    // transceiver (SO8 picture, pins on top / bottom)
  xTxd: 107.3, xRxd: 142.7,                // TXD / RXD lines (end at the outer transceiver pins)
  xArrowTx: 12, xArrowRx: 238,             // grey arrows next to the delay fields
};

// Oscilloscope probe marking a measurement point of the waveforms: tip at (x, y), body to the
// right (dir = 1) or left (dir = -1), signal name on the grip, cable running outwards, up or down.
// key = probe key (PROBE_KEYS); probes not selected are hidden (showSelectedProbes); tooltip: view.probeTooltips[key].
// The grip gets longer for long names (default length for names up to 6 characters).
function probeSvg(key, x, y, dir, name, color, { cableUp = false } = {}) {
  const tooltip = cfg.view.probeTooltips[key];
  const dark = '#444';
  const edge = 'stroke="#fff" stroke-width="1.2"'; // white outline: visible on the black MCU
  const d = Math.max(0, Math.ceil(String(name).length * 7.2 + 6 - 44)); // extra grip length
  const cable = cableUp ? `M${76 + d} 0 C ${86 + d} 0 ${93 + d} -8 ${101 + d} -19` : `M${76 + d} 0 C ${85 + d} 0 ${88 + d} 3 ${94 + d} 7`;
  return `<g class="sim-probe" data-probe="${key}">${tooltip ? `<title>${tooltip}</title>` : ''}`
    + `<g transform="translate(${x} ${y}) scale(${dir} 1)">`
    + `<path d="${cable}" fill="none" stroke="#fff" stroke-width="5.5"/>`
    + `<path d="${cable}" fill="none" stroke="${dark}" stroke-width="3"/>`
    + `<path d="M0 0 L11 -1.6 V1.6 Z" fill="#aaa" stroke="#fff" stroke-width="2.5" paint-order="stroke"/>` // needle
    + `<path d="M10 -2.5 L20 -6.5 V6.5 L10 2.5 Z" fill="${dark}" ${edge}/>`                               // nose
    + `<path d="M${69 + d} -5.5 L${78 + d} -3 V3 L${69 + d} 5.5 Z" fill="${dark}" ${edge}/>`              // strain relief
    + `<path d="M22 -8 H${66 + d} Q${71 + d} -8 ${71 + d} -4 V4 Q${71 + d} 8 ${66 + d} 8 H22 Z" fill="${color}" ${edge}/>` // grip
    + `<path d="M23 -6 H${66 + d}" stroke="#fff" stroke-opacity="0.35" stroke-width="2"/>`
    + `<rect x="19" y="-11" width="5" height="22" rx="2" fill="${dark}" ${edge}/></g>`                    // finger guard
    + `<text x="${x + dir * (47.5 + d / 2)}" y="${y + 4}" text-anchor="middle" font-size="11.5" font-weight="bold" fill="#fff">${name}</text></g>`;
}

// MCU with CAN controller, TXD/RXD (CAN controller <=> transceiver), grey delay arrows.
function nodeSchematicSvg() {
  const { W, H, mcu, cc, trx, xTxd, xRxd, xArrowTx, xArrowRx } = SCH;
  const c = cfg.view.colors;
  const grey = '#c8c8c8';
  const ccBottom = cc.y + cc.h;
  // vertical arrow from y0 to y1 (head at y1)
  const arrow = (x, y0, y1, color, width, head) => {
    const yh = y1 - Math.sign(y1 - y0) * head;
    const hw = head * 0.65;
    return `<line x1="${x}" y1="${y0}" x2="${x}" y2="${yh}" stroke="${color}" stroke-width="${width}"/>`
      + `<polygon points="${x - hw},${yh} ${x + hw},${yh} ${x},${y1}" fill="${color}"/>`;
  };
  let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
  // MCU package
  const mcuPins = [];
  for (let k = 0; k < 14; k++) for (const side of 'tb') mcuPins.push({ side, pos: mcu.x + 10 + k * (mcu.w - 20) / 13 });
  for (let k = 0; k < 9; k++) for (const side of 'lr') mcuPins.push({ side, pos: mcu.y + 10 + k * (mcu.h - 20) / 8 });
  s += chipSvg({ ...mcu, pins: mcuPins, pinW: 3.4, pinL: 8.5, bevel: 3, dot: { dx: 11, dy: 11, r: 3 } })
    + `<text x="${mcu.x + 8}" y="${mcu.y + 15}" font-size="12" font-weight="bold" fill="#ddd">MCU</text>`;
  // CAN controller
  s += `<rect x="${cc.x}" y="${cc.y}" width="${cc.w}" height="${cc.h}" fill="#ccc" stroke="#888"/>`;
  ['CAN Controller', '(CC)'].forEach((t, i) => {
    s += `<text x="${cc.x + cc.w / 2}" y="${cc.y + cc.h / 2 + (i - 0.5) * 17 + 5}" text-anchor="middle" font-size="14" fill="#222">${t}</text>`;
  });
  // TXD: CAN controller => transceiver, RXD: transceiver => CAN controller (waveform colors);
  // white outline inside the black MCU package
  const yTrx = trx.y + 1; // top of the transceiver pins
  const yMcu = mcu.y + mcu.h;
  const yLabel = yMcu + 21; // directly below the MCU pins; TXD_TC / RXD_TC probes below
  s += `<line x1="${xTxd}" y1="${ccBottom}" x2="${xTxd}" y2="${yMcu}" stroke="#fff" stroke-width="5.5"/>`
    + `<line x1="${xRxd}" y1="${ccBottom + 5}" x2="${xRxd}" y2="${yMcu}" stroke="#fff" stroke-width="5.5"/>`
    + `<polygon points="${xRxd - 9},${ccBottom + 11} ${xRxd + 9},${ccBottom + 11} ${xRxd},${ccBottom - 2}" fill="#fff"/>`;
  s += arrow(xTxd, ccBottom, yTrx, c.tx_cc, 2.5, 9) + arrow(xRxd, yTrx, ccBottom, c.rx_cc, 2.5, 9)
    + `<text x="${xTxd - 8}" y="${yLabel}" text-anchor="end" font-size="13" font-weight="bold" fill="${c.tx_cc}">TXD</text>`
    + `<text x="${xRxd + 8}" y="${yLabel}" font-size="13" font-weight="bold" fill="${c.rx_cc}">RXD</text>`;
  // synchronization flip-flop on RXD, centered between CAN controller and MCU edge; clock input (triangle) on the right
  const { w: wSync, h: hSync } = SCH.sync;
  const ySync = (ccBottom + yMcu) / 2;
  const xClk = xRxd + wSync / 2;
  s += `<g><title>${cfg.view.syncTooltip}</title>`
    + `<rect x="${xRxd - wSync / 2}" y="${ySync - hSync / 2}" width="${wSync}" height="${hSync}" fill="#ccc" stroke="#888"/>`
    + `<text x="${xRxd}" y="${ySync + 3.5}" text-anchor="middle" font-size="14" fill="#222">sync</text>`
    + `<polyline points="${xClk},${ySync - 4.5} ${xClk - 7},${ySync} ${xClk},${ySync + 4.5}" fill="none" stroke="#222" stroke-width="1.2"/></g>`;
  // transceiver; TXD / RXD end at the outer pins
  s += `<g class="sim-setup-trx">${so8Svg('SIC XL', trx)}</g>`;
  // name of the transceiver, right of the picture (left aligned)
  ['Transceiver', '(TC)'].forEach((t, i) => {
    s += `<text x="${trx.x + trx.w}" y="${trx.y + trx.h / 2 + (i - 0.5) * 16 + 4.5}" font-size="12.5" fill="#222">${t}</text>`;
  });
  // grey arrows: t_cc_tc_tx as long as TXD, t_cc_tc_rx up to the sync flip-flop, t_sync_rx from there to the CAN controller, t_tc_* along the transceiver
  s += arrow(xArrowTx, ccBottom, yTrx, grey, 4, 10) + arrow(xArrowTx, yTrx + 4, trx.y + trx.h - 1, grey, 4, 10)
    + arrow(xArrowRx, yTrx, ySync + hSync / 2 + 4, grey, 4, 10)
    + arrow(xArrowRx, ySync + hSync / 2, ccBottom, grey, 4, 10) + arrow(xArrowRx, trx.y + trx.h - 1, yTrx + 4, grey, 4, 10);
  // measurement points: TX_CC / RX_CC at the CAN controller, RX_syn at the input of the sync flip-flop,
  // TXD_TC / RXD_TC at the transceiver pins (tip of the TXD arrow / start of the RXD arrow) (TX_bus / Vdiff: see drawBus())
  const names = cfg.view.rowNames;
  s += probeSvg('txCc', xTxd, ccBottom, -1, names.txCc, c.tx_cc, { cableUp: true })
    + probeSvg('rxCc', xRxd, ccBottom, 1, names.rxCc, c.rx_cc, { cableUp: true })
    + probeSvg('rxdSyncIn', xRxd, ySync + hSync / 2 + 7, 1, names.rxdSyncIn, c.rx_cc)
    + probeSvg('txdTc', xTxd, yTrx, -1, names.txdTc, c.tx_cc)    // at the tip of the TXD arrow
    + probeSvg('rxdTc', xRxd, yTrx, 1, names.rxdTc, c.rx_cc);    // at the start of the RXD arrow, same height
  return s + '</svg>';
}

function htmlBox(cls, html) {
  const d = el('div', { class: cls });
  d.innerHTML = html;
  return d;
}

// All texts in the setup (labels, units) share one style.
const lbl = (t) => el('span', { class: 'sim-setup-label', text: t });

// Label above the field, both left aligned; optional unit after the field.
const setupParam = (label, input, unit = '') => el('label', { class: 'sim-setup-param' }, [
  lbl(label), el('span', {}, [input, unit && lbl(unit)]),
]);

function buildSetupNode(node) {
  const res = () => nodeResults(node);
  const ch = () => node.channel;
  const tc = () => node.transceiver;
  const head = el('div', { class: 'sim-setup-head' }, [el('span', { class: 'sim-setup-title', text: node.label })]);
  head.append(el('label', { class: 'sim-setup-delay' }, [
    lbl('delay TX start by '),
    numInput(() => node.txStartDelay, (v) => { node.txStartDelay = v; }, { min: 0, step: 1 }),
    lbl(' ns'),
  ]));
  // one child per row of the schematic (see SCH)
  const left = el('div', { class: 'sim-setup-side' }, [
    el('div', { class: 'sim-setup-rates' }, [
      setupParam('Arb. [kbit/s]', resultField(() => short(res().rateA * 1000, 1))),
      setupParam('Data [kbit/s]', resultField(() => short(res().rateD * 1000, 1))),
    ]),
    setupParam('t_cc_tc_tx', numInput(() => ch().t_cc_tc_tx, (v) => { ch().t_cc_tc_tx = v; }), ' ns'),
    setupParam('t_tc_tx', numInput(() => tc().t_tc_tx, (v) => { tc().t_tc_tx = v; }), ' ns'),
  ]);
  const df = setupParam('df [%]', numInput(() => node.df, (v) => { node.df = v; }, { step: 0.1 }));
  const right = el('div', { class: 'sim-setup-side' }, [
    el('div', { class: 'sim-setup-df' }, [
      df,
      setupParam('t_sync_rx', resultField(() => short(rxdSyncDelayNs(node), 2)), ' ns'),
    ]),
    setupParam('t_cc_tc_rx', numInput(() => ch().t_cc_tc_rx, (v) => { ch().t_cc_tc_rx = v; }), ' ns'),
    setupParam('t_tc_rx', numInput(() => tc().t_tc_rx, (v) => { tc().t_tc_rx = v; }), ' ns'),
  ]);
  const schematic = htmlBox('sim-setup-schematic', nodeSchematicSvg());
  const body = el('div', { class: 'sim-setup-body' }, [left, schematic, right]);
  return el('div', { class: 'sim-setup-node', style: `background:${cfg.view.colors.nodeBackgroundColor}` }, [head, body]);
}

// Twisted pair (two phase-shifted sine wires) along a straight line:
// wire colors: canBusColorWire1 / canBusColorWire2 (sim_config.js).
function twisted(x0, y0, x1, y1) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  const wire = (ph, color, width) => {
    const pts = [];
    for (let s = 0; s <= len; s += 2) {
      const o = 4 * Math.sin(2 * Math.PI * s / 22 + ph);
      pts.push(`${(x0 + ux * s - uy * o).toFixed(1)},${(y0 + uy * s + ux * o).toFixed(1)}`);
    }
    return `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="${width}"/>`;
  };
  return wire(Math.PI, cfg.view.colors.canBusColorWire2, 2) + wire(0, cfg.view.colors.canBusColorWire1, 2);
}

// Only the probes selected in the "Probes" menu are drawn in the Setup.
function showSelectedProbes() {
  for (const g of document.querySelectorAll('#sim-setup [data-probe]')) {
    g.style.display = cfg.probes[g.dataset.probe] ? '' : 'none';
  }
}

// "Probes" menu (gear right of the Setup title): one check box per probe, in signal order.
function buildProbeMenu() {
  const menu = document.getElementById('sim-probe-menu');
  const list = menu.querySelector('.sim-probe-list');
  for (const k of PROBE_KEYS) {
    const cb = bind(el('input', { type: 'checkbox' }), 'check', () => cfg.probes[k], (v) => { cfg.probes[k] = v; });
    list.append(el('label', { title: cfg.view.probeTooltips[k] }, [cb, ` ${cfg.view.rowNames[k]}`]));
  }
  views.push(showSelectedProbes);
  // close when clicking outside of the menu
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });
}

// Bus, stubs and terminations are drawn on an overlay measured from the layout.
function drawBus(host, overlay) {
  const box = host.getBoundingClientRect();
  const trx = [...host.querySelectorAll('.sim-setup-trx')].map((e) => e.getBoundingClientRect());
  if (trx.length < 2 || !box.width) return;
  const yBus = host.querySelector('.sim-setup-bus').getBoundingClientRect().top - box.top + 28; // node box border => bus wire
  const xs = trx.map((r) => r.left + r.width / 2 - box.left);
  const xL = xs[0] - 40;
  const xR = xs[1] + 40;
  const xMid = (xs[0] + xs[1]) / 2;
  const termW = 58;
  let s = twisted(xL, yBus, xR, yBus);
  trx.forEach((r, i) => { s += twisted(xs[i], r.bottom - box.top - 2, xs[i], yBus); });
  for (const x of [xL - termW, xR]) {
    s += `<rect x="${x}" y="${yBus - 11}" width="${termW}" height="22" rx="3" fill="#eceff1" stroke="#90a4ae"/>`
       + `<text x="${x + termW / 2}" y="${yBus + 5}" text-anchor="middle" font-size="13" font-weight="bold" fill="#37474f">Term Ω</text>`;
  }
  s += `<text x="${xMid}" y="${yBus - 10}" text-anchor="middle" font-size="15">CAN bus</text>`;
  // measurement point of TX_bus: on the stub, below the transceiver pins
  trx.forEach((r, i) => {
    s += probeSvg('txBus', xs[i], r.bottom - box.top + 13, 1, cfg.view.rowNames.txBus, cfg.view.colors.tx_bus)
      + probeSvg('busVdiff', xs[i], r.bottom - box.top + 13, -1, cfg.view.rowNames.busVdiff, cfg.view.colors.tx_bus);
  });
  overlay.setAttribute('width', box.width);
  overlay.setAttribute('height', box.height);
  overlay.innerHTML = s;
  showSelectedProbes();
  host.querySelector('.sim-setup-cable').style.left = `${xMid}px`; // centered below the bus
}

function buildSetup() {
  const host = document.getElementById('sim-setup');
  const overlay = document.createElementNS(SVG_NS, 'svg');
  overlay.setAttribute('class', 'sim-setup-overlay');
  const bus = el('div', { class: 'sim-setup-bus' }, [
    el('label', { class: 'sim-setup-cable' }, [lbl('t_cable: '), numInput(() => cfg.bus.t_cable, (v) => { cfg.bus.t_cable = v; }), lbl(' ns')]),
  ]);
  const [n1, n2] = cfg.nodes.map(buildSetupNode);
  host.append(el('div', { class: 'sim-setup-nodes' }, [n1, el('div', { class: 'sim-setup-gap' }), n2]), bus, overlay);
  new ResizeObserver(() => drawBus(host, overlay)).observe(host);
  // check box "show probes"
  const probes = document.getElementById('sim-show-probes');
  const showProbes = () => host.classList.toggle('sim-hide-probes', !probes.checked);
  probes.addEventListener('change', showProbes);
  showProbes();
  buildProbeMenu();
}

// ---- Part 2: configuration view ---------------------------------------------

let configVisible = false;

const td = (c, attrs = {}) => el('td', attrs, c === undefined ? [] : [c]);
const tr = (...cells) => el('tr', {}, cells);
const dash = () => td('---');
const thead = (title) => el('thead', {}, [
  el('tr', {}, [el('th', { colspan: 3, class: 'headline_in_table', text: title })]),
  el('tr', {}, [el('th'), el('th', { text: 'Arb.' }), el('th', { text: 'Data' })]),
]);
const column = (cls, title, children) => el('div', { class: `column ${cls}` }, [el('h3', { text: title }), ...children]);

// Input 1: transceiver type, examples, clock.
function buildInput1(node) {
  const group = el('div', { class: 'transceiver-group' });
  for (const [label, val] of [['FD', 'TFD'], ['SIC', 'TSIC'], ['SIC XL', 'TSICXL']]) {
    const b = el('button', { type: 'button', class: 'transceiver-btn', title: label });
    const active = val === node.transceiverType;
    b.innerHTML = `<svg width="60" height="45" viewBox="0 0 60 45">${so8Svg(label, { blue: active })}</svg>`;
    if (active) b.classList.add('active');
    else { b.disabled = true; b.title = `${label}: not supported by the simulation yet`; }
    group.append(b);
  }
  const select = el('select', { class: 'styled-select' });
  for (const [key, [label]] of Object.entries(BT_PRESETS)) select.append(el('option', { value: key, text: label }));
  const load = el('button', { type: 'button', class: 'styled-button', text: 'Load Example' });
  load.addEventListener('click', () => { applyPreset(node, select.value); changed(); });
  const clk = el('table', {}, [
    el('thead', {}, [tr(el('th'), el('th', { text: 'Value' }), el('th', { text: 'Unit' }))]),
    el('tbody', {}, [
      tr(td('Frequency'), td(numInput(() => node.clkMHz, (v) => { node.clkMHz = v; })), td('MHz')),
      tr(td('df_used'), td(numInput(() => node.df, (v) => { node.df = v; }, { step: 0.1 })), td('%')),
      tr(td('Clock period'), td(resultField(() => fix(1000 / node.clkMHz, 2))), td('ns')),
    ]),
  ]);
  return column('settings-column', 'Input 1', [
    el('h3', { text: 'Transceiver Type' }), group,
    el('h3', { text: 'Example Configurations' }), select, load,
    el('h3', { text: 'CAN Clock settings' }), clk,
  ]);
}

// Input 2: bit timing parameters (BRP shared by both phases).
function buildInput2(node) {
  const bt = (ph, key) => numInput(() => node.bt[ph][key], (v) => { node.bt[ph][key] = v; });
  const brp = numInput(() => node.bt.arb.brp, (v) => { node.bt.arb.brp = v; node.bt.data.brp = v; });
  const pwm = (k) => resultField(() => {
    const p = nodeResults(node).pwm;
    if (!node.tms) return 'TMS off';
    return p ? String(p[k]) : 'no PWM';
  });
  const segs = [['PropSeg', 'prop'], ['PhaseSeg1', 'ps1'], ['PhaseSeg2', 'ps2'], ['SJW', 'sjw']];
  const table = el('table', {}, [
    thead('Bit Timing Settings'),
    el('tbody', {}, [
      tr(td('BRP'), td(brp, { colspan: 2, class: 'table_colspan_center' })),
      ...segs.map(([label, key]) => tr(td(label), td(bt('arb', key)), td(bt('data', key)))),
      tr(td('TDC'), dash(), td(checkInput(() => node.tdc, (v) => { node.tdc = v; }))),
      tr(td('SSP Offset'), dash(), td(resultField(() => round(nodeResults(node).sspOffset)))),
      tr(td('TMS'), dash(), td(checkInput(() => node.tms, (v) => { node.tms = v; }))),
    ]),
    thead('PWM Settings (calculated)'),
    el('tbody', {}, [
      tr(td('PWMO'), dash(), td(pwm('pwmo'))),
      tr(td('PWMS'), dash(), td(pwm('pwms'))),
      tr(td('PWML'), dash(), td(pwm('pwml'))),
    ]),
  ]);
  return column('settings-column', 'Input 2: Bit Timing Parameters', [table]);
}

// Output 1: derived bit timing / PWM properties.
function buildOutput1(node) {
  const R = (f) => resultField(() => f(nodeResults(node)));
  const P = (f) => R((r) => {
    if (!node.tms) return 'TMS off';
    return r.pwm ? f(r.pwm) : 'no PWM';
  });
  const table = el('table', {}, [
    thead('Bit Timing Properties'),
    el('tbody', {}, [
      tr(td('Bit-rate [Mbit/s]'), td(R((r) => fix(r.rateA, 2))), td(R((r) => fix(r.rateD, 2)))),
      tr(td('SP [%]'), td(R((r) => fix(r.spA, 2))), td(R((r) => fix(r.spD, 2)))),
      tr(td('SSP [%]'), dash(), td(R((r) => fix(r.ssp, 2)))),
      tr(td('tq per bit time'), td(R((r) => round(r.tqA))), td(R((r) => round(r.tqD)))),
      tr(td('tq length [ns]'), td(R((r) => fix(r.tqLen, 2)), { colspan: 2, class: 'table_colspan_center' })),
      tr(td('Bit length [ns]'), td(R((r) => round(r.bitLenA))), td(R((r) => round(r.bitLenD)))),
    ]),
    thead('PWM Properties'),
    el('tbody', {}, [
      tr(td('PWM length [ns]'), dash(), td(P((p) => fix(p.symLenNs, 2)))),
      tr(td('PWM length [cycle]'), dash(), td(P((p) => String(p.symLenClk)))),
      tr(td('PWMs per bit time'), dash(), td(P((p) => String(p.symbols)))),
    ]),
  ]);
  return column('output-column', 'Output 1: Bit Timing Properties', [table]);
}

const BT_SVG_W = 330;
const BT_SVG_H = 60;

// Output 2: bit timing drawings (draw_bits_svg.js needs visible SVGs).
function drawBtViews(node, [idA, idD, idP, idL]) {
  if (!configVisible) return;
  const r = nodeResults(node);
  const { arb, data } = node.bt;
  const w = BT_SVG_W;
  const h = BT_SVG_H;
  drawBt.drawBitTiming(arb.prop, arb.ps1, arb.ps2, r.spA, arb.sjw, 10, false, idA, 'Arbitration Phase', w, h);
  drawBt.drawBitTiming(data.prop, data.ps1, data.ps2, r.spD, data.sjw, r.ssp, node.tdc && typeof r.ssp === 'number', idD, 'XL Data Phase', w, h);
  const pwmName = 'XL Data Phase PWM symbols';
  if (!node.tms) drawBt.drawErrorMessage(idP, pwmName, 'TMS = off, means no PWM used', w, h);
  else if (!r.pwm) drawBt.drawErrorMessage(idP, pwmName, 'no PWM config exists for this bit rate', w, h);
  else drawBt.drawPWMsymbols(r.pwm.pwms, r.pwm.pwml, r.pwm.symbols, idP, pwmName, w, h);
  drawBt.drawBTLegend(idL, w);
}

function buildOutput2(node) {
  const ids = ['arb', 'data', 'pwm', 'legend'].map((k) => `sim-n${node.index + 1}-bt-${k}`);
  const children = [];
  ids.forEach((id, k) => {
    children.push(svgEl(id, BT_SVG_W, k === 3 ? 20 : BT_SVG_H), el('div', { class: 'inter-svg-spacing' }));
  });
  const dl = (fmt) => {
    const a = el('a', { href: '#', text: `\u21E9 ${fmt.toUpperCase()}` });
    a.addEventListener('click', (e) => {
      e.preventDefault();
      drawBt.downloadCombinedSVGs(ids, `bt_node${node.index + 1}`, fmt, 16, 5);
    });
    return a;
  };
  children.push(el('div', { class: 'download-links' }, [dl('svg'), dl('png')]));
  views.push(() => drawBtViews(node, ids));
  return column('output-column', 'Output 2: Bit Timing Visualization', children);
}

// Input 3: transceiver parameters.
function buildInput3(node) {
  const t = () => node.transceiver;
  const rows = [
    ['t_tc_tx [ns]', 't_tc_tx'], ['t_tc_rx [ns]', 't_tc_rx'],
    ['a_sic_tx [ns]', 'a_sic_tx'], ['a_sic_rx [ns]', 'a_sic_rx'],
    ['a_fast_tx [ns]', 'a_fast_tx'], ['a_fast_rx [ns]', 'a_fast_rx'],
    ['t_select [ns]', 'tselect_threshold'],
    ['t_pas_rec_start [ns]', 't_pas_rec_start'],
    ['t_wake [µs]', 't_wake'],
    ['t_filter [ns]', 't_filter'],
    ['t_flag [ns]', 't_flag'],
  ].map(([label, key]) => sliderRow(label, t, key));
  rows.push(
    tr(td('SIC→FAST [ns]'), td(), td(numInput(() => t().sic2fast, (v) => { t().sic2fast = v; }))),
    tr(td('FAST→SIC [ns]'), td(), td(numInput(() => t().fast2sic, (v) => { t().fast2sic = v; }))),
  );
  return column('settings-column', 'Input 3: Transceiver Parameters', [el('table', { class: 'sim-slider-table' }, rows)]);
}

// Input 4: channel (CC <-> transceiver) parameters.
function buildInput4(node) {
  const c = () => node.channel;
  const rows = [['t_cc_tc_tx [ns]', 't_cc_tc_tx'], ['t_cc_tc_rx [ns]', 't_cc_tc_rx']]
    .map(([label, key]) => sliderRow(label, c, key));
  return column('settings-column', 'Input 4: MCU Delays', [el('table', { class: 'sim-slider-table' }, rows)]);
}

// Input 5: frame content (layout as in the Frame Generator).
function buildInput5(node) {
  const f = () => node.frame;
  const data = el('textarea', {
    class: 'input-field', rows: 4, style: 'width:34ch; resize:vertical;', placeholder: 'DE AD BE EF ...',
  });
  const showData = () => {
    if (document.activeElement !== data) data.value = f().data.map((b) => hex(b, 2).slice(2)).join(' ');
  };
  views.push(showData);
  data.addEventListener('input', () => {
    const bytes = parseBytes(data.value);
    data.classList.toggle('input-error', !bytes.length);
    if (bytes.length) { f().data = bytes; changed(); }
  });
  data.addEventListener('blur', showData);
  const hint = (t) => el('span', { class: 'range-hint', text: t });
  const row = (label, ...c) => tr(td(label), el('td', {}, c));
  const flag = (key) => checkInput(() => f()[key], (v) => { f()[key] = v ? 1 : 0; });
  const table = el('table', { class: 'input-table' }, [
    row('Frame Type', 'CAN XL: XBFF (ID11)'),
    row('ID (hex)', hexInput(() => f().id, (v) => { f().id = v; }, 3, 12)),
    row('DLC', numInput(() => f().dlc, (v) => { f().dlc = v; }, { min: 0, max: 2047, style: 'width:8ch' }), hint('(0–2047)')),
    row('RRS', flag('rrs')),
    row('SEC', flag('sec')),
    row('SDT (hex)', hexInput(() => f().sdt, (v) => { f().sdt = v; }, 2, 8)),
    row('VCID (hex)', hexInput(() => f().vcid, (v) => { f().vcid = v; }, 2, 8)),
    row('AF (hex)', hexInput(() => f().af, (v) => { f().af = v; }, 8, 12), hint(' [31:0]')),
    row('PCRC (hex)', hexInput(() => f().pcrc, (v) => { f().pcrc = v & 0x1FFF; }, 4, 8), hint(' [12:0]')),
    row('Data (hex)', data),
    row('FCRC (hex)', hexInput(() => f().fcrc, (v) => { f().fcrc = v >>> 0; }, 8, 12), hint(' [31:0]')),
  ]);
  return column('settings-column', 'Input 5: Frame', [table]);
}

// Chunks of the Node 1 configuration that can be copied to Node 2: [button label, node keys].
// Node 2's own start delay is never copied.
const COPY_CHUNKS = [
  ['clk', ['clkMHz', 'df']],
  ['bit timing', ['bt', 'tms', 'tdc']],
  ['transceiver', ['transceiverType', 'transceiver']],
  ['MCU', ['channel']],
  ['frame', ['frame']],
];
COPY_CHUNKS.unshift(['all', COPY_CHUNKS.flatMap(([, keys]) => keys)]);

function copyNode1(keys) {
  const [n1, n2] = cfg.nodes;
  for (const k of keys) n2[k] = structuredClone(n1[k]);
  changed();
}

function buildNodeConfig(node) {
  const head = el('div', { class: 'sim-part-head' }, [
    el('h3', { class: 'sim-part-title', text: `${node.label} Configuration` }),
  ]);
  if (node.index === 1) {
    const copy = el('span', { class: 'sim-copy-bar' }, ['Copy from Node 1']);
    for (const [label, keys] of COPY_CHUNKS) {
      const b = el('button', { type: 'button', class: 'styled-button', text: label });
      b.addEventListener('click', () => copyNode1(keys));
      copy.append(b);
    }
    head.append(copy);
  }
  return el('section', { class: 'sim-part sim-part-dark' }, [head, el('div', { class: 'responsive-container' }, [
    buildInput1(node), buildInput2(node), buildOutput1(node), buildOutput2(node),
    buildInput3(node), buildInput4(node), buildInput5(node),
  ])]);
}

function buildConfig() {
  const host = document.getElementById('sim-config');
  host.append(...cfg.nodes.map(buildNodeConfig));
  setupToggle(host, 'sim-config-toggle', (v) => { configVisible = v; });
}

// Hidden by default; onChange(visible) runs before the views are refreshed.
function setupToggle(host, btnId, onChange = () => {}) {
  const btn = document.getElementById(btnId);
  let visible = false;
  const show = () => {
    host.style.display = visible ? '' : 'none';
    btn.textContent = visible ? 'Hide' : 'Show';
  };
  show();
  btn.addEventListener('click', () => {
    visible = !visible;
    onChange(visible);
    show();
    if (visible) refreshViews();
  });
}

// ---- evaluation view: propagation delays (df ignored, nominal clock) --------

function buildEvalNode(i) {
  const a = i + 1;
  const b = 2 - i;
  const me = () => cfg.nodes[i];
  const far = () => cfg.nodes[1 - i];
  const oneWay = (from, to) => from.channel.t_cc_tc_tx + from.transceiver.t_tc_tx + cfg.bus.t_cable
    + to.transceiver.t_tc_rx + to.channel.t_cc_tc_rx + rxdSyncDelayNs(to);
  const propseg = () => me().bt.arb.prop * me().bt.arb.brp * 1000 / me().clkMHz;
  const rows = [
    [`t${a}_propseg`, propseg,
      `PropSeg_arb · BRP / f_clk${a}`, 'PropSeg duration (arbitration phase)'],
    [`t${a}_sync_rx`, () => rxdSyncDelayNs(me()),
      `${RXD_SYNC_STAGES} / (f_clk${a} · (1 + df${a}))`, 'RXD synchronization delay, worst case'],
    [`t${a}_cable_max`, () => propseg() / 2 - me().channel.t_cc_tc_tx - me().transceiver.t_tc_tx
      - far().transceiver.t_tc_rx - far().channel.t_cc_tc_rx - rxdSyncDelayNs(far()),
      `t${a}_propseg / 2 - t${a}_cc_tc_tx - t${a}_tc_tx - t${b}_tc_rx - t${b}_cc_tc_rx - t${b}_sync_rx`, 'maximum supported cable length'],
    [`t_n${a}_n${b}`, () => oneWay(me(), far()),
      `t${a}_cc_tc_tx + t${a}_tc_tx + t_cable + t${b}_tc_rx + t${b}_cc_tc_rx + t${b}_sync_rx`, `Node ${a} ⇒ Node ${b} one way propagation delay`],
    ['t_round_trip', () => oneWay(me(), far()) + oneWay(far(), me()),
      `t_n${a}_n${b} + t_n${b}_n${a}`, 'round trip delay, with same transceivers it is 2 · t_one_way'],
  ];
  const table = el('table', {}, [
    el('thead', {}, [tr(...['Parameter', 'Value', 'Formula', 'Description'].map((t) => el('th', { text: t })))]),
    el('tbody', {}, rows.map(([name, f, formula, desc]) => tr(
      td(name), el('td', { style: 'white-space:nowrap' }, [resultField(() => fix(f(), 1)), ' ns']), td(formula), td(desc),
    ))),
  ]);
  return column('settings-column', `Calculation for Node ${a}`, [table]);
}

function buildEval() {
  const host = document.getElementById('sim-eval');
  host.append(el('section', { class: 'sim-part sim-part-dark' }, [
    el('div', { class: 'responsive-container' }, cfg.nodes.map((_, i) => buildEvalNode(i))),
  ]));
  setupToggle(host, 'sim-eval-toggle');
}

// ---- markers: cursor line with time readout, pinned markers -----------------

// Pinned marker times (ns); kept across re-runs. The index is the letter of the marker (0 = A, 1 = B, ...),
// null = letter is free (marker was removed); a new marker gets the first free letter.
const pins = [];
const isPin = (t) => Number.isFinite(t);

function setPins(times) {
  pins.length = 0;
  if (Array.isArray(times)) pins.push(...times.map((t) => (isPin(t) ? t : null)));
}

function addPin(t) {
  const free = pins.findIndex((p) => !isPin(p));
  if (free >= 0) pins[free] = t;
  else pins.push(t);
}

function removePin(i) {
  pins[i] = null;
  while (pins.length && !isPin(pins[pins.length - 1])) pins.pop();
}

// Pinned markers in time order: [{ t, name }]
const sortedPins = () => pins.map((t, i) => ({ t, name: pinName(i) }))
  .filter((p) => isPin(p.t)).sort((a, b) => a.t - b.t);

// 0 = A ... 25 = Z, 26 = AA, ...
const pinName = (i) => (i >= 26 ? pinName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

const fmtNs = (t) => `${t.toFixed(1)} ns`;

function markerEl(m, color, width) {
  const line = el('div', { class: 'sim-marker' });
  line.style.borderLeft = `${width}px solid ${color}`;
  const label = el('div', { class: 'sim-marker-label' });
  label.style.color = color;
  label.style.background = m.labelBg;
  label.style.fontSize = `${m.labelFontSize}px`;
  return { line, label };
}

function placeMarker({ line, label }, x, text, delta = '') {
  line.style.left = `${x}px`;
  label.style.left = `${x + 4}px`;
  label.textContent = text;
  if (delta) label.append(el('br'), el('b', { text: delta }));
}

// Phase error readout of the mouse cursor (not of pinned markers): one label per node just below its PE band.
// The PE at time t is the PE of the node's next synchronizing edge.
function peLabels(m, color, count) {
  return Array.from({ length: count }, () => {
    const label = markerEl(m, color, 0).label;
    label.style.display = 'none';
    return label;
  });
}

function placePeLabels(labels, x, t, pe) {
  labels.forEach((label, i) => {
    const p = pe.nodes[i].pe.find((r) => t > r.from && t <= r.to);
    label.style.display = p ? 'block' : 'none';
    if (!p) return;
    label.style.left = `${x + 4}px`;
    label.style.top = `${pe.ys[i]}px`;
    label.textContent = `PE = ${fmtNs(p.pe)}`;
    if (p.hard) label.append(el('br'), 'hard sync');
    else label.append(el('br'), `SJW = ${fmtNs(p.sjw)}`, el('br'), `PE/SJW = ${(p.pe / p.sjw).toFixed(2)}`);
  });
}

// pe = { ys: bottom of each node's PE band (px), nodes: simulation result nodes }
function setupMarkers(scroller, axis, m, pe) {
  if (!scroller) return;
  const tToX = (t) => axis.left + t * axis.pxPerNs;
  const xToT = (x) => (x - axis.left) / axis.pxPerNs;
  const contentX = (e) => e.clientX - scroller.getBoundingClientRect().left + scroller.scrollLeft;

  const pinLayer = el('div');
  scroller.appendChild(pinLayer);
  const drawPins = () => {
    pinLayer.innerHTML = '';
    sortedPins().forEach(({ t, name }, i, all) => {
      const mk = markerEl(m, m.pinColor, m.pinWidth);
      const delta = i > 0 ? `Δ ${fmtNs(t - all[i - 1].t)}` : '';
      placeMarker(mk, tToX(t), `${name}: ${fmtNs(t)}`, delta);
      mk.label.style.top = '2px';
      pinLayer.append(mk.line, mk.label);
    });
  };

  const cursor = markerEl(m, m.cursorColor, m.cursorWidth);
  cursor.label.style.bottom = '2px';
  cursor.line.style.display = cursor.label.style.display = 'none';
  const cursorPe = peLabels(m, m.cursorColor, pe.nodes.length);
  scroller.append(cursor.line, cursor.label, ...cursorPe);

  scroller.addEventListener('mousemove', (e) => {
    const x = contentX(e);
    const t = xToT(x);
    const last = sortedPins().pop();
    const delta = last ? `Δ ${fmtNs(t - last.t)}` : '';
    placeMarker(cursor, x, fmtNs(t), delta);
    cursor.line.style.display = cursor.label.style.display = 'block';
    placePeLabels(cursorPe, x, t, pe);
  });
  scroller.addEventListener('mouseleave', () => {
    cursor.line.style.display = cursor.label.style.display = 'none';
    cursorPe.forEach((l) => { l.style.display = 'none'; });
  });
  // Click pins a marker; clicking near an existing pin removes it.
  scroller.addEventListener('click', (e) => {
    const x = contentX(e);
    const hit = pins.findIndex((t) => isPin(t) && Math.abs(tToX(t) - x) <= m.snapPx);
    if (hit >= 0) removePin(hit);
    else addPin(xToT(x));
    drawPins();
  });
  drawPins();
}

// ---- zoom / wheel scrolling -------------------------------------------------

// Current zoom = pixel width of a data bit; kept across re-runs.
let zoomPx = null;
let lastResult = null;
let showSicTime = false;
let showPhaseError = false;
let showCanClock = false;
let showTransceiver = true;
let showTcWup = false;

const viewCfg = () => ({ ...cfg, view: { ...cfg.view, dataBitPx: zoomPx, showSicTime, showPhaseError, showCanClock, showTransceiver, showTcWup, probes: cfg.probes } });

// Zoom so that time t stays at offsetPx from the left edge of the visible area.
function zoomTo(px, t, offsetPx) {
  const z = cfg.view.zoom;
  zoomPx = Math.min(z.maxDataBitPx, Math.max(z.minDataBitPx, px));
  render({ t, offsetPx });
}

// Fill the zoom buttons into the result button row.
function buildZoomBar(bar, getScroller) {
  const z = cfg.view.zoom;
  bar.innerHTML = '';
  const centerZoom = (f) => {
    const sc = getScroller();
    const axis = timeAxis(lastResult, viewCfg());
    const offset = sc.clientWidth / 2;
    zoomTo(zoomPx * f, (sc.scrollLeft + offset - axis.left) / axis.pxPerNs, offset);
  };
  const btn = (text, title, fn) => {
    const b = el('button', { type: 'button', class: 'styled-button', title, text });
    b.addEventListener('click', fn);
    return b;
  };
  const sic = el('input', { type: 'checkbox' });
  sic.checked = showSicTime;
  sic.addEventListener('change', () => { showSicTime = sic.checked; render(); });
  const pe = el('input', { type: 'checkbox' });
  pe.checked = showPhaseError;
  pe.addEventListener('change', () => { showPhaseError = pe.checked; render(); });
  const clk = el('input', { type: 'checkbox' });
  clk.checked = showCanClock;
  clk.addEventListener('change', () => { showCanClock = clk.checked; render(); });
  const tc = el('input', { type: 'checkbox' });
  tc.checked = showTransceiver;
  tc.addEventListener('change', () => { showTransceiver = tc.checked; render(); });
  const wup = el('input', { type: 'checkbox' });
  wup.checked = showTcWup;
  wup.addEventListener('change', () => { showTcWup = wup.checked; render(); });
  bar.append(
    btn('−', 'Zoom out', () => centerZoom(1 / z.step)),
    btn('+', 'Zoom in', () => centerZoom(z.step)),
    btn('Fit', 'Show the whole frame', () => fitView(getScroller())),
    el('span', { class: 'sim-zoom-info', text: `Scroll (horizontal): wheel, Zoom: CTRL + wheel (data bit = ${zoomPx.toFixed(1)} px)` }),
    el('label', { class: 'sim-zoom-info' }, [sic, ' SIC active recessive']),
    el('label', { class: 'sim-zoom-info' }, [pe, ' Phase Error']),
    el('label', { class: 'sim-zoom-info' }, [clk, ' CAN clock']),
    el('label', { class: 'sim-zoom-info' }, [tc, ' Transceiver state']),
    el('label', { class: 'sim-zoom-info' }, [wup, ' Transceiver WUP detection']),
  );
}

// Zoom so that the whole frame fits into the visible width.
function fitView(scroller) {
  zoomTo((scroller.clientWidth - 30) / lastResult.busTotalT * lastResult.dataBitNs, 0, 0);
}

function setupWheel(scroller, axis) {
  const z = cfg.view.zoom;
  scroller.addEventListener('wheel', (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1; // line-based deltas (Firefox)
    if (e.ctrlKey) {
      const offset = e.clientX - scroller.getBoundingClientRect().left;
      const t = (scroller.scrollLeft + offset - axis.left) / axis.pxPerNs;
      zoomTo(zoomPx * (e.deltaY < 0 ? z.step : 1 / z.step), t, offset);
    } else {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      scroller.scrollLeft += d * unit * z.wheelScrollFactor;
    }
  }, { passive: false });
}

// Draw lastResult at the current zoom. anchor = { t, offsetPx } or keep scroll position.
function render(anchor) {
  const out = document.getElementById('sim-output');
  const prev = out.querySelector('.sim-node-scroller');
  const prevScroll = prev ? prev.scrollLeft : 0;
  const vc = viewCfg();
  out.innerHTML = '';
  buildZoomBar(document.getElementById('sim-zoom-host'), () => out.querySelector('.sim-node-scroller'));
  out.insertAdjacentHTML('beforeend', renderResult(lastResult, vc));
  const scroller = out.querySelector('.sim-node-scroller');
  const axis = timeAxis(lastResult, vc);
  scroller.scrollLeft = anchor ? axis.left + anchor.t * axis.pxPerNs - anchor.offsetPx : prevScroll;
  // No PE readout at the cursor while the Phase error band is hidden.
  const peYs = out.querySelector('.sim-figure').dataset.peY.split(',').filter(Boolean).map(Number);
  setupMarkers(scroller, axis, cfg.view.marker, { ys: peYs, nodes: lastResult.nodes.slice(0, peYs.length) });
  setupWheel(scroller, axis);
}

// ---- run / render ----------------------------------------------------------

let runTimer = null;
function scheduleRun() {
  clearTimeout(runTimer);
  runTimer = setTimeout(run, 200);
}

function run() {
  const errBox = document.getElementById('sim-errors');
  const out = document.getElementById('sim-output');
  const v = validateConfig(cfg);
  if (!v.valid) {
    errBox.style.display = 'block';
    errBox.innerHTML = '<strong>Configuration errors:</strong><ul>'
      + v.errors.map((e) => `<li>${e}</li>`).join('') + '</ul>';
    out.innerHTML = '';
    return;
  }
  errBox.style.display = 'none';
  try {
    lastResult = runSimulation(cfg);
    const first = zoomPx === null;
    if (first) zoomPx = cfg.view.dataBitPx;
    render();
    if (first) fitView(out.querySelector('.sim-node-scroller'));
  } catch (e) {
    errBox.style.display = 'block';
    errBox.textContent = 'Simulation error: ' + (e && e.message ? e.message : e);
    out.innerHTML = '';
    // eslint-disable-next-line no-console
    console.error(e);
  }
}

// ---- share link: all user parameters in the URL hash ------------------------

const NODE_KEYS = ['clkMHz', 'df', 'tms', 'tdc', 'transceiverType', 'txStartDelay', 'bt', 'channel', 'transceiver', 'frame'];

function userSettings() {
  return {
    nodes: cfg.nodes.map((n) => Object.fromEntries(NODE_KEYS.map((k) => [k, n[k]]))),
    bus: cfg.bus,
    probes: cfg.probes,
    pins,
  };
}

// Copy only keys known in target with a matching type (untrusted input from the URL).
function mergeKnown(target, src) {
  if (!src || typeof src !== 'object') return;
  for (const k of Object.keys(target)) {
    const t = target[k];
    const s = src[k];
    if (s === undefined) continue;
    if (Array.isArray(t)) {
      if (Array.isArray(s) && s.length && s.every((v) => Number.isFinite(v))) target[k] = s.slice();
    } else if (t && typeof t === 'object') {
      mergeKnown(t, s);
    } else if (typeof s === typeof t && (typeof s !== 'number' || Number.isFinite(s))) {
      target[k] = s;
    }
  }
}

function applySettingsFromHash() {
  const raw = new URLSearchParams(location.hash.slice(1)).get('cfg');
  if (!raw) return;
  try {
    const s = JSON.parse(raw);
    cfg.nodes.forEach((n, i) => mergeKnown(n, s.nodes?.[i]));
    mergeKnown(cfg.bus, s.bus);
    mergeKnown(cfg.probes, s.probes);
    setPins(s.pins);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn('[Warning] Invalid settings in link:', e);
  }
}

// ---- example configurations (EXAMPLE_CONFIGS in sim_config.js) ---------------

// Reset all user parameters to their defaults, then apply the values given in the example.
function loadExample(example) {
  const d = defaultConfig();
  cfg.nodes.forEach((n, i) => {
    for (const k of NODE_KEYS) n[k] = d.nodes[i][k];
    mergeKnown(n, example.nodes?.[i]);
    n.bt.data.brp = n.bt.arb.brp; // BRP is shared by both phases
  });
  Object.assign(cfg.bus, d.bus);
  mergeKnown(cfg.bus, example.bus);
  showSicTime = example.showSicTime === true;
  showPhaseError = example.showPhaseError === true;
  showTransceiver = example.showTransceiver !== false;
  showTcWup = example.showTcWup === true;
  Object.assign(cfg.probes, defaultProbes());
  mergeKnown(cfg.probes, example.probes);
  setPins(example.markers);
  changed();
}

// Render a description text (EXAMPLE_CONFIGS[].description) as DOM nodes.
// Line break = new line; empty line = new paragraph;
// lines starting with "- " / "* " = bullet list; lines starting with "1. " / "1) " = numbered list;
// **text** = bold.
function renderDescription(text) {
  // split at **...**: odd parts are bold
  const inline = (str) => str.split(/\*\*(.+?)\*\*/)
    .map((part, i) => (i % 2 ? el('strong', { text: part }) : part))
    .filter((part) => part !== '');
  const out = [];
  let block = null; // current <p>, <ul> or <ol>
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) { block = null; continue; }
    const m = /^([-*]|\d+[.)])\s+(.*)$/.exec(line);
    const tag = !m ? 'P' : /\d/.test(m[1]) ? 'OL' : 'UL';
    if (!block || block.tagName !== tag) {
      block = el(tag.toLowerCase());
      out.push(block);
    }
    if (m) block.append(el('li', {}, inline(m[2])));
    else {
      if (block.childNodes.length) block.append(el('br'));
      block.append(...inline(line));
    }
  }
  return out;
}

function buildExamples() {
  const host = document.getElementById('sim-example');
  const select = el('select', { id: 'sim-example-select', class: 'styled-select' });
  EXAMPLE_CONFIGS.forEach((ex, i) => select.append(el('option', { value: i, text: ex.label })));
  const load = el('button', { type: 'button', id: 'sim-example-load', class: 'styled-button', text: 'Load' });
  load.addEventListener('click', () => {
    const ex = EXAMPLE_CONFIGS[select.value];
    if (ex) loadExample(ex);
  });
  const desc = el('div', { class: 'sim-example-desc' });
  const showDesc = () => {
    const nodes = renderDescription(EXAMPLE_CONFIGS[select.value]?.description);
    desc.replaceChildren(...(nodes.length ? nodes : [el('p', { text: '(no description)' })]));
  };
  select.addEventListener('change', showDesc);
  showDesc();
  host.append(el('section', { class: 'sim-part sim-part-dark' }, [
    el('div', { class: 'responsive-container' }, [
      column('settings-column', 'Example', [select, load]),
      column('settings-column', 'Description', [desc]),
    ]),
  ]));
  setupToggle(host, 'sim-example-toggle');
}

async function copyShareLink(button) {
  const link = `${location.origin}${location.pathname}#cfg=${encodeURIComponent(JSON.stringify(userSettings()))}`;
  let ok = true;
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    // Fallback for contexts without clipboard permission.
    const tmp = el('textarea');
    tmp.value = link;
    document.body.append(tmp);
    tmp.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    tmp.remove();
  }
  const original = button.dataset.originalLabel || button.textContent;
  button.dataset.originalLabel = original;
  button.textContent = ok ? 'Link copied!' : 'Copy failed';
  setTimeout(() => { button.textContent = original; }, 1500);
}

const versionEl = document.getElementById('appVersion');
if (versionEl) versionEl.textContent = APP_VERSION;
const shareBtn = document.getElementById('copyShareLinkButton');
shareBtn.addEventListener('click', () => copyShareLink(shareBtn));
applySettingsFromHash();
buildSetup();
buildExamples();
buildEval();
buildConfig();
refreshViews();
run();
