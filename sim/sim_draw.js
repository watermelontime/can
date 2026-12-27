// All rights reserved. (c) 2026 //
// =============================================================================
// sim_draw.js — SVG rendering of a simulation result. Pure string generation;
// only sim_main.js injects the result into the DOM. Time is mapped linearly to
// pixels (data bit = view.dataBitPx), so arbitration bits appear proportionally
// wider by their bit-time ratio. Horizontal scrolling shows the full frame.
// =============================================================================

import { RECESSIVE } from './sim_bittiming.js';
import { STATE_FAST_TX, STATE_FAST_RX } from './sim_transceiver.js';
import { FIELD_NAMES } from './sim_bsp.js';
import { WUP_INI, WUP_A, WUP_B, WUP_C, WUP_D, TC_MODE_WUP_DETECTED, TC_MODE_WAKE_FLAGGED } from './sim_tc_wup.js';

const ML = 96;          // width of the fixed label column (px)
const CL = 4;           // left padding of the scrolling content (px)
const PAD = 20;         // right padding (px)
const WAVE_GAP = 8;     // gap between waveforms
const WAVE_PAD = 6;     // gap between a band and the adjacent waveform row (above and below the waveforms)

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Nominal data bit length sets the pixel scale.
function pxPerNs(result, view) {
  return view.dataBitPx / result.dataBitNs;
}

// Step waveform as an SVG polyline. v=RECESSIVE -> top, v=DOMINANT -> bottom.
function waveform(sig, t1, x, yTop, yBot, color, lineWidth) {
  const yFor = (v) => (v === RECESSIVE ? yTop : yBot);
  let level = RECESSIVE;
  const pts = [[x(0), yFor(level)]];
  for (const e of sig) {
    if (e.t < 0) { level = e.v; continue; }
    if (e.t > t1) break;
    const px = x(e.t);
    pts.push([px, yFor(level)]);
    level = e.v;
    pts.push([px, yFor(level)]);
  }
  pts.push([x(t1), yFor(level)]);
  const d = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return `<polyline points="${d}" fill="none" stroke="${color}" stroke-width="${lineWidth}" />`;
}

// Node clock: 50 % duty cycle, rising edge at k * per (the clock edges of BTL and synchronizer).
// Periods narrower than view.canClockMinPeriodPx are drawn as a filled rectangle in the line color
// (fill opacity colors.canClockFillOpacity).
function clockWave(per, t1, x, pps, yTop, yBot, color, view) {
  if (per * pps < view.canClockMinPeriodPx) {
    return `<rect x="${x(0).toFixed(1)}" y="${yTop}" width="${(x(t1) - x(0)).toFixed(1)}" `
      + `height="${yBot - yTop}" fill="${color}" fill-opacity="${view.colors.canClockFillOpacity}" />`;
  }
  const pts = [];
  for (let k = 0; k * per < t1; k++) {
    const a = x(k * per).toFixed(1);
    const m = x(Math.min((k + 0.5) * per, t1)).toFixed(1);
    pts.push(`${a},${yBot}`, `${a},${yTop}`, `${m},${yTop}`, `${m},${yBot}`);
  }
  pts.push(`${x(t1).toFixed(1)},${yBot}`);
  return `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="${view.waveLineWidth}" />`;
}

// Vdiff: 4 levels, equally spaced from top to bottom: dominant, level_0, recessive, level_1.
// Undetermined ('x') is drawn at the recessive level; the caller covers it with a rectangle.
// Every edge is a ramp of edgeNs starting at the edge time (like an analog signal); a following edge
// starts from the level reached so far.
const VDIFF_Y = { dom: 0, l0: 1, rec: 2, l1: 3, x: 2 };
const vdiffY = (v, yTop, amp) => yTop + VDIFF_Y[v] * amp / 3;
function vdiffWave(sig, t1, x, yTop, amp, color, lineWidth, edgeNs) {
  const E = Math.max(0, edgeNs);
  let tS = -Infinity;  // start of the current ramp
  let yA = vdiffY('rec', yTop, amp);
  let yB = yA;         // ramp from yA to yB
  const yAt = (t) => (E === 0 || t >= tS + E ? yB : yA + (yB - yA) * (t - tS) / E);
  const pts = [[x(0), yA]];
  const rampEnd = (t) => { if (tS + E < t && tS + E > 0) pts.push([x(tS + E), yB]); };
  for (const e of sig) {
    if (e.t > t1) break;
    rampEnd(e.t);
    const y0 = yAt(e.t);
    pts.push([x(e.t), y0]);
    tS = e.t;
    yA = y0;
    yB = vdiffY(e.v, yTop, amp);
    if (E === 0) pts.push([x(e.t), yB]);
  }
  rampEnd(t1);
  pts.push([x(t1), yAt(t1)]);
  const d = pts.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
  return `<polyline points="${d}" fill="none" stroke="${color}" stroke-width="${lineWidth}" />`;
}

// Small level labels of Vdiff, right aligned at the right edge of the label column.
function vdiffLevelLabels(yTop, amp, view) {
  const fsz = view.fontSize.vdiffLevel;
  return Object.entries(view.vdiffLevelNames).map(([k, name]) => `<text x="${ML - 4}" `
    + `y="${(vdiffY(k, yTop, amp) + fsz * 0.35).toFixed(1)}" text-anchor="end" font-size="${fsz}" fill="#666">${esc(name)}</text>`).join('');
}

// A labelled band of boxes along the time axis. align: 'left' | 'center' | 'auto'.
function band(items, x, y, h, fill, textColor, fontSize, align = 'auto') {
  let s = '';
  for (const it of items) {
    const x0 = x(it.t0);
    const w = x(it.t1) - x0;
    if (w <= 0) continue;
    s += `<rect x="${x0.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" `
       + `fill="${it.fill || fill}" fill-opacity="${it.opacity ?? 1}" stroke="#ffffff" stroke-width="0.5" />`;
    if (it.label && w > String(it.label).length * fontSize * 0.6 + 4) {
      // auto: wide spans get a left-aligned label so it is visible at the span start.
      const left = align === 'left' || (align === 'auto' && w > 300);
      const tx = left ? x0 + 6 : x0 + w / 2;
      s += `<text x="${tx.toFixed(1)}" y="${textY(y, h, fontSize)}" text-anchor="${left ? 'start' : 'middle'}" `
         + `font-size="${fontSize}" fill="${textColor}">${esc(it.label)}</text>`;
    }
  }
  return s;
}

// Baseline that vertically centres text of the given size in a row.
function textY(y, h, fontSize) {
  return (y + h / 2 + fontSize * 0.35).toFixed(1);
}

function rowLabel(text, y, h, fontSize) {
  return `<text x="6" y="${textY(y, h, fontSize)}" font-size="${fontSize}" fill="#444">${esc(text)}</text>`;
}

// Waveform name as a badge in the waveform color, same look as the probe grips in the setup; text left aligned.
function waveLabel(text, y, h, color, tooltip) {
  const w = Math.max(48, Math.ceil(String(text).length * 7.2 + 8));  // long names get a wider badge
  const bh = 18;
  return `<g>${tooltip ? `<title>${esc(tooltip)}</title>` : ''}`
    + `<rect x="6" y="${y + (h - bh) / 2}" width="${w}" height="${bh}" rx="4" fill="${color}" />`
    + `<text x="${6 + 4}" y="${textY(y, h, 11.5)}" font-size="11.5" font-weight="bold" `  // left aligned in the badge
    + `fill="#fff">${esc(text)}</text></g>`;
}

function stateColor(state, colors) {
  if (state === STATE_FAST_TX) return colors.tcStateFastTx;
  if (state === STATE_FAST_RX) return colors.tcStateFastRx;
  return colors.tcStateSIC;
}

function wupStateColor(state, colors) {
  if (state === WUP_INI) return colors.tcWupIni;
  if (state === WUP_A) return colors.tcWupA;
  if (state === WUP_B) return colors.tcWupB;
  if (state === WUP_C) return colors.tcWupC;
  if (state === WUP_D) return colors.tcWupD;
  return colors.tcWupWait;
}

function tcModeColor(mode, colors) {
  if (mode === TC_MODE_WUP_DETECTED) return colors.tcModeWupDetected;
  if (mode === TC_MODE_WAKE_FLAGGED) return colors.tcModeWakeFlagged;
  return colors.tcModeLowPower;
}

// Draws one node block starting at y0; returns { content, labels, height }.
// labels go to the fixed label column, content to the scrolling SVG.
function drawNode(node, result, view, y0) {
  const colors = view.colors;
  const pps = pxPerNs(result, view);
  const t1 = result.busTotalT;
  const x = (t) => CL + t * pps;
  const fs = view.fontSize.label;
  const fsHead = view.fontSize.headline;
  const ROW_H = view.rowHeightBand;

  // Merge consecutive bits sharing the same key into labelled spans.
  const mergeBy = (key, labelOf) => {
    const items = [];
    for (const b of node.bits) {
      const last = items[items.length - 1];
      if (last && last.key === b[key]) last.t1 = b.t1;
      else items.push({ key: b[key], t0: b.t0, t1: b.t1, label: labelOf(b[key]) });
    }
    return items;
  };
  const roleLabel = { transmitter: 'Transmitter', receiver: 'Receiver', idle: 'Idle' };
  const roleFill = { transmitter: colors.roleTx, receiver: colors.roleRx, idle: colors.roleIdle };
  const roleItems = node.roleSegs.map((s) => ({
    t0: s.t0, t1: s.t1, label: roleLabel[s.role], fill: roleFill[s.role],
  }));
  const op = colors.frameOpacity;
  const phaseItems = mergeBy('phase', (p) => (p === 'arb' ? 'Arbitration phase' : 'Data phase'))
    .map((it) => ({ ...it, fill: it.key === 'arb' ? colors.phaseArb : colors.phaseData, opacity: op }));
  // Field / subfield colors as in the Frame Generator: subfields alternate a, b, a, ... per field.
  const pairOf = (field) => colors.fieldColors[field] || [colors.bit, colors.bit];
  const fieldItems = mergeBy('field', (f) => FIELD_NAMES[f] ?? f)
    .map((it) => ({ ...it, fill: pairOf(it.key)[0], opacity: op }));
  const subfieldItems = [];
  const bitSubfieldFill = [];
  let alt = 0;
  node.bits.forEach((b, i) => {
    const last = subfieldItems[subfieldItems.length - 1];
    if (last && last.key === b.subfield && last.field === b.field) {
      last.t1 = b.t1;
    } else {
      alt = last && last.field === b.field ? alt + 1 : 0;
      subfieldItems.push({
        key: b.subfield, field: b.field, t0: b.t0, t1: b.t1, label: b.subfield,
        fill: pairOf(b.field)[alt % 2], opacity: op,
      });
    }
    bitSubfieldFill[i] = subfieldItems[subfieldItems.length - 1].fill;
  });
  // Bit band: background of the corresponding subfield.
  const bitItems = node.bits.map((b, i) => ({
    t0: b.t0, t1: b.t1,
    label: b.stuff ? 's' : `${b.name}`,
    fill: b.error ? colors.bitError : (b.stuff ? colors.bitStuff : bitSubfieldFill[i]),
    opacity: b.error || b.stuff ? 1 : op,
  }));
  // Bit-phase band (level 5): SyncSeg / PropSeg / PhaseSeg1 / PhaseSeg2.
  const segItems = [];
  for (const b of node.bits) {
    let t = b.t0;
    for (const [k, label, fill] of [
      ['sync', 'Sync', colors.segSync], ['prop', 'Prop', colors.segProp],
      ['ps1', 'PS1', b.segs.ps1Sync ? colors.syncPhaseSegColor : colors.segPs1],
      ['ps2', 'PS2', b.segs.ps2Sync ? colors.syncPhaseSegColor : colors.segPs2],
    ]) {
      const d = b.segs[k];
      if (d > 0) segItems.push({ t0: t, t1: t + d, label, fill });
      t += d;
    }
  }

  let y = y0 + 4;
  let svg = '';
  let labels = '';

  labels += `<text x="6" y="${y + fsHead}" font-size="${fsHead}" font-weight="bold" fill="#222">`
       + `${esc(node.label)}</text>`;
  y += fsHead + 6;

  const names = view.rowNames;
  const traceTop = y;
  // One entry per labelled row: { top, bottom, band }; used for the separator lines.
  const rowBox = [];
  const addBands = (from, to) => { for (let t = from; t < to; t += ROW_H) rowBox.push({ top: t, bottom: t + ROW_H, band: true }); };
  labels += rowLabel(names.role, y, ROW_H, fs);
  svg += band(roleItems, x, y, ROW_H, colors.roleTx, '#222', fs, 'left'); y += ROW_H;
  const phaseY = y;
  labels += rowLabel(names.phase, y, ROW_H, fs);
  svg += band(phaseItems, x, y, ROW_H, colors.phaseArb, '#222', fs, 'left'); y += ROW_H;
  labels += rowLabel(names.field, y, ROW_H, fs);
  svg += band(fieldItems, x, y, ROW_H, colors.bit, '#222', fs, 'center'); y += ROW_H;
  labels += rowLabel(names.subField, y, ROW_H, fs);
  svg += band(subfieldItems, x, y, ROW_H, colors.bit, '#222', fs, 'center'); y += ROW_H;
  labels += rowLabel(names.bit, y, ROW_H, fs);
  svg += band(bitItems, x, y, ROW_H, colors.bit, '#222', fs, 'center'); y += ROW_H;
  const spTop = y;
  labels += rowLabel(names.bitPhase, y, ROW_H, fs);
  svg += band(segItems, x, y, ROW_H, colors.segSync, '#555', fs, 'center'); y += ROW_H;
  // Phase error band: gray "no sync" bits; per synchronizing edge the interval between the
  // edge and its reference (width = PE). Red = positive, green = negative; dark = |PE| > SJW
  // (a hard sync is always light).
  // The whole row is omitted unless "Phase Error" is checked (view.showPhaseError).
  let peY = null;
  if (view.showPhaseError) {
    peY = y;
    labels += rowLabel(names.phaseError, y, ROW_H, fs);
    // No-sync bits: one gray box per run of bits (no separators, stays gray when zoomed out),
    // the text is repeated in every bit it fits into.
    let runStart = null;
    node.bits.forEach((b, i) => {
      if (!b.noSync) return;
      if (runStart === null) runStart = b.t0;
      const w = x(b.t1) - x(b.t0);
      if (w > view.noSyncText.length * fs * 0.6 + 4) {
        svg += `<text x="${(x(b.t0) + w / 2).toFixed(1)}" y="${textY(y, ROW_H, fs)}" text-anchor="middle" `
             + `font-size="${fs}" fill="#555">${esc(view.noSyncText)}</text>`;
      }
      if (!node.bits[i + 1]?.noSync) {
        const x0 = x(runStart);
        svg = `<rect x="${x0.toFixed(1)}" y="${y}" width="${(x(b.t1) - x0).toFixed(1)}" height="${ROW_H}" `
            + `fill="${colors.peNoSync}" />${svg}`;
        runStart = null;
      }
    });
    for (const p of node.pe) {
      if (p.pe === 0) continue;
      const dark = !p.hard && Math.abs(p.pe) > p.sjw;
      const fill = p.pe > 0
        ? (dark ? colors.pePosDark : colors.pePosLight)
        : (dark ? colors.peNegDark : colors.peNegLight);
      const x0 = x(Math.min(p.tEdge, p.ref));
      const w = Math.max(1, x(Math.max(p.tEdge, p.ref)) - x0);
      svg += `<rect x="${x0.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${ROW_H}" fill="${fill}" />`;
    }
    y += ROW_H;
  }

  addBands(traceTop, y);
  const WAVE_H = view.rowHeightWave;
  const WAVE_M = (WAVE_H - view.waveAmplitude) / 2;  // top/bottom margin of the signal within its row
  const pr = view.probes;
  const tips = view.probeTooltips;
  // Waveform rows in signal order: TX path -> bus -> RX path; only the selected probes (Setup, "Probes").
  const rows = [
    ...(view.showCanClock ? [{ label: names.canClock, clock: node.clkPer, color: colors.canClockColor,
      tooltip: `${view.canClockTooltip}: ${(1000 / node.clkPer).toFixed(3)} MHz` }] : []),
    pr.txCc && { label: names.txCc, sig: node.txcc, color: colors.tx_cc, tooltip: tips.txCc },
    pr.txdTc && { label: names.txdTc, sig: node.txdTc, color: colors.tx_cc, tooltip: tips.txdTc },
    pr.txBus && { label: names.txBus, sig: node.txbus, color: colors.tx_bus, hiZ: node.txHiZ, actRec: node.txActRec, tooltip: tips.txBus },
    pr.busVdiff && { label: names.busVdiff, vdiff: node.busVdiff, color: colors.tx_bus, actRec: node.busActRec, undef: node.busUndef, tooltip: tips.busVdiff },
    pr.rxdTc && { label: names.rxdTc, sig: node.rxdTc, color: colors.rx_cc, actRec: node.rxdTcActRec, undef: node.rxdTcUndef, tooltip: tips.rxdTc },
    pr.rxdSyncIn && { label: names.rxdSyncIn, sig: node.rxd, color: colors.rx_cc, actRec: node.rxdActRec, undef: node.rxdUndef, tooltip: tips.rxdSyncIn },
    pr.rxCc && { label: names.rxCc, sig: node.rxcc, color: colors.rx_cc, actRec: node.rxActRec, undef: node.rxUndef, tooltip: tips.rxCc },
  ].filter(Boolean);
  for (const r of rows) {
    r.amp = r.vdiff ? view.waveAmplitudeBus : view.waveAmplitude;
    r.h = r.amp + 2 * WAVE_M;  // same top/bottom margin for all waveforms
  }
  const wavesTop = rows.length ? y + WAVE_PAD : y;
  const spBottom = rows.length
    ? wavesTop + rows.reduce((sum, r) => sum + r.h + WAVE_GAP, 0) - WAVE_GAP
    : y;

  let spLines = '';
  for (const b of node.bits) {
    if (b.spTime === null) continue;
    const px = x(b.spTime);
    spLines += `<line x1="${px.toFixed(1)}" y1="${spTop}" x2="${px.toFixed(1)}" y2="${spBottom}" `
             + `stroke="${colors.spLine}" stroke-width="${view.spLine.width}" `
             + `${view.spLine.dash ? `stroke-dasharray="${view.spLine.dash}" ` : ''}opacity="${view.spLine.opacity}" />`;
  }

  // Background rectangles over the signal amplitude (active recessive, undetermined).
  const overlay = (segs, yTop, amp, fill, opacity) => {
    let o = '';
    for (const a of segs || []) {
      const x0 = x(a.t0);
      const w = x(Math.min(a.t1, t1)) - x0;
      if (w > 0) {
        o += `<rect x="${x0.toFixed(1)}" y="${yTop}" width="${w.toFixed(1)}" height="${amp}" `
          + `fill="${fill}" fill-opacity="${opacity}" />`;
      }
    }
    return o;
  };

  // Waveforms.
  let yy = wavesTop;
  let waves = '';
  for (const r of rows) {
    const H = r.h;
    const yTop = yy + WAVE_M;
    const yBot = yy + H - WAVE_M;
    labels += r.clock  // CAN clock: plain row name like the bands, no badge
      ? `<g><title>${esc(r.tooltip)}</title>${rowLabel(r.label, yy, H, fs)}</g>`
      : waveLabel(r.label, yy, H, r.color, r.tooltip);
    rowBox.push({ top: yy, bottom: yy + H, band: false });
    if (view.showSicTime) waves += overlay(r.actRec, yTop, r.amp, colors.tcActiveRecessiveColor, colors.tcActiveRecessiveOpacity);
    if (r.clock) {
      waves += clockWave(r.clock, t1, x, pps, yTop, yBot, r.color, view);
      yy += H + WAVE_GAP;
      continue;
    }
    if (r.vdiff) {
      waves += vdiffWave(r.vdiff, t1, x, yTop, r.amp, r.color, view.waveLineWidth, view.vdiffEdgeNs);
      labels += vdiffLevelLabels(yTop, r.amp, view);
    } else {
      waves += waveform(r.sig, t1, x, yTop, yBot, r.color, view.waveLineWidth);
    }
    waves += overlay(r.undef, yTop, r.amp, colors.busUndefinedColor, colors.busUndefinedOpacity);
    for (const z of r.hiZ || []) {
      // Cover the (recessive) level and draw the high ohmic state in the middle.
      const x0 = x(z.t0).toFixed(1);
      const x1 = x(Math.min(z.t1, t1)).toFixed(1);
      const yMid = yy + H / 2;
      waves += `<rect x="${x0}" y="${yy}" width="${(x1 - x0).toFixed(1)}" height="${H}" fill="#ffffff" />`
        + `<line x1="${x0}" y1="${yMid}" x2="${x1}" y2="${yMid}" stroke="${r.color}" `
        + `stroke-width="${view.hiZLine.width}" stroke-dasharray="${view.hiZLine.dash}" />`;
      // Vertical connectors to the driven level before and after.
      const levelY = (t, inclusive) => {
        let v = RECESSIVE;
        for (const e of r.sig) {
          if (inclusive ? e.t > t : e.t >= t) break;
          v = e.v;
        }
        return v === RECESSIVE ? yTop : yBot;
      };
      const conn = (px, yA) => `<line x1="${px}" y1="${yA}" x2="${px}" y2="${yMid}" stroke="${r.color}" `
        + `stroke-width="${view.waveLineWidth}" />`;
      waves += conn(x0, levelY(z.t0, false));
      if (z.t1 < t1) waves += conn(x1, levelY(z.t1, true));
    }
    yy += H + WAVE_GAP;
  }
  if (rows.length) yy += WAVE_PAD - WAVE_GAP;  // same distance below the last waveform as above the first
  const tcTop = yy;

  // Transceiver bands (TC state, TC preselect); omitted unless "Transceiver state" is checked (view.showTransceiver).
  // WUP bands (TC WUP state, TC mode); omitted unless "Transceiver WUP detection" is checked (view.showTcWup).
  let stateBand = '';
  let preBand = '';
  let wupBands = '';
  if (view.showTransceiver || view.showTcWup) {
    if (view.showTransceiver) {
      // Transceiver state band (coloured per mode).
      labels += rowLabel(names.tcState, yy, ROW_H, fs);
      const stateItems = node.txState.map((s) => ({
        t0: s.t0, t1: s.t1, label: s.state, fill: stateColor(s.state, colors),
      }));
      stateBand = band(stateItems, x, yy, ROW_H, colors.tcStateSIC, '#222', fs);
      yy += ROW_H;

      labels += rowLabel(names.tcPreselect, yy, ROW_H, fs);
      const preItems = node.txPre.map((s) => ({
        t0: s.t0, t1: s.t1, label: s.state,
        fill: s.state === STATE_FAST_TX ? colors.tcPreFastTx : colors.tcPreFastRx,
      }));
      preBand = band(preItems, x, yy, ROW_H, colors.tcPreFastRx, '#222', fs);
      yy += ROW_H;
    }
    if (view.showTcWup) {
      labels += rowLabel(names.tcWupState, yy, ROW_H, fs);
      wupBands += band(node.tcWup.states.map((s) => ({
        t0: s.t0, t1: s.t1, label: s.state, fill: wupStateColor(s.state, colors),
      })), x, yy, ROW_H, colors.tcWupWait, '#222', fs);
      yy += ROW_H;

      labels += rowLabel(names.tcMode, yy, ROW_H, fs);
      wupBands += band(node.tcWup.modes.map((s) => ({
        t0: s.t0, t1: s.t1, label: s.state, fill: tcModeColor(s.state, colors),
      })), x, yy, ROW_H, colors.tcModeLowPower, '#222', fs);
      yy += ROW_H;
    }
    addBands(tcTop, yy);
  } else if (rows.length) {
    yy -= WAVE_PAD;  // block ends at the bottom of the last waveform row
  }

  // Separator lines in the label column. Next to a band the line lies on the band edge,
  // between two waveforms in the middle of the gap.
  for (let i = 0; i + 1 < rowBox.length; i++) {
    const a = rowBox[i];
    const b = rowBox[i + 1];
    const ys = a.band ? a.bottom : (b.band ? b.top : (a.bottom + b.top) / 2);
    labels += `<line x1="4" y1="${ys}" x2="${ML - 4}" y2="${ys}" stroke="${view.rowLineNameSeparator.color}" `
            + `stroke-width="${view.rowLineNameSeparator.width}" />`;
  }

  // Error marker; text sits on the phase row (spec §13.4).
  let errMark = '';
  if (node.errorAt != null) {
    const px = x(node.errorAt);
    errMark = `<line x1="${px.toFixed(1)}" y1="${traceTop}" x2="${px.toFixed(1)}" y2="${yy}" stroke="#d50000" stroke-width="1.5" />`
      + `<text x="${(px + 4).toFixed(1)}" y="${textY(phaseY, ROW_H, fs)}" font-size="${fs}" fill="#d50000" font-weight="bold">${esc(view.errorText)}</text>`;
  }

  return { content: svg + waves + stateBand + preBand + wupBands + spLines + errMark, labels, height: yy + 10 - y0, peY };
}

// Mapping between time (ns) and the x coordinate within the scrolling SVG.
export function timeAxis(result, cfg) {
  return { left: CL, pxPerNs: pxPerNs(result, cfg.view) };
}

const NODE_GAP = 24;

// Render both nodes stacked: a fixed label column plus one scrolling SVG for
// all nodes, so the nodes scroll together and the row names stay in place.
export function renderResult(result, cfg) {
  const view = cfg.view;
  const width = CL + result.busTotalT * pxPerNs(result, view) + PAD;
  const divider = (w, yLine) => `<line x1="0" y1="${yLine}" x2="${w}" y2="${yLine}" `
    + `stroke="${view.colors.grid}" stroke-width="1" />`;
  let y = 0;
  let content = '';
  let labels = '';
  const peYs = [];
  result.nodes.forEach((node, i) => {
    if (i > 0) {
      content += divider(width.toFixed(0), y + NODE_GAP / 2);
      labels += divider(ML, y + NODE_GAP / 2);
      y += NODE_GAP;
    }
    const n = drawNode(node, result, view, y);
    content += n.content;
    labels += n.labels;
    if (n.peY !== null) peYs.push(n.peY + view.rowHeightBand);
    y += n.height;
  });
  // data-pe-y: bottom of each node's phase error band (px); the marker readout is placed just below.
  // Empty when the band is hidden.
  return `<div class="sim-figure" data-pe-y="${peYs.join(',')}">`
    + `<svg class="sim-label-svg" width="${ML}" height="${y}" viewBox="0 0 ${ML} ${y}" `
    + `xmlns="http://www.w3.org/2000/svg">${labels}</svg>`
    + `<div class="sim-node-scroller"><svg class="sim-node-svg" width="${width.toFixed(0)}" height="${y}" `
    + `viewBox="0 0 ${width.toFixed(0)} ${y}" xmlns="http://www.w3.org/2000/svg">${content}</svg></div>`
    + `</div>`;
}
