// All rights reserved. (c) 2026 //
// =============================================================================
// sim_chip.js — chip packages seen from above, as SVG markup: flat pins, 3D body
// with beveled edges, light from the top left.
//   chipSvg(): any package (MCU), so8Svg(): transceiver in the SO8 package
// =============================================================================

let chipCount = 0; // unique ids of the gradients / clip paths

// body: gradient of the top side; edges: top, left, right, bottom; dot: pin 1 mark
const BLACK = {
  body: ['#4a4d51', '#2d2f32', '#1d1e20'],
  edges: ['#74797e', '#585c60', '#191a1c', '#0b0b0c'],
  dot: '#222426', dotRim: ['#0c0c0d', '#2a2c2e', '#6a6e72'],
};
// selected transceiver type (Configuration View)
const BLUE = {
  body: ['#1c8cd8', '#007acc', '#0062a5'],
  edges: ['#7cc4f2', '#4aa8e6', '#00528a', '#003d66'],
  dot: '#005a96', dotRim: ['#003a61', '#0069ae', '#8fd0f7'],
};

// x, y, w, h: body; pins: [{ side: 't' | 'b' | 'l' | 'r', pos }] with pos = center along the side;
// pinW / pinL: pin width / length; bevel: width of the beveled edge;
// dot: pin 1 mark { dx, dy, r }, distances from the lower left corner; colors: BLACK or BLUE. Returns SVG markup.
export function chipSvg({ x, y, w, h, pins, pinW, pinL, bevel: b, dot, colors = BLACK }) {
  const id = `sim-chip${++chipCount}`;
  const X = x + w;
  const Y = y + h;
  const f = (n) => n.toFixed(2);
  const rect = (rx, ry, rw, rh, fill, r) => `<rect x="${f(rx)}" y="${f(ry)}" width="${f(rw)}" height="${f(rh)}" rx="${r}" fill="${fill}"/>`;
  const face = (pts, fill) => `<polygon points="${pts.map((p) => p.map(f).join(',')).join(' ')}" fill="${fill}"/>`;
  const gradient = (name, stops) => `<linearGradient id="${id}-${name}" x1="0" y1="0" x2="1" y2="1">`
    + stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('') + '</linearGradient>';

  const pinSvg = ({ side, pos }) => {
    const a = pos - pinW / 2;
    const len = pinL + 0.5; // starts below the body
    const [px, py, pw, ph] = {
      t: [a, y - pinL, pinW, len],
      b: [a, Y - 0.5, pinW, len],
      l: [x - pinL, a, len, pinW],
      r: [X - 0.5, a, len, pinW],
    }[side];
    return rect(px, py, pw, ph, '#b0b4b7', 0.6);
  };

  return '<defs>'
    + gradient('top', [[0, colors.body[0]], [0.45, colors.body[1]], [1, colors.body[2]]])
    + gradient('dot', [[0, colors.dotRim[0]], [0.6, colors.dotRim[1]], [1, colors.dotRim[2]]])
    + `<clipPath id="${id}-body">${rect(x, y, w, h, '#000', 1.8)}</clipPath></defs>`
    + pins.map(pinSvg).join('')
    + `<g clip-path="url(#${id}-body)">`
    + face([[x, y], [X, y], [X - b, y + b], [x + b, y + b]], colors.edges[0]) // beveled edges: top, left, right, bottom
    + face([[x, y], [x + b, y + b], [x + b, Y - b], [x, Y]], colors.edges[1])
    + face([[X, y], [X, Y], [X - b, Y - b], [X - b, y + b]], colors.edges[2])
    + face([[x, Y], [x + b, Y - b], [X - b, Y - b], [X, Y]], colors.edges[3])
    + rect(x + b, y + b, w - 2 * b, h - 2 * b, `url(#${id}-top)`, 0.6)
    + '</g>'
    + `<circle cx="${f(x + dot.dx)}" cy="${f(Y - dot.dy)}" r="${dot.r}" fill="${colors.dot}" stroke="url(#${id}-dot)" stroke-width="${f(dot.r * 0.35)}"/>`;
}

// Transceiver (SO8) with the given label. x, y: upper left corner, w: width incl. margins (height = 0.75 w).
// The outer pins are at w / 2 -/+ 0.26 w. blue: selected type.
export function so8Svg(label, { x = 0, y = 0, w = 60, blue = false } = {}) {
  const k = w / 60;
  const body = { x: x + 4 * k, y: y + 10 * k, w: 52 * k, h: 25 * k };
  const pins = [];
  for (let i = 1; i <= 4; i++) for (const side of 'tb') pins.push({ side, pos: body.x + i * body.w / 5 });
  return chipSvg({
    ...body, pins, pinW: 4.2 * k, pinL: 9 * k, bevel: 1.9 * k, dot: { dx: 6.6 * k, dy: 5.3 * k, r: 1.8 * k },
    colors: blue ? BLUE : BLACK,
  }) + `<text x="${body.x + body.w / 2}" y="${body.y + body.h / 2 + 4.7 * k}" text-anchor="middle" font-size="${13.2 * k}" `
    + `font-weight="bold" font-family="sans-serif" fill="#f0f0f0">${label}</text>`;
}
