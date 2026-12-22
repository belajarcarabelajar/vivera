#!/usr/bin/env bun
// scripts/pixel-art.mjs
//
// Paints the hand-typed drawings under art/ into SVG and PNG. It invents nothing: every shape is
// typed, and at a higher density one fixed rule fills the corners of the typed stair steps.
//
//   art/palette.txt    "K #3b2218 outline": one letter, its colour, what it is for.
//   art/**/*.px        "12 8|KyyK": row 12, from column 8, one letter per pixel. A dot or a gap is
//                      empty. Two spaces separate pieces of one row. "A*40" is a run of forty A, for flat
//                      sky and soil. A colour line overrides the palette.
//                      "_" clears a pixel.
//   art/pictures.json  name -> { canvas, density, scale, layers, out, group }. A layer is
//                      { src, at, details }: one or more drawings, smoothed together, then details
//                      typed straight on the denser grid, as { "2": drawing, "4": drawing }.
//                      A layer moves with frames: [{ src, details, ms }], which take turns, or with
//                      rise: [[dense pixels, ms]]. rows: [from, to] keeps only those rows of it.
//
// Usage: bun scripts/pixel-art.mjs [--root <dir>] [--check] [<picture or group>... | all]
// Exit:  0 painted or up to date, 1 bad source, stale or oversized picture, 2 unknown name.
import fs from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const LIMIT = 300 * 1024;
const COLOUR = /^(\S) (#[0-9a-f]{6})(\s|$)/i;

class SourceError extends Error {}

function readColours(text, into = {}) {
  for (const line of text.split('\n')) {
    const m = line.match(COLOUR);
    if (m) into[m[1]] = m[2];
  }
  return into;
}

// Lays one drawing over the grid, whose cells hold a colour or null.
function layDrawing(root, base, grid, src, at) {
  const name = src + '.px';
  const text = fs.readFileSync(path.join(root, 'art', name), 'utf8');
  const colours = readColours(text, { ...base });
  for (const line of text.split('\n')) {
    if (line.trim() === '' || COLOUR.test(line)) continue;
    const row = line.match(/^(\d+) +(\d+\|.*)$/);
    if (!row) throw new SourceError(name + ': cannot read "' + line + '"');
    const y = Number(row[1]) + at[1];
    for (const piece of row[2].trim().split(/ {2,}/)) {
      const [, col, typed] = piece.match(/^(\d+)\|([^|]+)$/) ?? [];
      if (!typed) throw new SourceError(name + ': row ' + row[1] + ': cannot read "' + piece + '"');
      const pixels = typed.replace(/(\S)\*(\d+)/g, (_, letter, count) => letter.repeat(Number(count)));
      const x = Number(col) + at[0];
      if (!grid[y] || x < 0 || x + pixels.length > grid[y].length) throw new SourceError(name + ': row ' + row[1] + ' leaves the canvas');
      [...pixels].forEach((letter, i) => {
        if (letter === '.') return;
        if (letter === '_') return void (grid[y][x + i] = null);
        if (!colours[letter]) throw new SourceError(name + ': row ' + row[1] + ' uses "' + letter + '", which has no colour');
        grid[y][x + i] = colours[letter];
      });
    }
  }
}

const emptyGrid = (w, h) => Array.from({ length: h }, () => Array(w).fill(null));

// Doubles a grid. A corner takes the colour of its two neighbours when they agree and the
// opposite sides differ (the Scale2x rule), which turns a stair step into a slope. Nothing
// changes at the edge of the canvas, where a neighbour is undefined.
function double(grid) {
  const out = emptyGrid(grid[0].length * 2, grid.length * 2);
  grid.forEach((row, y) =>
    row.forEach((own, x) => {
      const [up, down, left, right] = [grid[y - 1]?.[x], grid[y + 1]?.[x], row[x - 1], row[x + 1]];
      const slope = (up ?? null) !== (down ?? null) && (left ?? null) !== (right ?? null);
      const corner = (a, b) => (slope && a !== undefined && a === b ? a : own);
      out[2 * y][2 * x] = corner(left, up);
      out[2 * y][2 * x + 1] = corner(up, right);
      out[2 * y + 1][2 * x] = corner(left, down);
      out[2 * y + 1][2 * x + 1] = corner(down, right);
    }),
  );
  return out;
}

function paintLayer(root, base, [w, h], density, { src, at = [0, 0], details = {}, rows = [-at[1], h - at[1]] }) {
  let grid = emptyGrid(w, h);
  for (const one of [src].flat()) layDrawing(root, base, grid, one, at);
  for (let size = 2; size <= density; size *= 2) {
    grid = double(grid);
    for (const one of [details[size] ?? []].flat()) layDrawing(root, base, grid, one, [at[0] * size, at[1] * size]);
  }
  const [from, to] = rows.map((row) => (row + at[1]) * density);
  return grid.map((row, y) => (y >= from && y < to ? row : row.map(() => null)));
}

function toPaths(grid) {
  const byColour = new Map();
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      let n = 1;
      while (x + n < row.length && row[x + n] === row[x]) n++;
      if (row[x]) byColour.set(row[x], (byColour.get(row[x]) ?? '') + 'M' + x + ' ' + y + 'h' + n + 'v1h-' + n + 'z');
      x += n;
    }
  });
  return [...byColour].map(([fill, d]) => '<path fill="' + fill + '" d="' + d + '"/>').join('\n');
}

// A dense picture is far smaller as an inner PNG than as paths, and a browser scales it evenly.
// The PNG holds only the box that has pixels.
function inner(grid, attributes = '') {
  const ys = grid.flatMap((row, y) => (row.some(Boolean) ? [y] : []));
  if (!ys.length) return '';
  const xs = grid[0].flatMap((_, x) => (grid.some((row) => row[x]) ? [x] : []));
  const [x, y, w, h] = [xs[0], ys[0], xs.at(-1) - xs[0] + 1, ys.at(-1) - ys[0] + 1];
  const box = grid.slice(y, y + h).map((row) => row.slice(x, x + w));
  return '<image x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"' + attributes + ' href="data:image/png;base64,' + toPng(box, 1).toString('base64') + '"/>\n';
}

// One CSS animation that holds each [value, ms] step, then jumps to the next.
function keyframes(name, property, steps) {
  const total = steps.reduce((sum, [, ms]) => sum + ms, 0);
  let at = 0;
  const stops = steps.map(([value, ms]) => {
    const stop = Number(((at / total) * 100).toFixed(3)) + '%{' + property + ':' + value + '}';
    at += ms;
    return stop;
  });
  return '@keyframes ' + name + '{' + stops.join('') + '}.' + name + '{animation:' + name + ' ' + total + 'ms step-end infinite}\n';
}

const stack = (grids) => grids.reduce((below, above) => below.map((row, y) => row.map((colour, x) => above[y][x] ?? colour)));

// Layers that stand still are joined into one picture; a moving layer keeps its own.
function toLayers(painted) {
  let [css, body, still] = ['', '', []];
  const flush = () => {
    if (still.length) body += inner(stack(still));
    still = [];
  };
  painted.forEach(({ frames, rise }, i) => {
    if (frames.length === 1 && !rise) return void still.push(frames[0].grid);
    flush();
    const pictures = frames.map(({ grid }, j) => {
      if (frames.length === 1) return inner(grid);
      const name = 'f' + i + '-' + j;
      css += keyframes(name, 'visibility', frames.map((frame, k) => [k === j ? 'visible' : 'hidden', frame.ms]));
      return inner(grid, ' class="' + name + '"' + (j ? ' visibility="hidden"' : ''));
    });
    if (rise) css += keyframes('r' + i, 'transform', rise.map(([up, ms]) => ['translateY(' + -up + 'px)', ms]));
    body += rise ? '<g class="r' + i + '">\n' + pictures.join('') + '</g>\n' : pictures.join('');
  });
  flush();
  return (css && '<style>\n' + css + '@media (prefers-reduced-motion:reduce){*{animation:none!important}}\n</style>\n') + body;
}

function toSvg(grid, scale, painted) {
  const [w, h] = [grid[0].length, grid.length];
  const size = 'viewBox="0 0 ' + w + ' ' + h + '" width="' + w * scale + '" height="' + h * scale + '"';
  return '<svg xmlns="http://www.w3.org/2000/svg" ' + size + (painted ? '>\n' + toLayers(painted) : ' shape-rendering="crispEdges">\n' + toPaths(grid) + '\n') + '</svg>\n';
}

function toPng(grid, scale) {
  const [w, h] = [grid[0].length * scale, grid.length * scale];
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const colour = grid[Math.floor(y / scale)][Math.floor(x / scale)];
      if (colour) raw.writeUInt32BE(parseInt(colour.slice(1) + 'ff', 16), y * (w * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 6], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Header and unpacked pixels: compressed bytes can differ between zlib versions, pixels cannot.
function pngPixels(file) {
  const at = file.indexOf('IDAT');
  return Buffer.concat([file.subarray(0, 33), inflateSync(file.subarray(at + 4, at + 4 + file.readUInt32BE(at - 4)))]);
}

const unpackInner = (svg) => String(svg).replace(/data:image\/png;base64,([^"]+)/g, (_, data) => pngPixels(Buffer.from(data, 'base64')).toString('base64'));

function isCurrent(file, wanted) {
  if (!fs.existsSync(file)) return false;
  const found = fs.readFileSync(file);
  if (found.equals(wanted)) return true;
  try {
    return file.endsWith('.png') ? pngPixels(found).equals(pngPixels(wanted)) : unpackInner(found) === unpackInner(wanted);
  } catch {
    return false;
  }
}

// A picture description that would paint something other than what it says is refused.
function checkPicture({ density = 1, layers, out }) {
  const grids = [2, 4, 8].filter((size) => size <= density);
  if (density !== 1 && grids.at(-1) !== density) throw new SourceError(out + ': density ' + density + ' is not 1, 2, 4 or 8');
  for (const { details, frames = [], rise } of layers) {
    if (density === 1 && (rise || frames.length > 1)) throw new SourceError(out + ': a layer moves, which needs density 2 or more');
    const lost = [details, ...frames.map((frame) => frame.details)].flatMap((d) => Object.keys(d ?? {})).find((size) => !grids.includes(Number(size)));
    if (lost) throw new SourceError(out + ': details for ' + lost + ', but density is ' + density);
  }
}

function paint(root, base, picture) {
  checkPicture(picture);
  const { canvas: [w, h], density = 1, scale, layers, out } = picture;
  const painted = layers.map((layer) => ({
    rise: layer.rise,
    frames: (layer.frames ?? [layer]).map((frame) => ({ ms: frame.ms, grid: paintLayer(root, base, [w, h], density, { ...layer, ...frame }) })),
  }));
  const grid = stack(painted.map(({ frames }) => frames[0].grid));
  const files = { [out + '.svg']: Buffer.from(toSvg(grid, scale, density > 1 && painted)), [out + '.png']: toPng(grid, scale) };
  for (const [file, bytes] of Object.entries(files)) {
    if (bytes.length >= LIMIT) throw new SourceError(file + ': ' + bytes.length + ' bytes, the limit is 300 KB');
  }
  return files;
}

function main(argv) {
  const args = [...argv];
  const rootAt = args.indexOf('--root');
  const root = rootAt < 0 ? path.resolve(import.meta.dir, '..') : args.splice(rootAt, 2)[1];
  const check = args.includes('--check');
  const names = args.filter((a) => a !== '--check' && a !== 'all');
  const pictures = JSON.parse(fs.readFileSync(path.join(root, 'art/pictures.json'), 'utf8'));
  const unknown = names.filter((n) => !Object.entries(pictures).some(([key, p]) => key === n || p.group === n));
  if (unknown.length) {
    console.error('no picture or group named ' + unknown.join(', ') + ' in art/pictures.json');
    return 2;
  }
  const base = readColours(fs.readFileSync(path.join(root, 'art/palette.txt'), 'utf8'));
  let failed = 0;
  for (const [key, picture] of Object.entries(pictures)) {
    if (names.length && !names.includes(key) && !names.includes(picture.group)) continue;
    try {
      for (const [file, bytes] of Object.entries(paint(root, base, picture))) {
        const target = path.join(root, file);
        if (check) {
          if (isCurrent(target, bytes)) continue;
          failed = 1;
          console.error(file + ': does not match its source, run bun scripts/pixel-art.mjs ' + key);
        } else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, bytes);
          console.log(file + ': ' + bytes.length + ' bytes');
        }
      }
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      failed = 1;
      console.error(error.message);
    }
  }
  if (!failed && check) console.log('pictures match their sources');
  return failed;
}

process.exit(main(process.argv.slice(2)));
