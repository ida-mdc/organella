// Mesh colours are multiplied by the light, so a face turned away shows about a quarter of its colour.
// Palette colours used raw look muted in 3D. The hue is kept; chroma goes up and lightness moves towards the middle.

function toHsl(hex) {
  var rgb = toRgb(hex);
  var r = rgb[0], g = rgb[1], b = rgb[2];
  var max = Math.max(r, g, b), min = Math.min(r, g, b);
  var l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: l };   // grey has no hue
  var d = max - min;
  var s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  var h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h: h, s: s, l: l };
}

function hslToHex(h, s, l) {
  var hue2rgb = function(p, q, t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  var r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  var byte = function(v) {
    var n = Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16);
    return n.length === 1 ? '0' + n : n;
  };
  return '#' + byte(r) + byte(g) + byte(b);
}

var _litCache = {};

/** The same hue with more chroma. Grey stays grey; lightness keeps its order, compressed into the band that shades well. */
function litColour(hex) {
  if (_litCache[hex]) return _litCache[hex];
  // The colour the charts show. Only a run-supplied colour too dark for the stage is lifted, keeping its hue.
  var hsl = toHsl(hex), out = hex;
  if (hsl.l < 0.42) out = hslToHex(hsl.h, hsl.s, 0.42);
  _litCache[hex] = out;
  return out;
}

/** linear to sRGB, per channel. */
function fromLinear(channel) {
  var c = Math.max(0, Math.min(1, channel));
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** The metric scale at t, as hex. Interpolated in linear space, so legend, thumbnail and 3D surface agree. */
/** Distances use the same cool_r scale as every other metric: magenta is near, cyan is far. */
function distRampHexAt(t) { return viridisHexAt(t); }

function distRampAt(t) { return viridisAt(t); }

/** The colour of the structure a distance is measured to. Not on the cool_r scale. */
var REFERENCE_COLOUR = '#ffb000';
// Colour of what lies in a polarity wedge: strong against the pale wedge and the faint rest, no structure's colour.
var POLAR_FOCUS_COLOUR = '#6d28d9';

function viridisHexAt(t) {
  return '#' + viridisAt(t).map(function(channel) {
    return Math.round(fromLinear(channel) * 255).toString(16).padStart(2, '0');
  }).join('');
}

/** The legend for a metric colouring: the scale and the values at its ends. */
function colourRamp(opts) {
  var el = document.createElement('div');
  el.className = 'colour-ramp';
  var stops = [];
  var hexAt = opts.map ? function(t){ return colourmapHexAt(opts.map, t); } : opts.ramp === 'distance' ? distRampHexAt : viridisHexAt;
  for (var i = 0; i <= 10; i++) stops.push(hexAt(i / 10) + ' ' + (i * 10) + '%');
  var number = function(v) {
    if (v == null || !isFinite(v)) return '–';
    // Whole numbers: "6,496", not "6.50e+3".
    return opts.whole ? Math.round(v).toLocaleString() : Number(v).toPrecision(3);
  };
  el.innerHTML = (opts.label ? '<span class="ramp-label">' + escHtml(opts.label) + '</span>' : '')
    + '<span>' + number(opts.low) + '</span>'
    + '<span class="ramp-bar" style="background:linear-gradient(to right,'
    + stops.join(', ') + ')"></span>'
    + '<span>' + number(opts.high) + '</span>';
  el.title = (opts.label || 'metric') + ': ' + number(opts.low) + ' to ' + number(opts.high);
  return el;
}

/** #rrggbb to [r, g, b] in 0..1, for a vertex-colour attribute. */
function toRgb(hex) {
  var value = String(hex).replace('#', '');
  var full = value.length === 3 ? value.split('').map(function(c){ return c + c; }).join('') : value;
  var int = parseInt(full, 16);
  return [((int >> 16) & 255) / 255, ((int >> 8) & 255) / 255, (int & 255) / 255];
}

/** sRGB to linear, per channel. Vertex colours are linear in three.js; a raw hex comes out too light (#1f77b4 renders as #62b6db). */
function toLinear(channel) {
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

/** #rrggbb to linear [r, g, b], for a vertex-colour attribute. */
function toLinearRgb(hex) {
  return toRgb(hex).map(toLinear);
}

// matplotlib's cool_r: magenta to cyan, sampled in sRGB.
var VIRIDIS = ['#ff00ff', '#df20ff', '#bf40ff', '#9f60ff', '#8080ff', '#609fff', '#40bfff', '#20dfff', '#00ffff'];

// The colour maps a metric can be drawn on, low to high, as sRGB stops. The first is the default.
var COLOURMAPS = {
  cool: VIRIDIS,
  viridis: ['#440154', '#472d7b', '#3b528b', '#2c728e', '#21908d', '#27ad81', '#5cc863', '#aadc32', '#fde725'],
  magma: ['#000004', '#1d1147', '#51127c', '#8c2981', '#c43c75', '#f1605d', '#fd9668', '#fec98d', '#fcfdbf'],
  plasma: ['#0d0887', '#4b03a1', '#7d03a8', '#a82296', '#cb4679', '#e56b5d', '#f89441', '#fdc328', '#f0f921'],
  greys: ['#f2f2f2', '#d9d9d9', '#bdbdbd', '#969696', '#737373', '#525252', '#252525']
};
var COLOURMAP_LABELS = new Map([['cool', 'magenta – cyan'], ['viridis', 'viridis'], ['magma', 'magma'], ['plasma', 'plasma'], ['greys', 'greys']]);

/** The colour at `t` (0 to 1) on the named map, as linear [r, g, b]. */
function colourmapAt(name, t) {
  var stops = COLOURMAPS[name] || VIRIDIS;
  var clamped = Math.max(0, Math.min(1, isFinite(t) ? t : 0));
  var scaled = clamped * (stops.length - 1);
  var i = Math.min(stops.length - 2, Math.floor(scaled));
  var f = scaled - i;
  // Interpolated in linear space.
  var a = toLinearRgb(stops[i]), b = toLinearRgb(stops[i + 1]);
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

function colourmapHexAt(name, t) {
  return '#' + colourmapAt(name, t).map(function(channel) {
    return Math.round(fromLinear(channel) * 255).toString(16).padStart(2, '0');
  }).join('');
}

function viridisAt(t) { return colourmapAt('cool', t); }
