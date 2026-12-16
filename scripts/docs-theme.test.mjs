// scripts/docs-theme.test.mjs
//
// The theme button of the docs. apps/docs/assets/theme.js runs inline in the
// head; the storage key and the attribute are shared with the Vivera site on
// the same origin. Bun has no DOM, so a stub page stands in for it.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LABELS = { 'data-to-light': 'Switch to the light theme', 'data-to-dark': 'Switch to the dark theme' };

function element(attrs = {}) {
  const listeners = {};
  return {
    attrs: { ...attrs },
    hidden: true,
    getAttribute(name) { return this.attrs[name] ?? null; },
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    fire(type) { (listeners[type] || []).forEach((fn) => fn({ type })); },
  };
}

function page({ saved, blocked = false, button = element(LABELS) } = {}) {
  const store = new Map(saved === undefined ? [] : [['bcb-tema', saved]]);
  const guard = () => { if (blocked) throw new Error('SecurityError'); };
  const storage = {
    getItem(key) { guard(); return store.get(key) ?? null; },
    setItem(key, value) { guard(); store.set(key, value); },
  };
  const html = element({ lang: 'en' });
  const doc = element();
  const events = [];
  Object.assign(doc, {
    documentElement: html,
    querySelector: (sel) => (sel === '.theme-toggle' ? button : null),
    dispatchEvent: (event) => { events.push(event.type); doc.fire(event.type); },
  });
  new Function('document', 'localStorage', read('apps/docs/assets/theme.js'))(doc, storage);
  return { store, html, doc, events, button };
}

describe('theme.js', () => {
  test('stays dark without a saved choice', () => {
    const p = page();
    p.doc.fire('DOMContentLoaded');
    expect(p.html.getAttribute('data-tema')).toBeNull();
    expect(p.button.hidden).toBe(false);
    expect(p.button.getAttribute('aria-label')).toBe('Switch to the light theme');
  });

  test('restores the light theme before the page is parsed', () => {
    const p = page({ saved: 'terang' });
    expect(p.html.getAttribute('data-tema')).toBe('terang');
    expect(p.button.hidden).toBe(true);
    p.doc.fire('DOMContentLoaded');
    expect(p.button.getAttribute('aria-label')).toBe('Switch to the dark theme');
  });

  test('a click switches, saves, relabels, and announces the change each time', () => {
    const p = page();
    p.doc.fire('DOMContentLoaded');
    p.button.fire('click');
    expect([p.html.getAttribute('data-tema'), p.store.get('bcb-tema'), p.button.getAttribute('aria-label')]).toEqual(['terang', 'terang', 'Switch to the dark theme']);
    p.button.fire('click');
    expect([p.html.getAttribute('data-tema'), p.store.get('bcb-tema'), p.button.getAttribute('aria-label')]).toEqual([null, 'gelap', 'Switch to the light theme']);
    expect(p.events).toEqual(['vivera-theme', 'vivera-theme']);
  });

  test('blocked storage still lets the button switch the theme', () => {
    const p = page({ blocked: true });
    p.doc.fire('DOMContentLoaded');
    p.button.fire('click');
    expect(p.html.getAttribute('data-tema')).toBe('terang');
    expect(p.events).toEqual(['vivera-theme']);
  });

  test('a page without the button loads without an error', () => {
    expect(() => page({ button: null }).doc.fire('DOMContentLoaded')).not.toThrow();
  });
});

describe('dark diagram source in docs.js', () => {
  function docs(tema) {
    const source = element({ media: 'all', 'data-theme-source': 'dark' });
    const html = element(tema ? { lang: 'en', 'data-tema': tema } : { lang: 'en' });
    const doc = element();
    Object.assign(doc, {
      readyState: 'complete',
      documentElement: html,
      querySelectorAll: (sel) => (sel === 'source[data-theme-source="dark"]' ? [source] : []),
      querySelector: () => null,
      getElementById: () => null,
    });
    new Function('window', 'document', read('apps/docs/assets/docs.js'))({}, doc);
    return { source, html, doc };
  }

  test('is used in the dark theme and switched off in the light one', () => {
    expect(docs().source.getAttribute('media')).toBe('all');
    expect(docs('terang').source.getAttribute('media')).toBe('not all');
  });

  test('follows a theme change', () => {
    const d = docs();
    d.html.setAttribute('data-tema', 'terang');
    d.doc.fire('vivera-theme');
    expect(d.source.getAttribute('media')).toBe('not all');
    d.html.removeAttribute('data-tema');
    d.doc.fire('vivera-theme');
    expect(d.source.getAttribute('media')).toBe('all');
  });

  test('the stepper takes the light file while currentSrc still names the dark one', () => {
    const source = element({ media: 'not all', srcset: '/dark.svg' });
    const picture = { querySelectorAll: () => [source] };
    const win = { matchMedia: (query) => ({ matches: query === 'all' }) };
    const doc = Object.assign(element(), {
      readyState: 'complete',
      baseURI: 'https://example.com/docs/',
      documentElement: element(),
      querySelectorAll: () => [],
      querySelector: () => null,
      getElementById: () => null,
    });
    new Function('window', 'document', read('apps/docs/assets/docs.js'))(win, doc);
    const img = { currentSrc: 'https://example.com/dark.svg', src: 'https://example.com/light.svg' };
    expect(win.viveraDocs.heroSrc(picture, img)).toBe('https://example.com/light.svg');
    source.setAttribute('media', 'all');
    expect(win.viveraDocs.heroSrc(picture, img)).toBe('https://example.com/dark.svg');
  });

  test('a theme change makes the stepper fetch the diagram of the new theme', () => {
    const node = () => Object.assign(element(), {
      classList: { add() {}, remove() {} },
      appendChild: (c) => c,
      querySelectorAll: () => [],
    });
    const dark = 'https://example.com/docs/generated/lifecycle-dark.svg';
    const light = 'https://example.com/docs/generated/lifecycle.svg';
    const source = element({ media: 'all', 'data-theme-source': 'dark', srcset: dark });
    const picture = { querySelectorAll: () => [source] };
    const img = { currentSrc: dark, src: light, closest: () => picture };
    const article = { querySelectorAll: (sel) => (sel === 'img' ? [img] : []) };
    const list = Object.assign(node(), {
      attrs: { 'data-stepper': 'lifecycle' },
      closest: () => article,
      querySelectorAll: (sel) => (sel === 'li[data-nodes]' ? [element({ 'data-nodes': 'Start' })] : []),
    });
    const html = element();
    const doc = Object.assign(element(), {
      readyState: 'complete',
      baseURI: 'https://example.com/docs/',
      documentElement: html,
      createElement: node,
      querySelectorAll: (sel) => ({ 'source[data-theme-source="dark"]': [source], 'article.doc ol[data-stepper]': [list] })[sel] || [],
      querySelector: () => null,
      getElementById: () => null,
    });
    const fetched = [];
    const fetchStub = (url) => { fetched.push(url); return new Promise(() => {}); };
    const win = { matchMedia: (query) => ({ matches: query === 'all' }) };
    new Function('window', 'document', 'fetch', read('apps/docs/assets/docs.js'))(win, doc, fetchStub);
    expect(fetched).toEqual([dark]);
    html.setAttribute('data-tema', 'terang');
    doc.fire('vivera-theme');
    expect(fetched).toEqual([dark, light]);
  });

  test('the sources are switched before the stepper reads them again', () => {
    const js = read('apps/docs/assets/docs.js');
    const init = js.slice(js.indexOf('function init()'));
    expect(init.indexOf('setupThemeSources()')).toBeGreaterThan(-1);
    expect(init.indexOf('setupThemeSources()')).toBeLessThan(init.indexOf('setupSteppers()'));
    expect(js).toContain("document.addEventListener('vivera-theme', load);");
  });
});

test('the theme button keeps the 44px target and stays hidden without scripting', () => {
  const css = read('apps/docs/assets/site.css');
  const rule = css.slice(css.indexOf('\n.theme-toggle {'), css.indexOf('}', css.indexOf('\n.theme-toggle {')));
  expect(rule).toContain('min-width: var(--tap);');
  expect(rule).toContain('min-height: var(--tap);');
  expect(css).toMatch(/\[hidden\] \{\s*display: none !important;/);
});
