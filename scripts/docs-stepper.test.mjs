// scripts/docs-stepper.test.mjs
//
// The step-by-step walkthrough of the lifecycle diagram. The page lists steps
// as <li data-nodes="..."> inside <ol data-stepper="lifecycle">, and docs.js
// highlights those nodes in the inlined hero SVG. These tests pin the three
// contracts that can drift apart: the Mermaid source, the step list in the
// pages, and the element ids in the committed SVGs. The DOM wiring itself is
// checked by hand in a browser.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const MMD = 'docs/diagrams-src/lifecycle.mmd';
const EN = 'docs/guide/pipeline-execution-lifecycle.md';
const ID = 'apps/docs/content/id/pipeline-execution-lifecycle.md';
const SVGS = ['diagrams/lifecycle.svg', 'diagrams/lifecycle-dark.svg'];

// A node is defined where its id is followed by a shape opener; quoted labels
// are dropped first so text inside a label never counts as a definition.
function mmdNodes(text) {
  const ids = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/"[^"]*"/g, '""');
    if (/^\s*(flowchart|accTitle|accDescr)\b/.test(line)) continue;
    for (const m of line.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s*(?:\(\[|\[|\{\{|\{|\()/g)) ids.add(m[1]);
  }
  return [...ids];
}

function steps(text) {
  const block = text.match(/<ol data-stepper="lifecycle">([\s\S]*?)<\/ol>/);
  if (!block) return null;
  return [...block[1].matchAll(/<li data-nodes="([^"]*)">/g)].map((m) => m[1].trim().split(/\s+/));
}

function loadDocsJs() {
  const win = {};
  const doc = {
    readyState: 'complete',
    documentElement: { lang: 'en' },
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
    addEventListener: () => {},
  };
  new Function('window', 'document', read('apps/docs/assets/docs.js'))(win, doc);
  return win;
}

const nodes = mmdNodes(read(MMD));
const enSteps = steps(read(EN));

describe('lifecycle stepper source contract', () => {
  test('the Mermaid source defines the 35 lifecycle nodes', () => {
    expect(nodes.length).toBe(35);
    expect(nodes).toContain('Start');
    expect(nodes).toContain('Compact');
  });

  test('the EN page has a 9-step data-stepper list', () => {
    expect(enSteps).not.toBeNull();
    expect(enSteps.length).toBe(9);
  });

  test('every data-nodes id is a node of lifecycle.mmd', () => {
    const unknown = enSteps.flat().filter((id) => !nodes.includes(id));
    expect(unknown).toEqual([]);
  });

  test('every node of lifecycle.mmd appears in exactly one step', () => {
    const flat = enSteps.flat();
    const counts = nodes.map((id) => [id, flat.filter((x) => x === id).length]);
    expect(counts.filter(([, n]) => n !== 1)).toEqual([]);
  });

  for (const svg of SVGS) {
    test(`${svg} holds a flowchart-<id>- element for every step id`, () => {
      const text = read(svg);
      const missing = enSteps.flat().filter((id) => !new RegExp(`id="[^"]*flowchart-${id}-\\d+"`).test(text));
      expect(missing).toEqual([]);
    });
  }

  // Parity with the Indonesian twin: same ids, same order.
  test('the ID twin lists the same ids in the same order', () => {
    expect(steps(read(ID))).toEqual(enSteps);
  });
});

// The skill decides the light path by risk and gives Bounded no file count
// (VIVERA.md, Step 1), so the public pages must say the same.
describe('the public pages follow the light path of the skill', () => {
  const PAGES = [MMD, EN, ID, 'README.md', 'apps/docs/content/id/getting-started-introduction.md'];

  for (const rel of PAGES) {
    test(`${rel} gives Bounded no file count`, () => {
      expect(read(rel)).not.toMatch(/(fewer than|less than|under|kurang dari|<)\s*(2|two|dua)\s*(files?|berkas)/i);
    });
  }

  // Every edge as "From -label-> To", with the node shapes and their text dropped.
  const edges = read(MMD)
    .replace(/(\w+)(?:\(\[|\{\{|\[|\{)"[^"]*"(?:\]\)|\}\}|\]|\})/g, '$1')
    .split('\n')
    .map((line) => line.match(/^\s*(\w+) -(?:-|\.-)>(?:\|"?([^"|]*)"?\|)? (\w+)\s*$/))
    .filter(Boolean)
    .map(([, from, label, to]) => `${from} -${label ?? ''}-> ${to}`);

  test('the light path has exactly its own edges: one human gate, one end, one way out', () => {
    expect(edges.length).toBe(46);
    expect(edges.filter((e) => /Light|PathBounded/.test(e)).sort()).toEqual([
      'Classify -Bounded-> PathBounded',
      'LightCheck -No-> WritePlan',
      'LightCheck -Yes-> LightDesign',
      'LightDesign --> LightGate',
      'LightGate -Approved-> LightWork',
      'LightGate -Revisions-> LightDesign',
      'LightWork --> LightDone',
      'LightWork -No longer holds-> WritePlan',
      'PathBounded --> LightCheck',
    ]);
    expect(read(MMD).match(/PathBounded\["([^"]*)"\]/)[1]).not.toMatch(/\bfiles?\b/i);
  });

  test('both lifecycle pages have a light path step, and the README names a task without a sweep', () => {
    const light = ['LightDesign', 'LightGate', 'LightWork', 'LightDone'];
    expect(steps(read(EN))[1]).toEqual(light);
    expect(steps(read(ID))[1]).toEqual(light);
    expect(read('README.md')).toContain('A light task has no sweep');
    expect(read('README.md')).not.toContain('approval gate between each one');
  });
});

describe('stepTargets in docs.js', () => {
  const stepTargets = loadDocsJs().viveraDocs?.stepTargets;
  const svgIds = [...read(SVGS[0]).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);

  test('step 2 lights its three nodes and only the edges between them', () => {
    const got = stepTargets(svgIds, ['DesignReport', 'Brainstorm', 'Gate1']);
    expect([...got.on].sort()).toEqual([
      'my-svg-L_Brainstorm_Gate1_0',
      'my-svg-L_DesignReport_Brainstorm_0',
      'my-svg-L_Gate1_Brainstorm_0',
      'my-svg-flowchart-Brainstorm-11',
      'my-svg-flowchart-DesignReport-9',
      'my-svg-flowchart-Gate1-17',
    ]);
    // 35 nodes and 46 edges in the diagram, minus the six that are on.
    expect(got.off.length).toBe(75);
    expect(got.off).toContain('my-svg-L_PathArch_Brainstorm_0');
    expect(got.off).toContain('my-svg-flowchart-Start-0');
    expect(got.off).not.toContain('my-svg');
    expect(got.off).not.toContain('my-svg_flowchart-v2-pointEnd');
  });

  test('an edge with one end outside the step is off', () => {
    const got = stepTargets(svgIds, ['Start', 'Classify', 'PathSpike', 'PathBounded', 'PathArch']);
    expect([...got.on].sort()).toEqual([
      'my-svg-L_Classify_PathArch_0',
      'my-svg-L_Classify_PathBounded_0',
      'my-svg-L_Classify_PathSpike_0',
      'my-svg-L_Start_Classify_0',
      'my-svg-flowchart-Classify-1',
      'my-svg-flowchart-PathArch-7',
      'my-svg-flowchart-PathBounded-5',
      'my-svg-flowchart-PathSpike-3',
      'my-svg-flowchart-Start-0',
    ]);
    expect(got.off).toContain('my-svg-L_PathSpike_DesignReport_0');
    expect(got.off).toContain('my-svg-L_PathBounded_LightCheck_0');
  });

  test('unprefixed edge label keys are classified like edge paths', () => {
    const keys = ['my-svg-flowchart-Start-0', 'my-svg-flowchart-Classify-1', 'my-svg-flowchart-PathSpike-3',
      'L_Start_Classify_0', 'L_Classify_PathSpike_0'];
    expect(stepTargets(keys, ['Start', 'Classify'])).toEqual({
      on: ['my-svg-flowchart-Start-0', 'my-svg-flowchart-Classify-1', 'L_Start_Classify_0'],
      off: ['my-svg-flowchart-PathSpike-3', 'L_Classify_PathSpike_0'],
    });
  });
});

// A hand-made element tree with only the members the sanitizer touches, the
// same ones a parsed SVG element has in the browser. Bun has no DOM.
function el(localName, attrs = {}, children = []) {
  const node = {
    localName,
    parent: null,
    children,
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    removeAttribute(name) { node.attributes = node.attributes.filter((a) => a.name !== name); },
    remove() { node.parent.children = node.parent.children.filter((c) => c !== node); },
    querySelectorAll(sel) {
      if (sel !== '*') throw new Error(`fake supports only '*', got ${sel}`);
      const out = [];
      const walk = (n) => n.children.forEach((c) => { out.push(c); walk(c); });
      walk(node);
      return out;
    },
  };
  children.forEach((c) => { c.parent = node; });
  return node;
}

function names(node) {
  return [node.localName, ...node.children.flatMap(names)];
}

describe('stepScroll in docs.js', () => {
  const stepScroll = loadDocsJs().viveraDocs?.stepScroll;
  // The part of a phone screen above the caption bar.
  const view = { top: 0, bottom: 460, left: 16, right: 344 };
  const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
  const moved = (boxes, by) => boxes.map((b) => box(b.left - by.right, b.top - by.down, b.right - b.left, b.bottom - b.top));
  const inside = (b) => b.top >= view.top && b.bottom <= view.bottom && b.left >= view.left && b.right <= view.right;

  test('a step that already shows in full does not move', () => {
    expect(stepScroll([box(40, 10, 100, 80), box(60, 200, 120, 90)], view)).toEqual({ down: 0, right: 0 });
  });

  test('a step that fits ends up in full above the bar, also when only its last box was hidden', () => {
    const boxes = [box(200, 300, 118, 120), box(360, 480, 118, 100)];
    const by = stepScroll(boxes, view);
    // The group is 280 by 278 and the view 460 by 328: 90 px and 25 px are left on each side.
    expect(by).toEqual({ down: 210, right: 159 });
    expect(moved(boxes, by).every(inside)).toBe(true);
  });

  test('a step larger than the view starts at its top left box', () => {
    const boxes = [box(-100, -700, 118, 120), box(-90, -100, 400, 400)];
    const after = moved(boxes, stepScroll(boxes, view));
    expect(inside(after[0])).toBe(true);
    expect(after[0].top).toBeLessThan(20);
  });
});

describe('arrowStep in docs.js', () => {
  const arrowStep = loadDocsJs().viveraDocs?.arrowStep;
  const wide = { nodeType: 1, tagName: 'DIV', scrollWidth: 640, clientWidth: 328 };
  const full = { nodeType: 1, tagName: 'DIV', scrollWidth: 328, clientWidth: 328 };
  const button = { nodeType: 1, tagName: 'BUTTON' };

  test('the arrows are left to the browser while the diagram frame has focus and can pan', () => {
    expect(arrowStep({ key: 'ArrowRight', target: wide }, wide)).toBe(0);
    expect(arrowStep({ key: 'ArrowLeft', target: wide }, wide)).toBe(0);
  });

  test('the arrows change the step from a button, and from a frame that has nothing to pan', () => {
    expect(arrowStep({ key: 'ArrowRight', target: button }, wide)).toBe(1);
    expect(arrowStep({ key: 'ArrowLeft', target: button }, wide)).toBe(-1);
    expect(arrowStep({ key: 'ArrowRight', target: full }, full)).toBe(1);
  });

  test('other keys, a held modifier and a text field do nothing', () => {
    expect(arrowStep({ key: 'Enter', target: button }, wide)).toBe(0);
    expect(arrowStep({ key: 'ArrowRight', ctrlKey: true, target: button }, wide)).toBe(0);
    expect(arrowStep({ key: 'ArrowRight', target: { nodeType: 1, tagName: 'INPUT' } }, wide)).toBe(0);
  });
});

describe('sanitizeSvg in docs.js', () => {
  const sanitizeSvg = loadDocsJs().viveraDocs?.sanitizeSvg;

  test('sanitize drops scripts, on* handlers and javascript: links, keeps labels and safe links', () => {
    const label = el('foreignObject', { width: '40' }, [el('div', { class: 'labelBkg' })]);
    const inner = el('rect', { OnClick: 'alert(1)', class: 'basic' });
    const bad = el('a', { 'xlink:href': '  JavaScript:alert(1)' });
    const good = el('a', { href: 'https://example.com/' });
    const root = el('svg', { onload: 'alert(1)', id: 'my-svg' }, [
      el('style'),
      el('script', {}, []),
      el('g', { class: 'node' }, [inner, bad, good, label]),
    ]);

    sanitizeSvg(root);

    expect(names(root)).not.toContain('script');
    expect(root.attributes.map((a) => a.name)).toEqual(['id']);
    expect(inner.attributes.map((a) => a.name)).toEqual(['class']);
    expect(bad.attributes).toEqual([]);
    expect(good.attributes).toEqual([{ name: 'href', value: 'https://example.com/' }]);
    expect(names(root)).toContain('foreignObject');
    expect(names(root)).toContain('div');
    expect(names(root)).toContain('style');
  });
});
