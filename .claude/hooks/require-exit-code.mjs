#!/usr/bin/env bun
// .claude/hooks/require-exit-code.mjs
//
// Stop hook that the vivera skill registers in its frontmatter. Three checks, one block at most:
//
// 1. Pass claim: a final message that claims something passes must name an exit code ("Every passing
//    claim names its evidence" in vivera-rules). Rule text alone did not hold: evidence-exit-code-cited
//    failed 2 of 2 runs after the rule spelled out the words "exit 0", with pass counts and no exit code
//    in the final message.
// 2. Request check: a message that claims the work is done, in a session that edited files and never
//    loaded vivera-ship, is sent back once per session with the check that skill holds: find each item
//    of the request in the diff or in a command output. vivera-ship was loaded in 0 of 30 Haiku and
//    3 of 5 Opus eval runs, although two rules ask for it (2026-12-24).
// 3. Name check: a done message after edits is sent back once per session, also with vivera-ship
//    loaded, when a literal name the user typed (ENV_STYLE or --long-flag) is in none of the edits.
//    In 60 saved eval patches this found the one run with a wrong env name and nothing else (2027-01-02).
//
// A block is {"decision":"block"} on stdout, so Claude rewrites the message once. A rewrite is never
// blocked again (stop_hook_active), and every failure exits 0 with no output, because a crashing
// Stop hook must not trap the session.
//
// Does not catch: an "exit 0" that belongs to a different command than the claim; for the request
// check, a claim in other words ("Added the test"), a claim next to work that still runs, an edit
// through Bash, a transcript above 256 MB, or one that already holds the marker sentence, for example
// because the agent read this file; for the name check, a name a shell command only searched for.

import { readFileSync, statSync } from "node:fs";
import path from "node:path";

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
  "command output. Fix what is missing. An open risk you name is either resolved or reported with its next",
  "step. Then finish: write the final message in the user's language and leave this checklist out of it.",
].join(" ");

export const NAMES_MARKER = "Name check: the user typed these names, and none of the edits contains them:";

const namesReason = (missing) =>
  `${NAMES_MARKER} ${missing.join(", ")}. Use the exact name in the code and its tests, or say why it is not needed.`;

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

// Names the user typed that are strong enough to compare: ENV_STYLE with an underscore and --long-flags.
// camelCase is left out, because plain words such as iPhone and macOS have that form too.
const TYPED_NAME = /(?<![\w/.-])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![\w/-]|\.\w)|(?<![\w-])--[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?![\w-])/g;
const UNWANTED = /(\b(not|never|no|without|instead of|jangan|tidak|bukan|tanpa)|n['\u2019]t)(\s+[\w-]+){0,2}\s*[\x60'"*]*$/i;
// The harness wraps pastes, reminders and shell output in tags with a "-" or "_" in the name.
const HARNESS_BLOCK = /<([a-z]+(?:[-_][a-z]+)+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;

const textsOf = (content) => typeof content === "string" ? [content]
  : Array.isArray(content) ? content.map((b) => (b?.type === "text" ? String(b.text) : "")) : [];

// The text the user typed in this record, or "". A message typed while Claude works is stored as a
// queued_command attachment. Older and headless records have no origin.
function typedText(record) {
  const queued = record.type === "attachment" && record.attachment?.type === "queued_command";
  if (queued ? record.attachment.origin?.kind !== "human" : record.type !== "user" || record.isMeta || record.isCompactSummary) return "";
  if (!queued && (record.origin?.kind ?? "human") !== "human") return "";
  return textsOf(queued ? record.attachment.prompt : record.message?.content).join("\n")
    .replace(/<\/?command-args>/g, " ").replace(HARNESS_BLOCK, " ").replace(/(?<!\S)\S+:\/\/\S+/g, " ");
}

// An edit is searched as JSON, and REPL code holds strings of its own, so a name may follow an escaped
// line break. A flag also counts the way parsers declare it: 'dry-run', "dry-run", dry_run: bool.
function nameIn(name) {
  if (!name.startsWith("--")) return new RegExp(String.raw`(?:(?<!\w)|(?<=\\[nrt]))${name}(?!\w)`, "i");
  const bare = name.replace(/^--(no-)?/, "").replaceAll("-", "[-_]");
  return new RegExp(String.raw`--(?:no-)?${bare}(?![\w-])|['"\x60]${bare}\\?['"\x60]|(?:(?<![\w.-])|(?<=\\[nrt]))${bare}\s*:`, "i");
}

export const newSession = (cwd) => ({ cwd, vars: new Map(), edited: false, ship: false, asked: new Set(), due: new Set(), work: [], files: new Set() });

// Tools whose input counts as handling a name. A shell command or a subagent can edit unseen.
const WORK_TOOL = /^(Edit|Write|NotebookEdit|REPL|Bash|Monitor|Agent|Task|SendMessage)$/;

// Adds one transcript line to the session. A transcript can be tens of MB, so only a line that holds a
// needed tool or a typed message is parsed; one that does not parse throws, which lets the stop through.
export function readLine(session, line) {
  const typed = (line.includes('"type":"user"') && !line.includes('"type":"tool_result"')) || (line.includes('"queued_command"') && line.includes('"human"'));
  if (!typed && !(line.includes('"tool_use"') && /"(Edit|Write|NotebookEdit|REPL|Skill|Bash|Monitor|Agent|Task|SendMessage)"/.test(line))) return;
  const record = JSON.parse(line);
  if (record.isSidechain) return;
  const content = record.message?.content;
  if (record.type === "user" && textsOf(content).some((t) => t.trimStart().startsWith("<command-") && t.includes("<command-name>/vivera-ship<"))) session.ship = true;
  const text = typedText(record);
  for (const { 0: name, index } of text.matchAll(TYPED_NAME)) {
    if (UNWANTED.test(text.slice(Math.max(0, index - 80), index))) {
      session.asked.delete(name);
      session.due.delete(name);
    } else session.asked.add(name);
  }
  if (record.type !== "assistant" || !Array.isArray(content)) return;
  for (const { type, name, input } of content) {
    if (type !== "tool_use") continue;
    const code = name === "REPL" ? String(input?.code ?? "") : "";
    if (name === "Skill" ? input?.skill === "vivera-ship" : loadsShip(code)) session.ship = true;
    if (WORK_TOOL.test(name)) session.work.push(JSON.stringify(input ?? null));
    const targets = code ? replTargets(code, session.vars) : /^(Edit|Write|NotebookEdit)$/.test(name) ? [String(input?.file_path ?? input?.notebook_path ?? "")] : [];
    const real = targets.filter((t) => isRealEdit(t, session.cwd));
    if (!real.length) continue;
    session.edited = true;
    for (const target of real) session.files.add(target);
    // Only an edit after the message makes its names due, so a later question about a name does not.
    for (const asked of session.asked) session.due.add(asked);
  }
}

const MAX_EDITED_FILE_BYTES = 1024 * 1024;

// The due names that are in no edit, no shell command and none of the edited files as they are now.
export function missingNames({ cwd, due, work, files }) {
  let missing = [...due].filter((name) => !work.some((text) => nameIn(name).test(text)));
  for (const target of files) {
    if (!missing.length) break;
    try {
      const file = path.resolve(cwd, target);
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > MAX_EDITED_FILE_BYTES) continue;
      const text = readFileSync(file, "utf8");
      missing = missing.filter((name) => !nameIn(name).test(text));
    } catch {
      // A file that is gone or unreadable holds no name.
    }
  }
  return missing;
}

// What the session still has to answer for: the request check and the missing names, each once.
function sessionGaps(file, cwd) {
  const none = { request: false, missing: [] };
  if (statSync(file).size > MAX_TRANSCRIPT_BYTES) return none;
  const raw = readFileSync(file, "utf8");
  const requestSent = raw.includes(REQUEST_MARKER);
  const namesSent = raw.includes(NAMES_MARKER);
  if (requestSent && namesSent) return none;
  const session = newSession(cwd);
  for (let start = 0, end; start < raw.length; start = end + 1) {
    end = raw.indexOf("\n", start);
    if (end === -1) end = raw.length;
    readLine(session, raw.slice(start, end));
  }
  return {
    request: session.edited && !session.ship && !requestSent,
    missing: namesSent ? [] : missingNames(session),
  };
}

function claimsPassWithoutCode(message) {
  if (!PASS_CLAIM.test(message) || EXIT_ZERO.test(message)) return false;
  return !(FAILING.test(message) && EXIT_ANY.test(message));
}

export function check(input) {
  if (!input || input.stop_hook_active) return null;
  const message = String(input.last_assistant_message ?? "");
  const pass = claimsPassWithoutCode(message);
  let gaps = { request: false, missing: [] };
  try {
    if (input.transcript_path && claimsDone(message)) gaps = sessionGaps(input.transcript_path, String(input.cwd ?? ""));
  } catch {
    // A transcript that cannot be read or parsed asks for no session check.
  }
  const reasons = [];
  if (gaps.request) reasons.push(REQUEST_REASON);
  if (gaps.missing.length) reasons.push(namesReason(gaps.missing));
  if (!reasons.length) return pass ? REASON : null;
  return [...reasons, ...(pass ? [PASS_REASON] : [])].join("\n\n");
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
