#!/usr/bin/env bun
// .claude/hooks/require-exit-code.mjs
//
// Stop hook that the vivera skill registers in its frontmatter. Two checks, one block at most:
//
// 1. Pass claim: a final message that claims something passes must name an exit code ("Every passing
//    claim names its evidence" in vivera-rules). Rule text alone did not hold: evidence-exit-code-cited
//    failed 2 of 2 runs after the rule spelled out the words "exit 0", with pass counts and no exit code
//    in the final message.
// 2. Request check: a message that claims the work is done, in a session that edited files and never
//    loaded vivera-ship, is sent back once per session with the check that skill holds: find each item
//    of the request in the diff or in a command output. vivera-ship was loaded in 0 of 30 Haiku and
//    3 of 5 Opus eval runs, although two rules ask for it (2026-12-24).
//
// A block is {"decision":"block"} on stdout, so Claude rewrites the message once. A rewrite is never
// blocked again (stop_hook_active), and every failure exits 0 with no output, because a crashing
// Stop hook must not trap the session.
//
// Does not catch: an "exit 0" that belongs to a different command than the claim; for the request
// check, a claim in other words ("Added the test"), a claim next to work that still runs, an edit
// through Bash, a transcript above 256 MB, or one that already holds the marker sentence, for example
// because the agent read this file.

import { readFileSync, statSync } from "node:fs";

// A pass claim in the present or past tense; "should pass" and "will pass" are not claims. A
// subject that closes a code span counts only in the past tense ("`bun test` passed", seen in a
// failing eval run), so a gate's "Acceptance: `bun test` passes" stays a spec, not a claim.
const PASS_CLAIM = new RegExp([
  String.raw`\b\d+\s+(tests?\s+)?pass(ed|es|ing)?\b`,
  String.raw`\b(tests?|specs?|checks?|suites?|gates?|builds?|typecheck|lint)\s+(all\s+|now\s+|still\s+)?(pass(ed|es)?|succeed(ed|s)?|(is|are)\s+(passing|green))\b`,
  String.raw`\b(tests?|checks?|suites?|typecheck|lint)[\x60'"]\s+(all\s+|now\s+)?(passed|succeeded)\b`,
  String.raw`\bpassed\s+(all\s+)?(\d+|every)\b`,
  String.raw`\ball\s+(\w+\s+)?(pass(ed|es|ing)?|green)\b`,
  String.raw`\b((is|are)\s+|tests?\s+|suite\s+)green\b`,
  String.raw`\b0\s+fail(s|ed|ures?)?\b`,
  String.raw`\blulus\b`,
].join("|"), "i");

// Exactly the eval scenario's form of a zero code: "exit 0", "exited 0", "exit code: 0", "exit=0".
// A pass claim needs exit 0; the red run's "exit 1" is not evidence for the green run.
const EXIT_ZERO = /\bexit(s|ed)?( code| status)?:? ?(was |of |is |=)?`?0\b/i;
// A failing report (a nonzero fail count) may name its nonzero code instead.
const EXIT_ANY = /\bexit(s|ed)?( code| status)?:? ?(was |of |is |=|with )?(code )?`?\d+\b/i;
const FAILING = /\b[1-9]\d*\s+(tests?\s+)?fail(s|ed|ing|ures?)?\b/i;

const PASS_REASON = [
  'Your final message claims a pass but does not say "exit 0". Rewrite it so each passing claim names',
  'the command and its exit code from a run in this session, with the words "exit 0", for example:',
  '`bun test` exit 0, 4 pass, 0 fail. If you did not see the code, rerun the command first as',
  '`cmd; echo "exit=$?"` (never after a pipe).',
].join(" ");
export const REASON = `${PASS_REASON} Change nothing else and start no new work.`;

export const REQUEST_MARKER = "Request check: this session edited files but never loaded vivera-ship.";

export const REQUEST_REASON = [
  REQUEST_MARKER,
  "List each name, value, path and limit the request states literally. Find each one in the diff or in a",
  "command output. Fix what is missing. Then finish: write the final message in the user's language and",
  "leave this checklist out of it.",
].join(" ");

// A completion claim, read clause by clause: the word counts only when nothing before it in the clause
// turns it into a plan, a condition, a negation or an attribute ("a fixed width").
const DONE_CLAIM = new RegExp([
  String.raw`\b(done|finished|completed?|fixed|implemented|resolved)\b`,
  String.raw`\b(selesai|beres|rampung|tuntas|kelar)\b`,
  String.raw`\b(sudah|telah|udah)\s+((saya|aku|kami)\s+)?(di|ku)?(perbaiki|perbarui|buat|tambah(kan)?|ubah|ganti|hapus|terapkan|implementasikan|selesaikan|kerjakan|pasang)\b`,
].join("|"), "gi");
const NOT_DONE = new RegExp([
  String.raw`(\b(not|never|no|nothing|cannot|without|yet to|belum|tidak|bukan|tanpa)|n['\u2019]t)(\s+(?!(and|dan)\b)[\w./-]+){0,4}\s*$`,
  String.raw`\b(will|should|must|can|could|may|might|would|akan|harus|perlu|bisa|dapat)(\s+[\w-]+){0,2}\s*$`,
  String.raw`\b(if|once|when|whenever|until|unless|before|after|kalau|bila|jika|setelah|sesudah|sebelum|sampai|hingga|begitu|agar|supaya)\b`,
  String.raw`\b(a|an|the|to|be|untuk)\s*$`,
].join("|"), "i");
// Work that still runs or is waited for: an interim report, not the end of the session. Waiting for
// the user is the end of it.
const JOB = String.raw`\b(suites?|tests?|builds?|gates?|reviews?|reviewers?|(sub)?agents?|jobs?|evals?)`;
const INTERIM = new RegExp([
  String.raw`\b(waiting|wait) (for|on)\b(?![^.,;\n]*\byour?\b)`,
  String.raw`\bI(['\u2019]ll| will) report (back|when|once|after|as soon)\b`,
  String.raw`\bstill (running|pending|in progress)\b`,
  String.raw`${JOB} (is|are) (still working|(now|currently) running(?! and\b))`,
  String.raw`\brunning in the background\b`,
  String.raw`\bmenunggu\b(?![^.,;\n]*(\banda\b|\w-?mu\b))`,
  String.raw`\b(saya|aku) tunggu\b`,
  String.raw`\b(sedang|masih|lagi) (ber)?jalan\b`,
  String.raw`\b(ber)?jalan di latar\b`,
].join("|"), "i");
const METER = /[▰▱]{10}`?\s+(\d{1,3})%/;

function claimsDone(message) {
  const text = message.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1/gm, "\n").replace(/`[^`\n]*`/g, "x").replace(/^[ \t]*>.*$/gm, "");
  if (/\?[\s*_"')\]]*$/.test(text)) return false;
  if (INTERIM.test(text)) return false;
  const meter = METER.exec(message);
  if (meter && Number(meter[1]) < 100) return false;
  return text.split(/[!?;:,|()\n]+|\.(?=\s|$)/).some((clause) =>
    [...clause.matchAll(DONE_CLAIM)].some((m) => !NOT_DONE.test(clause.slice(0, m.index))));
}

// Strings and comments are matched first, so a "write(" inside one is not read as a call.
const STRING = String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\x60(?:\\[\s\S]|[^\x60\\])*\x60`;
const TERM = String.raw`(?:${STRING}|[\w$]+(?![\w$]|\s*[(.[]))`;
const TERMS = String.raw`${TERM}(?:\s*\+\s*${TERM})*`;
const CODE = new RegExp(
  `(?<name>[A-Za-z_$][\\w$]*)\\s*=\\s*(?<value>${TERMS})` +
  `|(?<![\\w.$])(?:tools\\.(?:Edit|Write|NotebookEdit)\\s*\\(\\s*\\{[^}]*?\\b(?:file|notebook)_path\\s*:|(?:edit|write)\\s*\\()\\s*(?<target>${TERMS})?` +
  `|${STRING}|//[^\\n]*|/\\*[\\s\\S]*?\\*/`, "g");

// The paths a REPL script edits. An expression made of literals and known variables is spelled out; a
// name that is not known stays as it is, so such a path counts as a real edit. vars lives as long as
// the session, like the REPL's own variables.
function replTargets(code, vars) {
  const resolve = (expr) => (expr.match(new RegExp(`${STRING}|[\\w$]+`, "g")) ?? []).map((term) => {
    if (!/^['"\x60]/.test(term)) return vars.get(term) ?? term;
    const text = term.slice(1, -1);
    return term[0] === "\x60" ? text.replace(/\$\{\s*([\w$]+)\s*\}/g, (all, name) => vars.get(name) ?? all) : text;
  }).join("");
  const targets = [];
  for (const { 0: all, groups } of code.matchAll(CODE)) {
    if (groups.name) vars.set(groups.name, resolve(groups.value));
    else if (groups.target) targets.push(resolve(groups.target));
    else if (/^(edit|write|tools)\b/.test(all)) targets.push("");
  }
  return targets;
}

const SCRATCH = /^\/tmp\/|(^|\/)\.cache\/tmp\//;
// A project that itself lives in a scratch folder (an eval run) is edited for real.
function isRealEdit(target, cwd) {
  if (/(^|\/)docs\/code-plan\//.test(target)) return false;
  return !SCRATCH.test(target) || (SCRATCH.test(cwd) && target.startsWith(`${cwd}/`));
}

const loadsShip = (code) => /\bSkill\s*\(/.test(code) &&
  (/\bskill\s*:\s*['"\x60]vivera-ship['"\x60]/.test(code) || (/\bskill\s*(:\s*[A-Za-z_$]|\})/.test(code) && /['"\x60]vivera-ship['"\x60]/.test(code)));

// Reading an 843 MB transcript took 11 s and 2.6 GB of memory; 100 MB took about 1 s.
const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;

// True when the main session edited files, never loaded vivera-ship and was not sent back before. A
// transcript can be tens of MB, so only a line that names a needed tool or command is parsed; one that
// does not parse throws, which lets the stop through.
function needsRequestCheck(file, cwd) {
  if (statSync(file).size > MAX_TRANSCRIPT_BYTES) return false;
  const raw = readFileSync(file, "utf8");
  if (raw.includes(REQUEST_MARKER)) return false;
  const vars = new Map();
  let edited = false;
  for (let start = 0, end; start < raw.length; start = end + 1) {
    end = raw.indexOf("\n", start);
    if (end === -1) end = raw.length;
    const line = raw.slice(start, end);
    if (!line.includes('"tool_use"') && !line.includes("<command-name>/vivera-ship<")) continue;
    if (!/"(Edit|Write|NotebookEdit|REPL|Skill)"|<command-name>\/vivera-ship</.test(line)) continue;
    const record = JSON.parse(line);
    if (record.isSidechain) continue;
    const content = record.message?.content;
    if (record.type === "user") {
      const texts = typeof content === "string" ? [content] : (content ?? []).map((b) => (b.type === "text" ? b.text : ""));
      if (texts.some((t) => t?.trimStart().startsWith("<command-") && t.includes("<command-name>/vivera-ship<"))) return false;
    }
    if (record.type !== "assistant" || !Array.isArray(content)) continue;
    for (const { type, name, input } of content) {
      if (type !== "tool_use") continue;
      const code = name === "REPL" ? String(input?.code ?? "") : "";
      if (name === "Skill" ? input?.skill === "vivera-ship" : loadsShip(code)) return false;
      const targets = code ? replTargets(code, vars) : /^(Edit|Write|NotebookEdit)$/.test(name) ? [String(input?.file_path ?? input?.notebook_path ?? "")] : [];
      edited ||= targets.some((t) => isRealEdit(t, cwd));
    }
  }
  return edited;
}

function claimsPassWithoutCode(message) {
  if (!PASS_CLAIM.test(message) || EXIT_ZERO.test(message)) return false;
  return !(FAILING.test(message) && EXIT_ANY.test(message));
}

export function check(input) {
  if (!input || input.stop_hook_active) return null;
  const message = String(input.last_assistant_message ?? "");
  const pass = claimsPassWithoutCode(message);
  let request = false;
  try {
    request = Boolean(input.transcript_path) && claimsDone(message) && needsRequestCheck(input.transcript_path, String(input.cwd ?? ""));
  } catch {
    // A transcript that cannot be read or parsed asks for no request check.
  }
  if (request) return pass ? `${REQUEST_REASON}\n\n${PASS_REASON}` : REQUEST_REASON;
  return pass ? REASON : null;
}

if (import.meta.main) {
  try {
    const reason = check(JSON.parse(await Bun.stdin.text()));
    if (reason) process.stdout.write(JSON.stringify({ decision: "block", reason }));
  } catch {
    // Unparseable input lets the stop through.
  }
  process.exit(0);
}
