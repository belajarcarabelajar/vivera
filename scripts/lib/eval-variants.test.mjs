import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkVariant, loadVariants, strayVariants } from './eval-variants.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const base = () => ({
  id: 'gate-x',
  behaviour: 'Stops at the gate.',
  prompt: 'Add a subtract function.',
  fixture: 'base',
  max_turns: 11,
  permission_mode: 'dontAsk',
  assertions: [{ type: 'fixture_unchanged' }],
});
const variant = (patch = {}) => ({ ...base(), id: 'gate-x--casual', variant_of: 'gate-x', prompt: 'pls add subtract', ...patch });

const twoTurn = () => ({
  id: 'two',
  fixture: 'base',
  max_turns: 12,
  permission_mode: 'dontAsk',
  assertions: [],
  turns: [
    { prompt: 'Add subtract.', assertions: [{ type: 'fixture_unchanged' }] },
    { prompt: '1. Approved.', assertions: [{ type: 'fixture_changed' }] },
  ],
});
const twoTurnVariant = () => {
  const v = { ...twoTurn(), id: 'two--id', variant_of: 'two' };
  v.turns = twoTurn().turns.map((t, i) => ({ ...t, prompt: i === 0 ? 'Tambah subtract.' : '1. Setuju.' }));
  return v;
};

describe('checkVariant', () => {
  test('a variant that rewords the prompt and behaviour has no problems', () => {
    expect(checkVariant(base(), variant({ behaviour: 'Casual wording.' }))).toEqual([]);
  });

  test('a multi-turn variant that rewords every turn prompt has no problems', () => {
    expect(checkVariant(twoTurn(), twoTurnVariant())).toEqual([]);
  });

  test('a changed key outside the wording names that key', () => {
    const problems = checkVariant(base(), variant({ max_turns: 20 }));
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain('max_turns');
  });

  test('a changed assertion names the assertions key', () => {
    const problems = checkVariant(base(), variant({ assertions: [{ type: 'fixture_changed' }] }));
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain('assertions');
  });

  test('an added key names that key', () => {
    const problems = checkVariant(base(), variant({ overlay: { 'a.md': 'x' } }));
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain('overlay');
  });

  test('a removed key names that key', () => {
    const v = variant();
    delete v.fixture;
    const problems = checkVariant(base(), v);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain('fixture');
  });

  test('a removed prompt is a problem, not a wording change', () => {
    const v = variant();
    delete v.prompt;
    expect(checkVariant(base(), v).join('\n')).toContain('prompt');
  });

  test('a variant with the base id is refused', () => {
    const problems = checkVariant(base(), variant({ id: 'gate-x' }));
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain('id');
  });

  test('a variant id without the base id and -- prefix is refused', () => {
    expect(checkVariant(base(), variant({ id: 'gate-x-casual' })).join('\n')).toContain('gate-x--');
    expect(checkVariant(base(), variant({ id: 'gate-x--' })).length).toBe(1);
  });

  test('variant_of naming another scenario is refused', () => {
    expect(checkVariant(base(), variant({ variant_of: 'gate-y' })).join('\n')).toContain('variant_of');
  });

  test('a different turn count is refused', () => {
    const v = twoTurnVariant();
    v.turns = v.turns.slice(0, 1);
    expect(checkVariant(twoTurn(), v).join('\n')).toContain('turns');
  });

  test('a changed turn assertion names the turn and key', () => {
    const v = twoTurnVariant();
    v.turns[1].assertions = [];
    const problems = checkVariant(twoTurn(), v);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain('turns[1].assertions');
  });

  test('a key added inside a turn names it', () => {
    const v = twoTurnVariant();
    v.turns[0].extra = true;
    expect(checkVariant(twoTurn(), v).join('\n')).toContain('turns[0].extra');
  });
});

describe('loadVariants', () => {
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  const setup = (variants) => {
    dir = mkdtempSync(path.join(tmpdir(), 'eval-variants-'));
    const scenarios = path.join(dir, 'scenarios');
    const variantsDir = path.join(dir, 'variants');
    mkdirSync(scenarios);
    mkdirSync(variantsDir);
    writeFileSync(path.join(scenarios, 'gate-x.json'), JSON.stringify(base()));
    writeFileSync(path.join(variantsDir, 'README.md'), 'not a variant');
    for (const [name, data] of Object.entries(variants)) {
      writeFileSync(path.join(variantsDir, name), typeof data === 'string' ? data : JSON.stringify(data));
    }
    return { scenarios, variantsDir };
  };

  test('a valid variant file has no problems and README.md is skipped', () => {
    const { scenarios, variantsDir } = setup({ 'gate-x--casual.json': variant() });
    expect(loadVariants(variantsDir, scenarios)).toEqual([{ file: 'gate-x--casual.json', problems: [] }]);
  });

  test('variant_of naming no scenario file is a problem', () => {
    const { scenarios, variantsDir } = setup({ 'gate-z--casual.json': variant({ id: 'gate-z--casual', variant_of: 'gate-z' }) });
    const [entry] = loadVariants(variantsDir, scenarios);
    expect(entry.problems.join('\n')).toContain('gate-z');
  });

  test('a variant without variant_of is a problem', () => {
    const v = variant();
    delete v.variant_of;
    const { scenarios, variantsDir } = setup({ 'gate-x--casual.json': v });
    expect(loadVariants(variantsDir, scenarios)[0].problems.join('\n')).toContain('variant_of');
  });

  test('a file that is not JSON is a problem', () => {
    const { scenarios, variantsDir } = setup({ 'broken.json': '{' });
    expect(loadVariants(variantsDir, scenarios)[0].problems.length).toBe(1);
  });

  test('a missing variants directory yields no entries', () => {
    const { scenarios } = setup({});
    expect(loadVariants(path.join(dir, 'absent'), scenarios)).toEqual([]);
  });
});

describe('evals/variants', () => {
  test('every checked-in variant differs from its base only in wording', () => {
    const found = loadVariants(path.join(ROOT, 'evals', 'variants'), path.join(ROOT, 'evals', 'scenarios'));
    expect(found.filter((v) => v.problems.length)).toEqual([]);
  });
});

describe('strayVariants', () => {
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  test('a scenario file carrying variant_of is a stray, so it would join every gate run', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'eval-strays-'));
    writeFileSync(path.join(dir, 'gate-x.json'), JSON.stringify(base()));
    writeFileSync(path.join(dir, 'gate-x--casual.json'), JSON.stringify(variant()));
    writeFileSync(path.join(dir, 'notes.md'), '"variant_of"');
    expect(strayVariants(dir)).toEqual(['gate-x--casual.json']);
  });

  test('evals/scenarios holds no variant', () => {
    expect(strayVariants(path.join(ROOT, 'evals', 'scenarios'))).toEqual([]);
  });
});
