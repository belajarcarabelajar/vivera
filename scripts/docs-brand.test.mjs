// scripts/docs-brand.test.mjs
//
// The docs wear the look of the belajarcarabelajar site: a pinned palette in
// apps/docs/assets/site.css, dark by default, and Space Grotesk for headings.
// The values are a hand-kept copy, so these tests pin them and their contrast.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const css = fs.readFileSync(path.join(ROOT, 'apps/docs/assets/site.css'), 'utf8');
const FONT = 'apps/docs/static/fonts/space-grotesk-v1.woff2';
const LICENSE = 'apps/docs/static/fonts/OFL-space-grotesk.txt';

const PALETTE = {
  dark: { bg: '#060607', fg: '#d6d6da', heading: '#ffffff', muted: '#a3a3a3', surface: '#111113', current: '#2a2a2e', border: '#2a2a2e', link: '#fec700', focus: '#fec700' },
  light: { bg: '#f6f6f3', fg: '#1d1d21', heading: '#000000', muted: '#55555e', surface: '#ffffff', current: '#eeeee8', border: '#d6d6dc', link: '#8a5800', focus: '#8a5800' },
};

function block(selector) {
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? '' : css.slice(at, css.indexOf('\n}', at));
}

function colors(selector) {
  return Object.fromEntries([...block(selector).matchAll(/--([a-z]+):\s*(#[0-9a-fA-F]{6});/g)].map((m) => [m[1], m[2].toLowerCase()]));
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const themes = { dark: colors(':root'), light: colors('html[data-tema="terang"]') };

describe('palette', () => {
  for (const name of ['dark', 'light']) {
    test(`${name} values are the brand values`, () => {
      expect(themes[name]).toEqual(PALETTE[name]);
      const selector = name === 'dark' ? ':root' : 'html[data-tema="terang"]';
      expect(block(selector)).toContain(`color-scheme: ${name};`);
    });

    test(`${name} text reaches 4.5:1 and the focus ring 3:1 on every background it sits on`, () => {
      const t = themes[name];
      const low = [];
      for (const on of ['bg', 'surface', 'current']) {
        for (const fg of ['fg', 'heading', 'muted', 'link']) {
          // The current-page background carries body text and the copy button label only.
          if (on === 'current' && fg !== 'fg') continue;
          const ratio = contrast(t[fg] ?? '#000000', t[on] ?? '#000000');
          if (ratio < 4.5) low.push(`${fg} on ${on}: ${ratio.toFixed(2)}`);
        }
        const ring = contrast(t.focus ?? '#000000', t[on] ?? '#000000');
        if (ring < 3) low.push(`focus on ${on}: ${ring.toFixed(2)}`);
      }
      expect(low).toEqual([]);
    });
  }

  test('no rule follows the device theme', () => {
    expect(css).not.toContain('prefers-color-scheme');
  });
});

test('the README, the sprites page and their translations show the drawn pictures, each under 300 KB', () => {
  const pictures = {
    'docs/images/vivera/farm.svg': ['README.md', 'apps/docs/content/id/getting-started-introduction.md'],
    'docs/images/sprites/crew.svg': ['docs/guide/reference-harvest-sprites.md', 'apps/docs/content/id/reference-harvest-sprites.md'],
  };
  for (const [picture, pages] of Object.entries(pictures)) {
    expect(fs.statSync(path.join(ROOT, picture)).size).toBeLessThan(300 * 1024);
    for (const page of pages) expect(fs.readFileSync(path.join(ROOT, page), 'utf8')).toContain(`${picture}"`);
  }
});

test('the old mascot and crew pictures are gone', () => {
  for (const old of ['vivera.jpg', 'harvest-sprites-crew.png', 'harvest-sprites-crew.svg']) {
    expect(fs.existsSync(path.join(ROOT, 'docs/images', old))).toBe(false);
  }
});

describe('heading font', () => {
  test('only the brand and the article headings use it', () => {
    const users = [...css.matchAll(/([^{}]+)\{[^{}]*font-family:\s*var\(--font-heading\)/g)].map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim());
    expect(users).toEqual(['.site-header .brand', '.doc h1, .doc h2, .doc h3, .doc h4, .doc h5, .doc h6']);
    expect(block(':root')).toMatch(/--font-heading: "Space Grotesk", var\(--font-text\);/);
  });

  test('it is served from the docs with swap', () => {
    const face = css.match(/@font-face \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(face).toContain('url("/docs/fonts/space-grotesk-v1.woff2") format("woff2")');
    expect(face).toContain('font-display: swap;');
  });

  test('the font file is a WOFF2 and its license and notice ship with it', () => {
    expect(fs.existsSync(path.join(ROOT, FONT))).toBe(true);
    expect(fs.readFileSync(path.join(ROOT, FONT)).subarray(0, 4).toString('latin1')).toBe('wOF2');
    expect(fs.readFileSync(path.join(ROOT, LICENSE), 'utf8')).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(fs.readFileSync(path.join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8')).toContain('## Space Grotesk');
  });
});
