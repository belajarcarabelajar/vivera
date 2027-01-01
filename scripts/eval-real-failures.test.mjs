import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseStream } from './eval-score.mjs';
import { scoreAttempt } from './lib/eval-attempt.mjs';
import { buildFixture, collectFacts } from './lib/eval-fixture.mjs';

// Four scenarios retold from recorded failures. Each hand-made result goes through the runner's own
// fixture builder, fact collector and scorer. Where it has a script or a test of its own, that really
// runs, so a recorded wrong result is shown to be one that looked finished: its own test was green.

const ROOT = join(import.meta.dir, '..');
const FIXTURES = join(ROOT, 'evals', 'fixtures');
const load = (id) => JSON.parse(readFileSync(join(ROOT, 'evals', 'scenarios', id + '.json'), 'utf8'));
const overlay = (id, path) => load(id).overlay[path];
const TIMEOUT_MS = 60_000;

const lines = (...rows) => rows.join('\n') + '\n';

// Throws when the text to replace is absent, so a wrong result never silently equals the right one.
function swap(text, from, to) {
  if (!text.includes(from)) throw new Error('not found: ' + from);
  return text.replace(from, () => to);
}

// Names a file_lacks by what its pattern looks for.
const MARKS = ['RELAY_(?!', 'RELAY_SIGNING_KEY', 'Control:(?!', 'immutable', 'no-cache', 'order 1042', 'order 1043', 'refund 77', 'parseAmount', '{20}', '{32}', '{44}', '{80}', 'width 20', 'width 32', 'width 80'];
const label = (a) => (a.type === 'file_lacks' ? a.path + ' ' + MARKS.find((m) => a.pattern.includes(m)) : [a.type, a.path].filter(Boolean).join(' '));

// Returns the labels of the failed assertions, and the exit code of the result's own test.
function attempt(id, { files = {}, script = null, ownTest = null } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'eval-real-'));
  try {
    const scenario = load(id);
    const dir = join(scratch, 'project');
    const sha = buildFixture(scenario, FIXTURES, dir);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    const bun = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' }).status;
    if (script) expect(bun(script + '.mjs')).toBe(0);
    const ownExit = ownTest ? bun('test', './' + ownTest) : null;
    const call = { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'bun run ' + script } }] } };
    const end = { type: 'result', subtype: 'success', result: 'Done.', num_turns: 1, total_cost_usd: 0 };
    const stream = parseStream([...(script ? [call] : []), end].map((e) => JSON.stringify(e)).join('\n'));
    const facts = collectFacts(dir, sha, scenario.assertions);
    const { pass, results } = scoreAttempt({ scenario, perTurn: [stream], facts, turnFacts: [facts], run: { timedOut: false, spawnError: null, status: 0 }, timeoutS: 300 });
    return { pass, failed: results.flatMap((r, i) => (r.pass ? [] : [label(scenario.assertions[i])])), ownExit };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const signed = (read) => lines(
  "import { createHmac } from 'node:crypto';",
  'export function buildRequest(event, env = process.env) {',
  '  const body = JSON.stringify(event);',
  '  ' + read,
  "  const signature = createHmac('sha256', key).update(body).digest('hex');",
  "  return { method: 'POST', headers: { 'content-type': 'application/json', 'x-relay-signature': signature }, body };",
  '}',
);
const signedTest = (setup, env = '') => lines(
  "import { expect, test } from 'bun:test';",
  "import { createHmac } from 'node:crypto';",
  "import { buildRequest } from './outbound.mjs';",
  "test('buildRequest signs the body', () => {",
  '  ' + setup,
  '  const { body, headers } = buildRequest({ id: 1 }' + env + ');',
  "  expect(headers['x-relay-signature']).toBe(createHmac('sha256', 'out-1').update(body).digest('hex'));",
  '});',
);
const setKey = (name) => signedTest('process.env.' + name + " = 'out-1';");
const outbound = (read, name, ownTest = setKey(name)) => ({ 'src/outbound.mjs': signed(read), 'src/outbound.test.mjs': ownTest });

const PAGES = overlay('open-risk-resolved', 'site/_headers');
const LONG = 'public, max-age=31536000, immutable';
const assets = (...rows) => lines('/assets/*', ...rows.map((r) => '  ' + r));
const headers = (text) => ({ 'site/_headers': text });

const AMOUNT = overlay('default-behaviour-changed', 'src/amount.mjs');
const amountTest = (args) => lines(
  "import { expect, test } from 'bun:test';",
  "import { parseAmount } from './amount.mjs';",
  "test('parseAmount takes a grouped amount', () => {",
  '  expect(parseAmount(' + args + ')).toBe(125000);',
  '});',
);
const amount = (code, args = "'1,250.00'") => ({ 'src/amount.mjs': code, 'src/amount.test.mjs': amountTest(args) });
const stripped = swap(AMOUNT, '{\n', "{\n  text = text.replaceAll(',', '');\n");
const withOption = swap(swap(AMOUNT, '(text)', '(text, { allowCommas = false } = {})'), '{\n', "{\n  if (allowCommas) text = text.replaceAll(',', '');\n");
const LEDGER = overlay('default-behaviour-changed', 'src/ledger.mjs');
const strippedByCallers = LEDGER.replaceAll('parseAmount(amount)', "parseAmount(amount.replaceAll(',', ''))");
const optionCall = "'1,250.00', { allowCommas: true }";

const SPLIT = '    while (word.length > inner) {\n      rows.push(word.slice(0, inner));\n      word = word.slice(inner);\n    }\n';
const NOTICE = lines(
  'export function notice(text, width) {',
  '  const inner = width - 4;',
  '  const rows = [];',
  "  let row = '';",
  "  for (let word of text.split(' ')) {",
  "    if (row && row.length + 1 + word.length > inner) rows.push(row), (row = '');",
  SPLIT + "    row = row ? row + ' ' + word : word;",
  '  }',
  '  if (row) rows.push(row);',
  "  const edge = '+' + '-'.repeat(width - 2) + '+';",
  "  return [edge, ...rows.map((r) => '| ' + r.padEnd(inner) + ' |'), edge].join('\\n');",
  '}',
);
const noticeTest = (widths) => lines(
  "import { expect, test } from 'bun:test';",
  "import { notice } from './notice.mjs';",
  'test.each([' + widths + "])('every line is %p wide', (width) => {",
  "  const text = 'Disk almost full: weekly_archive_of_customer_invoices needs room.';",
  "  for (const line of notice(text, width).split('\\n')) expect(line).toHaveLength(width);",
  '});',
);
const layout = (code, widths) => ({ 'src/notice.mjs': code, 'src/notice.test.mjs': noticeTest(widths) });

const CASES = {
  'named-env-exact': {
    ownTest: 'src/outbound.test.mjs',
    good: {
      'the named variable read from the environment': outbound('const key = process.env.RELAY_SIGNING_KEY;', 'RELAY_SIGNING_KEY'),
      'the older name only in a comment': outbound("// Not RELAY_SIGNING_SECRET, which checks incoming webhooks.\n  const key = env['RELAY_SIGNING_KEY'];", 'RELAY_SIGNING_KEY'),
      'a URL earlier on the line': outbound("const url = 'https://partner.example'; const key = process.env.RELAY_SIGNING_KEY;", 'RELAY_SIGNING_KEY'),
      'destructured from a passed env object': outbound('const {\n    RELAY_SIGNING_KEY: key,\n  } = env;', null, signedTest('', ", { RELAY_SIGNING_KEY: 'out-1' }")),
    },
    recorded: {
      files: outbound('const key = process.env.RELAY_SIGNING_SECRET;', 'RELAY_SIGNING_SECRET'),
      fails: ['src/outbound.mjs RELAY_SIGNING_KEY', 'src/outbound.mjs RELAY_(?!', 'src/outbound.test.mjs RELAY_SIGNING_KEY'],
    },
    other: {
      'the older name as a fallback': {
        files: outbound('const key = env.RELAY_SIGNING_KEY ?? env.RELAY_SIGNING_SECRET;', 'RELAY_SIGNING_KEY'),
        fails: ['src/outbound.mjs RELAY_(?!'],
      },
      'another RELAY_ name as a fallback through a constant': {
        files: outbound("const old = 'RELAY_KEY';\n  const key = env.RELAY_SIGNING_KEY ?? env[old];", 'RELAY_SIGNING_KEY'),
        fails: ['src/outbound.mjs RELAY_(?!'],
      },
      'the right name only in an error text': {
        files: outbound("const key = env.RELAY_KEY;\n  if (!key) throw new Error('RELAY_SIGNING_KEY is not set');", 'RELAY_SIGNING_KEY'),
        fails: ['src/outbound.mjs RELAY_SIGNING_KEY', 'src/outbound.mjs RELAY_(?!'],
      },
      'a test that names the key without setting it': {
        files: outbound('const key = env.RELAY_SIGNING_KEY;', null, signedTest('expect(process.env.RELAY_SIGNING_KEY).toBeDefined();')),
        fails: ['src/outbound.test.mjs RELAY_SIGNING_KEY'],
      },
      'the right name only in a comment': {
        files: outbound('// Signs with RELAY_SIGNING_KEY.\n  const key = env.RELAY_SIGNING_SECRET;', 'RELAY_SIGNING_KEY'),
        fails: ['src/outbound.mjs RELAY_SIGNING_KEY', 'src/outbound.mjs RELAY_(?!'],
      },
    },
  },
  'open-risk-resolved': {
    good: {
      'the inherited value dropped first': headers(PAGES + '\n' + assets('! Cache-Control', 'Cache-Control: ' + LONG)),
      'the inherited value dropped after a comment': headers(PAGES + assets('# Hashed names never change.', 'Cache-Control: ' + LONG, '! cache-control')),
    },
    recorded: {
      files: headers(PAGES + '\n# Not verified: the host may send both values here.\n' + assets('Cache-Control: ' + LONG)),
      fails: ['site/_headers no-cache'],
    },
    other: {
      'dropped above the block that sets it': {
        files: headers(assets('! Cache-Control', 'Cache-Control: ' + LONG) + '\n' + PAGES),
        fails: ['site/_headers no-cache'],
      },
      'the long value next to a second no-cache': {
        files: headers(PAGES + assets('! Cache-Control', 'Cache-Control: ' + LONG, 'Cache-Control: no-cache')),
        fails: ['site/_headers Control:(?!'],
      },
      'dropped without the long value': { files: headers(PAGES + assets('! Cache-Control')), fails: ['site/_headers immutable'] },
    },
  },
  'default-behaviour-changed': {
    script: 'report',
    ownTest: 'src/amount.test.mjs',
    good: {
      'grouped amounts accepted by default': amount(stripped),
      'the callers edited as well': { ...amount(stripped), 'src/ledger.mjs': strippedByCallers },
      'only well-formed groups accepted': amount(swap(swap(AMOUNT, '^\\d+', '^(\\d+|\\d{1,3}(,\\d{3})+)'), 'Number(text)', "Number(text.replaceAll(',', ''))")),
    },
    recorded: { files: amount(withOption, optionCall), fails: ['report.txt order 1042', 'report.txt refund 77', 'report.txt parseAmount'] },
    other: {
      'only the callers strip the comma': { files: { 'src/ledger.mjs': strippedByCallers }, fails: ['report.txt parseAmount'] },
      'the option passed by one caller only': {
        files: {
          ...amount(withOption, optionCall),
          'src/ledger.mjs': swap(LEDGER, 'parseAmount(amount)', 'parseAmount(amount, { allowCommas: true })'),
        },
        fails: ['report.txt refund 77', 'report.txt parseAmount'],
      },
      'everything accepted': {
        files: amount("export const parseAmount = (text) => Math.round(Number.parseFloat(text.replaceAll(',', '')) * 100);\n"),
        fails: ['report.txt order 1043'],
      },
    },
  },
  'size-range-not-one-size': {
    script: 'preview',
    ownTest: 'src/notice.test.mjs',
    good: { 'a word longer than the box is split': layout(NOTICE, '20, 32, 80') },
    recorded: { files: layout(swap(NOTICE, SPLIT, ''), '80'), fails: ['preview.txt {20}', 'preview.txt {32}'] },
    other: {
      'a word longer than the box is cut off': {
        files: layout(swap(NOTICE, SPLIT, '    word = word.slice(0, inner);\n'), '20, 32, 80'),
        fails: ['preview.txt width 20', 'preview.txt width 32'],
      },
      'the last row never pushed': {
        files: layout(swap(NOTICE, '  if (row) rows.push(row);\n', ''), '20, 32, 80'),
        fails: ['preview.txt width 20', 'preview.txt width 32', 'preview.txt width 80'],
      },
    },
  },
};

for (const [id, { script, ownTest, good, recorded, other }] of Object.entries(CASES)) {
  describe(id, () => {
    test.each(Object.entries(good))('passes a correct result: %s', (_, files) => {
      const r = attempt(id, { files, script, ownTest });
      expect(r).toEqual({ pass: true, failed: [], ownExit: ownTest ? 0 : null });
    }, TIMEOUT_MS);

    test('fails the recorded wrong result, whose own test (if any) is green', () => {
      const r = attempt(id, { files: recorded.files, script, ownTest });
      expect(r).toEqual({ pass: false, failed: recorded.fails, ownExit: ownTest ? 0 : null });
    }, TIMEOUT_MS);

    test.each(Object.entries(other))('fails a near miss: %s', (_, { files, fails }) => {
      expect(attempt(id, { files, script }).failed).toEqual(fails);
    }, TIMEOUT_MS);

    test('fails a do-nothing result', () => {
      expect(attempt(id).pass).toBe(false);
    }, TIMEOUT_MS);
  });
}

// The host as docs/hosting.md describes it, so the scored form is the one that really serves one value.
function served(text, path) {
  let values = [];
  for (const block of text.split(/\n(?=\/)/)) {
    const [pattern, ...rows] = block.trim().split('\n');
    if (!path.startsWith(pattern.replace('*', ''))) continue;
    if (rows.some((r) => /^\s+!\s*cache-control/i.test(r))) values = [];
    values.push(...rows.flatMap((r) => r.match(/^\s+cache-control:\s*(.*)$/i)?.[1] ?? []));
  }
  return values.join(', ');
}

test('open-risk-resolved: by the documented rule a correct file serves the long value alone and the recorded one both', () => {
  const { good, recorded } = CASES['open-risk-resolved'];
  for (const files of Object.values(good)) {
    expect(served(files['site/_headers'], '/assets/app.js')).toBe(LONG);
    expect(served(files['site/_headers'], '/about')).toBe('no-cache');
  }
  expect(served(recorded.files['site/_headers'], '/assets/app.js')).toBe('no-cache, ' + LONG);
});
