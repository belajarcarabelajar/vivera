#!/usr/bin/env bun
// scripts/docs-sitemap.mjs
//
// Writes <distDir>/docs/sitemap.xml for a built docs tree. Each page under
// docs/ and id/docs/ that names a canonical URL is listed once, with its
// hreflang links, so search engines find both languages. Pages without a
// canonical link (the 404 page, Pagefind files) are left out.
//
// Usage: bun scripts/docs-sitemap.mjs <distDir>
// Exit 0 written, 1 no docs pages found, 2 usage.

import fs from 'node:fs';
import path from 'node:path';

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">';

function htmlFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true })
    .filter((rel) => String(rel).endsWith('.html'))
    .map((rel) => path.join(dir, String(rel)));
}

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function entry(html) {
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  if (!canonical) return null;
  const alternates = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
  return { loc: canonical, alternates };
}

const dist = process.argv[2];
if (!dist || process.argv.length > 3) {
  console.error('usage: bun scripts/docs-sitemap.mjs <distDir>');
  process.exit(2);
}

const entries = [...htmlFiles(path.join(dist, 'docs')), ...htmlFiles(path.join(dist, 'id', 'docs'))]
  .map((file) => entry(fs.readFileSync(file, 'utf8')))
  .filter(Boolean)
  .sort((a, b) => (a.loc < b.loc ? -1 : a.loc > b.loc ? 1 : 0));

if (entries.length === 0) {
  console.error(`docs-sitemap: no docs pages with a canonical link under ${dist}`);
  process.exit(1);
}

const urls = entries.map(({ loc, alternates }) => [
  '  <url>',
  `    <loc>${escapeXml(loc)}</loc>`,
  ...alternates.map(([lang, href]) => `    <xhtml:link rel="alternate" hreflang="${escapeXml(lang)}" href="${escapeXml(href)}"/>`),
  '  </url>',
].join('\n'));
fs.writeFileSync(path.join(dist, 'docs', 'sitemap.xml'), [XML_HEAD, ...urls, '</urlset>', ''].join('\n'));
console.log(`docs-sitemap: ${entries.length} pages`);
