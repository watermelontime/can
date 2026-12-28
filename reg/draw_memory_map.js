// All rights reserved. (c) 2026 //
// ===================================================================================
// Memory Map drawing (SVG)
// Generic drawing of a memory map (e.g. LMEM, SMEM) of a CAN module.
//
// === memoryMapStruct (provided by the CAN module code, e.g. in reg.general.memoryMaps[]) ===
//   .title                        Headline above the memory block
//   .name                         Base name for download files (e.g. 'xs_can_lmem')
//   .config.lowByteAtBottom       true: addresses grow from bottom to top
//   .config.showAreaSize          true: size of each area is printed right of the block
//   .config.memoryAddressWidth    address width in bit (defines number of hex digits)
//   .area[]                       actual memory areas (unsorted, may overlap, gaps not included)
//     .addrLowByte                lowest byte address of the area
//     .addrHighByte               highest byte address of the area (inclusive)
//     .label                      name of the area
//     .description                description of the area (optional)
//     .height                     'small' | 'big' (drawing height, independent of real size)
//     .type                       'used' | 'unused' | 'overlap'
//
// draw_mm() itself
//   a) splits overlapping areas into non-overlapping segments (overlap => type 'overlap')
//   b) fills the gaps between areas (type 'unused', label 'gap', height 'small')
//   c) sorts the segments by ascending address
// ===================================================================================

import { downloadCombinedSVGs } from '../draw_bits_svg.js';

const svgNS = 'http://www.w3.org/2000/svg';

// ===================================================================================
// Draw memory map into the SVG element with id svgId
// svgId:    id of the (empty) <svg> element in HTML
// mm:       memoryMapStruct (see header of this file)
// svgWidth: available width in px (e.g. width of a neighbor table)
// view:     options selected by the user in HTML (checkboxes)
//           .boundaryLines: true => horizontal line at start and end of each area (left, and right if sizes shown)
//           .proportional:  true => area heights proportional to area size (smallest area defines scaling)
//           .logarithmic:   true => area heights grow logarithmically with area size (never together with .proportional)
//           .logHeightPerDoubling: scaling of logarithmic mode (px per doubling of size), overrides opt.logHeightPerDoubling
export function draw_mm(svgId, mm, svgWidth, view = {}) {
  // === Drawing options (user adjustable) =========================================
  const opt = {
    memoryWidth: 150,                    // width of memory block (used if svgWidth is not given)
    backgroundColors: true,              // true: areas are filled with colors
    colorBright: '#90CAF9',            // fill of areas with type 'used'
    colorUnbright: '#E0E0E0',          // fill of areas with type 'unused' (incl. gaps)
    colorOverlap: '#FF8A80',           // fill of areas with type 'overlap' (always colored)
    colorBorder: '#333333',            // frame lines
    colorFont: '#000000',              // text
    colorDescriptionText: '#555555',   // description text
    monoSpaceFont: true,                 // true: monospace font for all text
    titleFontSize: 18,                   // font size of title
    textFontSize: 14,                    // font size of other text
    descriptionFontSize: 12,             // font size of description text
    spaceTitle2MemoryVertical: 12,       // vertical space between title and memory block
    spaceAddress2MemoryHorizontal: 6,    // horizontal space between address/size text and memory block
    heightSmallPadding: 6,               // extra vertical space in 'small' areas besides the 2 address lines (see heightSmall below)
    heightBig: 56,                       // height of 'big' areas
    logHeightPerDoubling: 10,            // logarithmic mode: additional height (px) each time the area size doubles
    borderWidth: 1,                      // line width of the area rectangles
    boundaryLineLength: 15,              // length of boundary lines left/right of block (clipped to available space) // use 80 for full length, 0 for no lines, or e.g. 20 for short lines
    boundaryLineWidth: 1,                // line width of boundary lines
    colorBoundaryLine: '#333333'       // color of boundary lines
  };
  // height of 'small' areas (also height of smallest area if proportional):
  // calculated from font size, so that the 2 address lines (start/end address) always fit
  opt.heightSmall = 2 * opt.textFontSize + opt.heightSmallPadding;
  // ===============================================================================

  // get SVG element and remove old drawing
  const svg = document.getElementById(svgId);
  if (!svg) {
    console.warn(`[Warning] draw_mm(): SVG element "${svgId}" not found`);
    return;
  }
  while (svg.firstChild) svg.removeChild(svg.firstChild);

  const cfg = mm.config || {};
  const fontFamily = opt.monoSpaceFont ? 'monospace' : 'sans-serif';
  const charW = (fontSize) => fontSize * (opt.monoSpaceFont ? 0.62 : 0.58); // estimated char width (no text measuring needed)

  // a) + b) + c): build non-overlapping, sorted segments incl. gaps
  let segments = buildSegments(mm.area || []);
  if (cfg.lowByteAtBottom) segments = segments.reverse(); // drawing order is top to bottom

  // === horizontal layout ===
  // [address text][space][memory block][space][size text]
  const hexDigits = Math.ceil((cfg.memoryAddressWidth || 32) / 4); // number of hex digits of printed addresses
  // fixed text widths => memory block has the same width in all maps (independent of address width / showAreaSize)
  const addrTextW = 10 * charW(opt.textFontSize); // max. 32 bit address: '0x' + 8 hex digits = 10 chars
  const sizeTextW = 12 * charW(opt.textFontSize); // e.g. '262144 byte' (max. LMEM size) = 11 chars
  const xMem = addrTextW + opt.spaceAddress2MemoryHorizontal; // x position of left edge of memory block
  const sizeSpace = opt.spaceAddress2MemoryHorizontal;
  let memW = opt.memoryWidth;
  if (svgWidth !== undefined && svgWidth > 0) {
    // memory block takes the remaining width (min. 60 px)
    memW = Math.max(60, svgWidth - xMem - sizeSpace - sizeTextW);
  }
  const totalW = svgWidth !== undefined && svgWidth > 0 ? svgWidth : xMem + memW + sizeSpace + sizeTextW;

  // === vertical layout ===
  // [title][space][segment 1][segment 2]...
  const yMemTop = opt.titleFontSize + opt.spaceTitle2MemoryVertical; // y position of top edge of memory block
  // segment height (3 modes, view.proportional and view.logarithmic are mutually exclusive):
  // - default:                    from area property .height ('small'/'big')
  // - proportional (linear):      h = heightSmall * ratio
  // - logarithmic:                h = heightSmall + logHeightPerDoubling * log2(ratio)
  //   ratio = segment size / smallest segment size (>= 1)
  //   => the smallest segment (area or gap) is drawn with heightSmall in both scaled modes
  const segSize = (s) => s.addrHighByte - s.addrLowByte + 1;
  const minSize = segments.length ? Math.min(...segments.map(segSize)) : 1;
  // scaling of logarithmic mode: value from HTML input field (view), otherwise default from opt
  const logHeightPerDoubling = Number.isFinite(view.logHeightPerDoubling) ? view.logHeightPerDoubling : opt.logHeightPerDoubling;
  let segHeight;
  if (view.logarithmic) {
    segHeight = (s) => opt.heightSmall + logHeightPerDoubling * Math.log2(segSize(s) / minSize);
  } else if (view.proportional) {
    segHeight = (s) => segSize(s) / minSize * opt.heightSmall;
  } else {
    segHeight = (s) => (s.height === 'big' ? opt.heightBig : opt.heightSmall);
  }
  const memH = segments.reduce((sum, s) => sum + segHeight(s), 0); // total height of memory block
  const totalH = yMemTop + Math.max(memH, opt.heightSmall) + opt.borderWidth; // + border: bottom line fully visible

  // set SVG size (width/height attributes are also used by the download function)
  svg.setAttribute('width', totalW);
  svg.setAttribute('height', totalH);
  svg.setAttribute('viewBox', `0 0 ${totalW} ${totalH}`);

  // helper: text element (appended to svg; g.appendChild() later moves it into a group)
  // maxW: if the estimated text width exceeds maxW, the text is compressed to maxW
  const addText = (x, y, str, { size = opt.textFontSize, color = opt.colorFont, anchor = 'start', baseline = 'auto', maxW } = {}) => {
    const t = document.createElementNS(svgNS, 'text');
    t.setAttribute('x', x);
    t.setAttribute('y', y);
    t.setAttribute('fill', color);
    t.setAttribute('font-size', size);
    t.setAttribute('font-family', fontFamily);
    t.setAttribute('text-anchor', anchor);
    if (baseline !== 'auto') t.setAttribute('dominant-baseline', baseline);
    if (maxW !== undefined && str.length * charW(size) > maxW) {
      t.setAttribute('textLength', maxW);
      t.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
    t.textContent = str;
    svg.appendChild(t);
    return t;
  };

  // helper: boundary line element (appended to svg; g.appendChild() later moves it into a group)
  const addLine = (x1, y1, x2, y2) => {
    const l = document.createElementNS(svgNS, 'line');
    l.setAttribute('x1', x1);
    l.setAttribute('y1', y1);
    l.setAttribute('x2', x2);
    l.setAttribute('y2', y2);
    l.setAttribute('stroke', opt.colorBoundaryLine);
    l.setAttribute('stroke-width', opt.boundaryLineWidth);
    svg.appendChild(l);
    return l;
  };

  // Title (centered above memory block)
  addText(xMem + memW / 2, opt.titleFontSize, mm.title || '', { size: opt.titleFontSize, anchor: 'middle' });

  // nothing to draw: print a hint instead of the memory block
  if (segments.length === 0) {
    addText(xMem + memW / 2, yMemTop + opt.heightSmall / 2, 'No memory areas', { anchor: 'middle', baseline: 'central' });
    return;
  }

  // Segments: drawn from top to bottom, each segment in its own group <g>
  let y = yMemTop; // y position of top edge of current segment
  for (const s of segments) {
    const h = segHeight(s);
    const g = document.createElementNS(svgNS, 'g');
    svg.appendChild(g);

    // tooltip (shown when hovering the segment)
    const tip = document.createElementNS(svgNS, 'title');
    tip.textContent = `${s.label}\n${hex(s.addrLowByte, hexDigits)} - ${hex(s.addrHighByte, hexDigits)}\n` +
                      `${formatSize(segSize(s))}` + (s.description ? `\n${s.description}` : '');
    g.appendChild(tip);

    // rectangle: fill color depends on segment type
    let fill = '#FFFFFF';
    if (s.type === 'overlap') fill = opt.colorOverlap; // overlap is always colored (must not be overlooked)
    else if (opt.backgroundColors) fill = (s.type === 'used') ? opt.colorBright : opt.colorUnbright;
    const r = document.createElementNS(svgNS, 'rect');
    r.setAttribute('x', xMem);
    r.setAttribute('y', y);
    r.setAttribute('width', memW);
    r.setAttribute('height', h);
    r.setAttribute('fill', fill);
    r.setAttribute('stroke', opt.colorBorder);
    r.setAttribute('stroke-width', opt.borderWidth);
    g.appendChild(r);

    // boundary lines: start and end of area, left of block (and right if area size is shown)
    // => helps to see which start and end address belong together
    if (view.boundaryLines) {
      const lenLeft = Math.min(opt.boundaryLineLength, xMem);                    // clip to space left of block
      const lenRight = Math.min(opt.boundaryLineLength, totalW - (xMem + memW)); // clip to space right of block
      for (const yLine of [y, y + h]) {
        g.appendChild(addLine(xMem - lenLeft, yLine, xMem, yLine));
        if (cfg.showAreaSize) g.appendChild(addLine(xMem + memW, yLine, xMem + memW + lenRight, yLine));
      }
    }

    // label (+ description), centered in block
    // description is always shown if available (independent of the segment height)
    const yMid = y + h / 2;
    const textMaxW = memW - 6;
    const showDescr = !!s.description;
    const yLabel = showDescr ? yMid - opt.descriptionFontSize / 2 - 1 : yMid;
    g.appendChild(addText(xMem + memW / 2, yLabel, s.label, { anchor: 'middle', baseline: 'central', maxW: textMaxW }));
    if (showDescr) {
      g.appendChild(addText(xMem + memW / 2, yMid + opt.textFontSize / 2 + 1, s.description,
        { size: opt.descriptionFontSize, color: opt.colorDescriptionText, anchor: 'middle', baseline: 'central', maxW: textMaxW }));
    }

    // addresses: left of block (right aligned), at top and bottom edge of the block
    // lowByteAtBottom: high address at top, low address at bottom
    const xAddr = xMem - opt.spaceAddress2MemoryHorizontal;
    const addrTop = cfg.lowByteAtBottom ? s.addrHighByte : s.addrLowByte;
    const addrBot = cfg.lowByteAtBottom ? s.addrLowByte : s.addrHighByte;
    g.appendChild(addText(xAddr, y + 2, hex(addrTop, hexDigits), { anchor: 'end', baseline: 'hanging' }));
    g.appendChild(addText(xAddr, y + h - 3, hex(addrBot, hexDigits), { anchor: 'end' }));

    // area size: right of block, vertically centered
    if (cfg.showAreaSize) {
      g.appendChild(addText(xMem + memW + opt.spaceAddress2MemoryHorizontal, yMid,
        formatSize(segSize(s)), { baseline: 'central' }));
    }
    y += h; // next segment starts at bottom edge of this segment
  }
}

// ===================================================================================
// Build memoryMapStruct from memory entries (shared by all CAN modules: XS_CAN, X_CAN, M_CAN)
// entry format: { name, sa, ea, size, description, notUsable }
//   .name        name of the area (label in drawing)
//   .sa          start address = first byte of the area (byte address)
//   .ea          end address   = last  byte of the area (byte address, inclusive)
//   .size        size in byte (not used here, size is calculated from sa/ea by draw_mm())
//   .description description of the area (always printed below the label, and in the tooltip)
//   .notUsable   optional: true => area that cannot be used (e.g. XS_CAN rest of 64 byte block)
// - entries (incl. names and descriptions) are created by the CAN module code
// - this function only builds the structure and assigns the drawing properties:
//   * normal entries:            type 'used',   height 'big'
//   * entries with .notUsable:   type 'unused', height 'small'
// - entries with undefined or invalid addresses (ea < sa) are skipped
// - gaps and overlaps are NOT added here, draw_mm() determines them
// title:     headline of the drawing, e.g. 'LMEM (CTM)'
// fileName:  base name of the download files, e.g. 'xs_can_lmem'
// addrWidth: address width in bit (e.g. XS_CAN LMEM: 18, SMEM: 32, X_CAN LMEM: 16, M_CAN MRAM: 16)
// entries:   array of entries (see above)
export function buildMemoryMapStruct(title, fileName, addrWidth, entries) {
  // memoryMapStruct (description of all fields: see header of this file)
  const mm = {
    title: title,
    name: fileName,
    config: { lowByteAtBottom: false, showAreaSize: true, memoryAddressWidth: addrWidth },
    area: []
  };

  for (const e of entries) {
    if (e.sa === undefined || e.ea === undefined) continue; // incomplete register set
    if (e.ea < e.sa) continue; // invalid range (e.g. size 0 => ea = sa - 1): not drawn (checked before '>>> 0', -1 would become 0xFFFFFFFF)
    const sa = e.sa >>> 0; // unsigned (32 bit addresses may be negative after '<<')
    const ea = e.ea >>> 0;
    // add area with drawing properties
    mm.area.push({
      addrLowByte: sa, addrHighByte: ea,
      label: e.name,                         // name of the entry
      description: e.description || '',      // description of the entry
      height: e.notUsable ? 'small' : 'big', // drawing height (if not proportional/logarithmic)
      type: e.notUsable ? 'unused' : 'used'  // used = colored, unused = gray, overlap = red
    });
  }
  return mm;
}

// ===================================================================================
// Download one memory map SVG as SVG or PNG: <name>_<YYYYMMDD>_<HHMMSS>.<ext>
// svgId:       id of the drawn <svg> element
// name:        file base name (memoryMapStruct.name)
// imageFormat: 'svg' | 'png'
export function download_mm(svgId, name, imageFormat) {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0'); // 2 digits with leading zero
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  // reuse download function of bit timing drawing (with only 1 SVG: gap = 0, margin = 5 px)
  downloadCombinedSVGs([svgId], `${name || 'memory_map'}_${stamp}`, imageFormat, 0, 5);
}

// ===================================================================================
// Split areas into non-overlapping segments and fill gaps between first and last area.
// Returns segments sorted by ascending address.
// Example: A = 0x000..0x0FF, B = 0x080..0x17F
//          => A (0x000..0x07F), A / B overlap (0x080..0x0FF), B (0x100..0x17F)
function buildSegments(areas) {
  // ignore areas with invalid addresses
  const valid = areas.filter(a => Number.isFinite(a.addrLowByte) && Number.isFinite(a.addrHighByte) && a.addrHighByte >= a.addrLowByte);
  if (valid.length === 0) return [];

  // all boundaries: start of each area and first byte after each area (sorted, unique)
  const bounds = [...new Set(valid.flatMap(a => [a.addrLowByte, a.addrHighByte + 1]))].sort((a, b) => a - b);

  // each interval between two neighboring boundaries is covered by 0, 1 or more areas
  const segs = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const lo = bounds[i];
    const hi = bounds[i + 1] - 1;
    const cover = valid.filter(a => a.addrLowByte <= lo && a.addrHighByte >= hi); // areas covering this interval
    let seg;
    if (cover.length === 0) {
      // no area => gap
      seg = { label: 'gap', description: '', type: 'unused', height: 'small' };
    } else if (cover.length === 1) {
      // exactly 1 area => take properties of this area
      const a = cover[0];
      seg = { label: a.label, description: a.description || '', type: a.type || 'used', height: a.height || 'big' };
    } else {
      // more than 1 area => overlap, label lists all overlapping areas
      seg = {
        label: cover.map(a => a.label).join(' / '),
        description: 'ERROR: overlapping areas',
        type: 'overlap',
        height: cover.some(a => a.height === 'big') ? 'big' : 'small'
      };
    }
    seg.addrLowByte = lo;
    seg.addrHighByte = hi;
    seg._key = cover.length ? cover.map(a => valid.indexOf(a)).join(',') : 'gap'; // identifies the covering area(s)

    // merge with previous segment if covered by the same area(s)
    const prev = segs[segs.length - 1];
    if (prev && prev._key === seg._key && prev.addrHighByte + 1 === lo) {
      prev.addrHighByte = hi;
    } else {
      segs.push(seg);
    }
  }
  return segs;
}

// ===================================================================================
// Helpers

// address as hex string with leading zeros, e.g. hex(0x1A, 5) => '0x0001A'
function hex(v, digits) {
  return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(digits, '0');
}

// area size as text, always in byte
function formatSize(bytes) {
  return `${bytes} byte`;
}
