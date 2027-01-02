// scripts/lib/secret-patterns.mjs
//
// The rules of the secret gate (scripts/check-secrets.mjs), kept as data plus one
// pure function so the hook, the targeted-checks planner and the audit judge the
// same text the same way.
//
// TWO KINDS OF RULE.
//   hard      A credential: Telegram bot token, Anthropic, OpenAI, Google, live Stripe
//             or AWS key, GitHub or Slack token, a private key block with a body, a
//             password in a database URL, a secret-named assignment with a
//             real-looking value, and a private name from the
//             owner's local list (`names`, case-sensitive fixed strings; see
//             lib/private-names.mjs). No waiver clears one.
//   personal  Something that identifies the owner's machine or network: a
//             /home/<name>/ path of a user that is not a documented placeholder,
//             and a private-range IPv4 address outside test files. A comment
//             `secrets: allow <reason>` on the line or the line above clears one;
//             the reason is required (3 characters or more), otherwise the
//             waiver is a finding of its own (kind 'waiver').
//
// WHAT A FINDING IS. { line, rule, kind }. It never carries the matched text, so a
// report cannot leak what it reports.
//
// PLACEHOLDERS. A matched hard value that looks synthetic (FAKE, EXAMPLE,
// PLACEHOLDER, SYNTHETIC, 0123456789, XXXX, REDACTED, your-..., <...>, ${...}) is skipped: the
// repository's own redaction tests need fake credentials. A bare private key header
// without a body is skipped for the same reason.
//
// defer: regex rules only, no entropy score; add one when a real secret slips past review
// defer: secret-assignment is a heuristic and is not waivable; add a waiver for that one rule if a legitimate line is blocked in practice
// defer: PGP key blocks, Authorization: Bearer, private_key=, symbol-only passwords, uppercase /HOME/ and Windows drive-letter Users paths are not detected; add a rule when one shows up in review
// defer: a route such as /scim/v2/Users/<id> is read as a home path (waivable); add a route allowlist when a real route is blocked in practice
// defer: a word run of 65 or more characters next to a secret keyword is beyond the `\w{0,64}` cap and is not caught; raise the cap if such an identifier shows up in a real leak
// defer: JSON-escaped slashes (`\/home\/<name>`) are not detected; add an unescape pass when a recorded stream or fixture needs it
// defer: an ASIA key without a digit is not caught (the digit check keeps the word ASIAPACIFICSOUTHEAST from being a hard finding); add a letters-only ASIA check when a real key of that shape is seen
//
// maskHard() replaces what these rules match, for text that is kept instead of refused.
//
// Usage: import { scanText, maskHard, isTestPath } from './lib/secret-patterns.mjs'

import { markerFor } from './redact.mjs';

export const HOME_ALLOW = new Set([
  'u', 'x', 'user', 'username', 'you', 'example', 'name', 'me', 'someone', 'testuser', 'runner', 'vagrant', 'ubuntu', 'node', 'bun', 'Shared', 'Guest', '...',
]);

const PLACEHOLDER = /FAKE|EXAMPLE|PLACEHOLDER|SYNTHETIC|0123456789|XXXX|REDACTED|your[-_]|<[^>]+>|\$\{/i;
// A value that is an UPPER_SNAKE constant name (`T5_GREP_FAMILY_ROWS`) is an identifier, not a secret.
const CONSTANT_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const octets = (n) => `(?:\\.${OCTET}){${n}}`;
// RFC1918: 10/8, 172.16/12, 192.168/16. Not part of a longer dotted number on either side.
const PRIVATE_IP_SOURCE = `(?<![\\d.])(?:10${octets(3)}|192\\.168${octets(2)}|172\\.(?:1[6-9]|2\\d|3[01])${octets(2)})(?!\\d|\\.\\d)`;

// The owner's name after /home/, /Users/ or /run/media/. The root is matched anywhere, also behind a prefix (/data/home/<name>,
// /System/Volumes/Data/Users/<name>), because a prefix must not hide the owner. A trailing dot or dash is punctuation, not part of the name, and anything that cannot continue a name ends it
// (`*`, `|`, `!`, `<`, a JSON backslash, ...).
const HOME_PATH = /(?:\/home|\/Users|\/run\/media)\/(\.\.\.|[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?)(?![A-Za-z0-9_]|-[A-Za-z0-9_])/g;
// The word runs around the keyword are bounded: an unbounded `\w*` backtracks badly on a long run (measured: 3.5 s at
// 120 KB of 'tokenx' repeated), and skipping long lines instead would switch the rule off for minified JSON.
const SECRET_ASSIGNMENT = /\b\w{0,64}(?:token|secret|password|passwd|api[_-]?key)\w{0,64}["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{16,})/gi;
// The rest of a value that goes on after a sign such as `/` or `+`.
const ASSIGNMENT_TO_END = new RegExp(SECRET_ASSIGNMENT.source.replace(/\)$/, '[^\\s,;"\'`)}\\]]*)'), 'gi');
// Up to the last @ of the word, because a password may hold one; `host:5432/` is a port, not a password.
const DATABASE_URL = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb|redis|rediss|amqps?|sqlserver|mssql|clickhouse)(?:\+\w{1,16})?:\/\/[^\s:@/"'<>]{0,64}:(?!\d{1,5}\/)([^\s"'<>`]{1,256})@/gi;
const PEM_HEADER = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g;
// A key block that may have lost its END line: the header, a long line, then whole lines of base64.
const PEM_TO_END = new RegExp(`${PEM_HEADER.source}\\s*[A-Za-z0-9+/=]{40,}(?:\\r?\\n[A-Za-z0-9+/=]+(?=\\r?\\n|$))*`, 'g');
const BASE64_BODY = /[A-Za-z0-9+/=]{40,}/;
const WAIVER = /secrets:\s*allow(?=\s|$)(?:[ \t]+(\S.*))?/;

const mixed = (v) => /[A-Za-z]/.test(v) && /\d/.test(v);
// `$DB_PASS`, `{{db_pass}}`, `%DB_PASS%`, or a port with what follows it: not a password in a database URL.
const NOT_A_PASSWORD = /^(?:\$\w+|\$?\{+[^{}]*\}+|%\w+%)$|^\d{1,5}[,?]/;

// Each hard rule: id plus a global regex; `valueGroup` picks the part judged as a placeholder. `mask` is the
// regex for maskHard when it must reach further than the gate, `gate` a condition that only the gate asks.
export const HARD_RULES = [
  { id: 'telegram-bot-token', kind: 'hard', re: /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g },
  { id: 'anthropic-key', kind: 'hard', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: 'github-token', kind: 'hard', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { id: 'aws-access-key', kind: 'hard', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, accept: (v) => v.startsWith('AKIA') || /\d/.test(v) },
  { id: 'private-key-block', kind: 'hard', re: PEM_HEADER, mask: PEM_TO_END, multiline: true },
  { id: 'openai-key', kind: 'hard', re: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/g, gate: mixed },
  { id: 'google-api-key', kind: 'hard', re: /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g },
  { id: 'stripe-live-key', kind: 'hard', re: /\b[rs]k_live_[A-Za-z0-9]{16,}/g },
  { id: 'slack-token', kind: 'hard', re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, gate: mixed },
  { id: 'database-url-password', kind: 'hard', re: DATABASE_URL, valueGroup: 1, gate: (v) => v.length >= 8 && mixed(v) && !NOT_A_PASSWORD.test(v) },
  { id: 'secret-assignment', kind: 'hard', re: SECRET_ASSIGNMENT, mask: ASSIGNMENT_TO_END, valueGroup: 1, accept: (v) => mixed(v) && !CONSTANT_NAME.test(v) },
];

export const PERSONAL_RULES = [
  { id: 'home-path', kind: 'personal', re: HOME_PATH, allow: (m) => HOME_ALLOW.has(m[1]) },
  { id: 'private-ip', kind: 'personal', re: new RegExp(PRIVATE_IP_SOURCE, 'g'), skipTests: true },
];

/** True for test and spec files and for anything under a test directory. */
export function isTestPath(path) {
  return /(?:\.test\.|\.spec\.|(?:^|\/)(?:test|tests|__tests__)\/)/.test(path);
}

function* matches(re, line) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(line)) !== null) {
    yield m;
    if (m[0] === '') re.lastIndex++;
  }
}

const accepted = (value, rule) => !rule.accept || rule.accept(value);
const looksReal = (value, rule) => !PLACEHOLDER.test(value) && accepted(value, rule) && (!rule.gate || rule.gate(value));

/** `text` with each credential replaced, and the ids of the rules that matched. A value that only looks synthetic is replaced too. */
export function maskHard(text) {
  const masked = new Set();
  let out = text;
  for (const rule of HARD_RULES) {
    out = out.replace(rule.mask ?? rule.re, (all, group) => {
      const value = rule.valueGroup ? group : all;
      if (!accepted(value, rule)) return all;
      masked.add(rule.id);
      const at = all.lastIndexOf(value);
      return all.slice(0, at) + markerFor(rule.id) + all.slice(at + value.length);
    });
  }
  return { text: out, masked: [...masked] };
}

/**
 * Findings for `text`. `path` decides the test-file exemption of the address rule.
 * `startLine` numbers the first line (default 1). `lines`, an array of line numbers,
 * keeps only findings on those lines (added lines of a diff); the waiver lookup still
 * reads the line above, whether or not it is in `lines`. `names` is the private-name list
 * (one finding per line that holds any of them).
 */
export function scanText(text, { path = '', startLine = 1, lines = null, names = [] } = {}) {
  const all = text.split(/\r?\n/);
  const keep = lines ? new Set(lines) : null;
  const wanted = (n) => keep === null || keep.has(n);
  const out = [];
  const waiverAt = (i) => {
    for (const j of [i, i - 1]) {
      const m = j >= 0 && j < all.length ? WAIVER.exec(all[j]) : null;
      if (m && (m[1] ?? '').trim().length >= 3) return true;
    }
    return false;
  };

  for (let i = 0; i < all.length; i++) {
    const n = startLine + i;
    const line = all[i];
    if (wanted(n)) {
      for (const rule of HARD_RULES) {
        for (const m of matches(rule.re, line)) {
          if (rule.multiline) {
            const rest = line.slice(m.index + m[0].length);
            const next = all[i + 1] ?? '';
            if (!BASE64_BODY.test(rest) && !/^\s*[A-Za-z0-9+/=]{40,}\s*$/.test(next)) continue;
            out.push({ line: n, rule: rule.id, kind: 'hard' });
            continue;
          }
          const value = rule.valueGroup ? m[rule.valueGroup] : m[0];
          if (looksReal(value, rule)) out.push({ line: n, rule: rule.id, kind: 'hard' });
        }
      }
      if (names.some((name) => line.includes(name))) out.push({ line: n, rule: 'private-name', kind: 'hard' });
      let waived; // looked up at most once per line, not once per match
      for (const rule of PERSONAL_RULES) {
        if (rule.skipTests && isTestPath(path)) continue;
        for (const m of matches(rule.re, line)) {
          if (rule.allow?.(m)) continue;
          if (!(waived ??= waiverAt(i))) out.push({ line: n, rule: rule.id, kind: 'personal' });
        }
      }
      const w = WAIVER.exec(line);
      if (w && (w[1] ?? '').trim().length < 3) out.push({ line: n, rule: 'waiver-no-reason', kind: 'waiver' });
    }
  }
  return out.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}
