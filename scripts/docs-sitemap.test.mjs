// scripts/docs-sitemap.test.mjs
//
// scripts/docs-sitemap.mjs writes docs/sitemap.xml into a built docs tree from
// the canonical and hreflang links of its pages.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(import.meta.dir, 'docs-sitemap.mjs');
const O = 'https://vivera.belajarcarabelajar.com';
let dist;

afterEach(() => fs.rmSync(dist, { recursive: true, force: true }));

function page(rel, head) {
  const file = path.join(dist, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `<!DOCTYPE html><html><head>${head}</head><body></body></html>`);
}

function pair(enPath, idPath, self) {
  return [
    `<link rel="canonical" href="${O}${self}">`,
    `<link rel="alternate" hreflang="en" href="${O}${enPath}">`,
    `<link rel="alternate" hreflang="id" href="${O}${idPath}">`,
    `<link rel="alternate" hreflang="x-default" href="${O}${enPath}">`,
  ].join('');
}

const run = () => Bun.spawnSync(['bun', SCRIPT, dist], { stdout: 'pipe', stderr: 'pipe' });

test('lists every canonical page once with its language twins, and skips pages without one', () => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-sitemap-'));
  page('docs/index.html', pair('/docs/', '/id/docs/', '/docs/'));
  page('docs/tooling/zeta/index.html', pair('/docs/tooling/zeta/', '/id/docs/tooling/zeta/', '/docs/tooling/zeta/'));
  page('id/docs/index.html', pair('/docs/', '/id/docs/', '/id/docs/'));
  page('404.html', '<meta name="robots" content="noindex">');
  page('docs/pagefind/index.html', '');
  const r = run();
  expect(r.exitCode).toBe(0);
  const xml = fs.readFileSync(path.join(dist, 'docs', 'sitemap.xml'), 'utf8');
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  expect(urls).toEqual([`${O}/docs/`, `${O}/docs/tooling/zeta/`, `${O}/id/docs/`]);
  expect(xml).toStartWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">');
  const first = xml.slice(xml.indexOf('<url>'), xml.indexOf('</url>'));
  expect(first).toContain(`<xhtml:link rel="alternate" hreflang="id" href="${O}/id/docs/"/>`);
  expect(first).toContain(`<xhtml:link rel="alternate" hreflang="x-default" href="${O}/docs/"/>`);
  expect(new TextDecoder().decode(r.stdout)).toContain('docs-sitemap: 3 pages');
});

test('a tree without docs pages is an error, so a wrong path cannot write an empty sitemap', () => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-sitemap-'));
  const r = run();
  expect(r.exitCode).toBe(1);
  expect(fs.existsSync(path.join(dist, 'docs', 'sitemap.xml'))).toBe(false);
});
