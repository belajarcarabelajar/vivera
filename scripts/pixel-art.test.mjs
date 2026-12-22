// scripts/pixel-art.test.mjs
//
// Drives scripts/pixel-art.mjs through its command line on small fixture drawings.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const SCRIPT = path.resolve(import.meta.dir, 'pixel-art.mjs');
let root;

const put = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const pictures = (list) => put('art/pictures.json', JSON.stringify(list));
const run = (...args) => {
  const r = spawnSync('bun', [SCRIPT, '--root', root, ...args], { encoding: 'utf8' });
  return { code: r.status, text: r.stdout + r.stderr };
};
const svg = (name) => fs.readFileSync(path.join(root, name + '.svg'), 'utf8');

// Reads one pixel of an unfiltered 8-bit RGBA PNG.
const pngPixel = (name, x, y) => pixelOf(fs.readFileSync(path.join(root, name + '.png')), x, y);
function pixelOf(file, x, y) {
  const width = file.readUInt32BE(16);
  const at = file.indexOf('IDAT');
  const raw = inflateSync(file.subarray(at + 4, at + 4 + file.readUInt32BE(at - 4)));
  const o = y * (width * 4 + 1) + 1 + x * 4;
  return [...raw.subarray(o, o + 4)];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-art-'));
  put('art/palette.txt', 'R #ff0000 red\nG #00ff00 green\n');
  put('art/dot.px', '0 1|R\n1 0|GG\n');
  pictures({ dot: { canvas: [3, 2], scale: 2, layers: [{ src: 'dot' }], out: 'out/dot' } });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('each letter becomes one square of its palette colour', () => {
  expect(run().code).toBe(0);
  expect(svg('out/dot')).toContain('viewBox="0 0 3 2"');
  expect(svg('out/dot')).toContain('<path fill="#ff0000" d="M1 0h1v1h-1z"/>');
  expect(svg('out/dot')).toContain('<path fill="#00ff00" d="M0 1h2v1h-2z"/>');
  expect(pngPixel('out/dot', 2, 0)).toEqual([255, 0, 0, 255]);
  expect(pngPixel('out/dot', 0, 0)).toEqual([0, 0, 0, 0]);
  expect(pngPixel('out/dot', 3, 3)).toEqual([0, 255, 0, 255]);
});

test('a later layer covers an earlier one at its own position', () => {
  put('art/top.px', '0 0|R\n');
  pictures({ dot: { canvas: [3, 2], scale: 1, layers: [{ src: 'dot' }, { src: 'top', at: [1, 1] }], out: 'out/dot' } });
  expect(run().code).toBe(0);
  expect(pngPixel('out/dot', 0, 1)).toEqual([0, 255, 0, 255]);
  expect(pngPixel('out/dot', 1, 1)).toEqual([255, 0, 0, 255]);
});

const DATA = /data:image\/png;base64,([^"]+)/;
const dense = () => {
  put('art/dot.px', '0 0|R\n1 1|R\n');
  pictures({ dot: { canvas: [2, 2], density: 2, scale: 1, layers: [{ src: 'dot' }], out: 'out/dot' } });
  run();
};

test('a dense SVG carries its pixels as one inner PNG', () => {
  dense();
  expect(svg('out/dot')).toContain('viewBox="0 0 4 4"');
  const inner = Buffer.from(svg('out/dot').match(DATA)[1], 'base64');
  expect(pixelOf(inner, 1, 1)).toEqual([255, 0, 0, 255]);
  expect(pixelOf(inner, 3, 0)).toEqual([0, 0, 0, 0]);
});

test('the check compares the inner PNG by its pixels, not by how it was compressed', () => {
  dense();
  const text = svg('out/dot');
  const inner = Buffer.from(text.match(DATA)[1], 'base64');
  const at = inner.indexOf('IDAT');
  const end = at + 4 + inner.readUInt32BE(at - 4);
  const swap = (pixels) => {
    const data = deflateSync(pixels, { level: 0 });
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const png = Buffer.concat([inner.subarray(0, at - 4), size, Buffer.from('IDAT'), data, inner.subarray(end)]);
    put('out/dot.svg', text.replace(DATA, 'data:image/png;base64,' + png.toString('base64')));
    return run('--check', 'dot').code;
  };
  const pixels = inflateSync(inner.subarray(at + 4, end));
  expect(swap(pixels)).toBe(0);
  pixels[1] = 9;
  expect(swap(pixels)).toBe(1);
});

const moving = (layer) => {
  put('art/dot.px', '0 0|RR\n1 0|RR\n');
  put('art/wave.px', '0 0|G\n');
  pictures({ dot: { canvas: [2, 2], density: 2, scale: 1, layers: [{ src: 'dot' }, layer], out: 'out/dot' } });
  return run();
};

test('frames take turns for their own milliseconds, and the still picture is the first frame', () => {
  expect(moving({ frames: [{ src: [], ms: 900 }, { src: 'wave', ms: 100 }] }).code).toBe(0);
  expect(svg('out/dot')).toContain('1000ms step-end infinite');
  expect(svg('out/dot')).toMatch(/90%\{visibility:visible\}/);
  expect(svg('out/dot').match(/<image /g)).toHaveLength(2);
  expect(pngPixel('out/dot', 0, 0)).toEqual([255, 0, 0, 255]);
});

test('reduced motion stops every animation and leaves only the first frame', () => {
  moving({ frames: [{ src: 'wave', ms: 500 }, { src: 'dot', ms: 500 }] });
  const text = svg('out/dot');
  expect(text).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\*\{animation:none!important\}\}/);
  const [, first, second] = text.match(/<image [^>]*>/g);
  expect(first).not.toContain('visibility="hidden"');
  expect(second).toContain('visibility="hidden"');
});

test('a layer can rise in steps of one dense pixel', () => {
  moving({ src: 'wave', rise: [[0, 600], [1, 400]] });
  expect(svg('out/dot')).toContain('1000ms step-end infinite');
  expect(svg('out/dot')).toMatch(/60%\{transform:translateY\(-1px\)\}/);
});

test('a layer can be cut to a range of its own rows', () => {
  put('art/tall.px', '0 0|G\n1 0|G\n');
  pictures({ dot: { canvas: [1, 2], density: 2, scale: 1, layers: [{ src: 'tall', rows: [0, 1] }], out: 'out/dot' } });
  expect(run().code).toBe(0);
  expect(pngPixel('out/dot', 0, 1)).toEqual([0, 255, 0, 255]);
  expect(pngPixel('out/dot', 0, 2)).toEqual([0, 0, 0, 0]);
});

test('a letter with a count is a run of that letter', () => {
  put('art/dot.px', '0 0|R*2G\n');
  expect(run().code).toBe(0);
  expect(pngPixel('out/dot', 3, 0)).toEqual([255, 0, 0, 255]);
  expect(pngPixel('out/dot', 4, 0)).toEqual([0, 255, 0, 255]);
});

test('density 2 fills the stair steps of a diagonal', () => {
  put('art/dot.px', '0 0|R\n1 1|R\n');
  pictures({ dot: { canvas: [2, 2], density: 2, scale: 1, layers: [{ src: 'dot' }], out: 'out/dot' } });
  expect(run().code).toBe(0);
  const drawn = [0, 1, 2, 3].map((y) => [0, 1, 2, 3].map((x) => (pngPixel('out/dot', x, y)[3] ? 'R' : '.')).join(''));
  expect(drawn).toEqual(['RR..', 'RRR.', '.RRR', '..RR']);
});

test('a layer is smoothed on its own, not against the layer below', () => {
  put('art/dot.px', '0 0|GG\n1 0|GG\n');
  put('art/top.px', '0 0|R\n1 1|R\n');
  pictures({ dot: { canvas: [2, 2], density: 2, scale: 1, layers: [{ src: 'dot' }, { src: 'top' }], out: 'out/dot' } });
  run();
  expect(pngPixel('out/dot', 2, 1)).toEqual([255, 0, 0, 255]);
  expect(pngPixel('out/dot', 3, 0)).toEqual([0, 255, 0, 255]);
});

test('sources of one layer join, and details are typed on the denser grid, where _ clears a pixel', () => {
  put('art/more.px', '0 0|GG\n');
  put('art/fine.px', '0 1|_  5|R\n');
  pictures({ dot: { canvas: [4, 2], density: 2, scale: 1, layers: [{ src: ['dot', 'more'], at: [1, 0], details: { 2: 'fine' } }], out: 'out/dot' } });
  expect(run().code).toBe(0);
  expect(pngPixel('out/dot', 2, 0)).toEqual([0, 255, 0, 255]);
  expect(pngPixel('out/dot', 3, 0)).toEqual([0, 0, 0, 0]);
  expect(pngPixel('out/dot', 7, 0)).toEqual([255, 0, 0, 255]);
});

test('a drawing can name colours of its own', () => {
  put('art/dot.px', 'R #0000ff blue here\n0 1|R\n');
  expect(run().code).toBe(0);
  expect(pngPixel('out/dot', 2, 0)).toEqual([0, 0, 255, 255]);
});

test('the check passes on painted pictures and fails after a source pixel changes', () => {
  expect(run('--check', 'dot').code).toBe(1);
  run();
  expect(run('--check', 'dot').code).toBe(0);
  put('art/dot.px', '0 1|G\n1 0|GG\n');
  const stale = run('--check', 'all');
  expect(stale.code).toBe(1);
  expect(stale.text).toContain('out/dot.svg');
  expect(stale.text).toContain('out/dot.png');
});

test('the check reads a group name as all of its pictures', () => {
  const dot = { canvas: [3, 2], scale: 2, layers: [{ src: 'dot' }], group: 'pair' };
  pictures({ one: { ...dot, out: 'out/one' }, two: { ...dot, out: 'out/two' } });
  run('one');
  const half = run('--check', 'pair');
  expect(half.code).toBe(1);
  expect(half.text).toContain('out/two.svg');
  expect(half.text).not.toContain('out/one.svg');
});

test.each([
  ['a letter without a colour', '0 1|X\n', 'X'],
  ['a row that runs past the canvas', '0 1|RRR\n', 'row 0'],
  ['a row below the canvas', '2 0|R\n', 'row 2'],
  ['a line that is neither a colour nor a row', 'hello\n', 'hello'],
  ['a piece without a column', '0 0|R  GG\n', 'GG'],
  ['a column that is not a whole number', '0 0|R  1.5|R\n', '1.5|R'],
  ['a piece with two bars', '0 0|R|GG\n', 'R|GG'],
])('refuses %s', (_, source, named) => {
  put('art/dot.px', source);
  const r = run();
  expect(r.code).toBe(1);
  expect(r.text).toContain('dot.px');
  expect(r.text).toContain(named);
  expect(fs.existsSync(path.join(root, 'out/dot.svg'))).toBe(false);
});

test.each([
  ['a density that doubling cannot reach', { density: 3 }, {}, 'density 3'],
  ['details for a grid the picture does not have', { density: 2 }, { details: { 4: 'dot' } }, 'details for 4'],
  ['a moving layer at density 1', {}, { rise: [[0, 100], [1, 100]] }, 'moves'],
])('refuses %s', (_, picture, layer, named) => {
  pictures({ dot: { canvas: [3, 2], scale: 2, ...picture, layers: [{ src: 'dot', ...layer }], out: 'out/dot' } });
  const r = run();
  expect([r.code, r.text]).toEqual([1, expect.stringContaining(named)]);
  expect(r.text).toContain('out/dot');
});

test('a colour may be typed in capitals', () => {
  put('art/palette.txt', 'R #FF0000 red\nG #00ff00 green\n');
  expect(run().code).toBe(0);
  expect(pngPixel('out/dot', 2, 0)).toEqual([255, 0, 0, 255]);
});

test('refuses a picture of 300 KB or more', () => {
  const rows = Array.from({ length: 200 }, (_, y) => y + ' 0|' + (y % 2 ? 'RG' : 'GR').repeat(100)).join('\n');
  put('art/dot.px', rows);
  pictures({ dot: { canvas: [200, 200], scale: 1, layers: [{ src: 'dot' }], out: 'out/dot' } });
  const r = run();
  expect(r.code).toBe(1);
  expect(r.text).toContain('300 KB');
});

test('an unknown picture name is a usage error', () => {
  const r = run('--check', 'moon');
  expect(r.code).toBe(2);
  expect(r.text).toContain('moon');
});

test('the committed pictures match art/pictures.json and its sources', () => {
  const repo = path.resolve(import.meta.dir, '..');
  const r = spawnSync('bun', [SCRIPT, '--check', 'all'], { cwd: repo, encoding: 'utf8' });
  expect([r.status, r.stderr]).toEqual([0, '']);
  const listed = Object.values(JSON.parse(fs.readFileSync(path.join(repo, 'art/pictures.json'), 'utf8'))).flatMap((p) => [p.out + '.png', p.out + '.svg']);
  const kept = ['docs/images/vivera', 'docs/images/sprites'].flatMap((dir) => fs.readdirSync(path.join(repo, dir)).map((name) => dir + '/' + name));
  expect(kept.sort()).toEqual(listed.sort());
});
