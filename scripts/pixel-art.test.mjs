// scripts/pixel-art.test.mjs
//
// Drives scripts/pixel-art.mjs through its command line on small fixture drawings.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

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
function pngPixel(name, x, y) {
  const file = fs.readFileSync(path.join(root, name + '.png'));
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

test('a letter with a count is a run of that letter', () => {
  put('art/dot.px', '0 0|R*2G\n');
  expect(run().code).toBe(0);
  expect(pngPixel('out/dot', 3, 0)).toEqual([255, 0, 0, 255]);
  expect(pngPixel('out/dot', 4, 0)).toEqual([0, 255, 0, 255]);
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
])('refuses %s', (_, source, named) => {
  put('art/dot.px', source);
  const r = run();
  expect(r.code).toBe(1);
  expect(r.text).toContain('dot.px');
  expect(r.text).toContain(named);
  expect(fs.existsSync(path.join(root, 'out/dot.svg'))).toBe(false);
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
