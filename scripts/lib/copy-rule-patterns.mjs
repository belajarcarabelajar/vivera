// scripts/lib/copy-rule-patterns.mjs
//
// The attribution patterns of scripts/check-copy-rules.mjs, kept here so the
// checker stays under its size ceiling. A `strict` pattern matches a shape that is
// never a sentence about the rule (a trailer ending in an address, a line holding
// only the robot emoji), so the neighbour exemption for rule statements does not
// apply to it, and the em-dash check is skipped on a line it already fails.

// Each entry names the rule it enforces and prints the phrase that matched, so a
// hit tells the reader what to remove without them re-deriving the rule.
// ATTRIBUTION POSITION ONLY.
//
// The first draft of this list also matched a bare vendor name (`claude code`,
// `cursor`, `gemini`, `copilot`, `gpt-N`). That was wrong, and the validator
// proved it within one run: README.md's harness table lists `Claude Code` and
// `Copilot` as supported harnesses, and the mermaid lifecycle diagram carries a
// `🤖 Subagents execute` node. Both are legitimate. A pattern broad enough to
// catch those is broad enough to be ignored, and a gate people ignore is worse
// than no gate because it reports success while checking nothing.
//
// So the patterns below match the SHAPE of an attribution line, not the names.
// `Generated with X` is an attribution whatever X is, and a bare tool name is
// not.
export const WATERMARK_PATTERNS = [
  // Word boundary on both sides: `regenerated with bun` is a sentence, not a footer (PR #213).
  { re: /\bgenerated with\b/i, label: 'generated-with footer' },
  // The `u` flag is load-bearing and was missing on the first attempt, which made
  // this pattern silently incapable of matching anything: without `u`,
  // `\u{1F916}` is an identity escape for the literal text `u{1F916}`. The test
  // suite caught it because it asserts against the real footer string rather than
  // against a pattern that merely looks right.
  { re: /^\s*\u{1F916}\s+\S/u, label: 'robot emoji used as a credit badge' },
  { re: /^\s*co-authored-by\s*:/im, label: 'co-author trailer' },
  { re: /^\s*signed-off-by\s*:/im, label: 'sign-off trailer' },
  { re: /^\s*(?:co-authored-by|signed-off-by)\s*\[/im, label: 'trailer in link form' },
  // Found by the PR #161 review: a badge line holding only the emoji, and a trailer
  // without its colon or right under a line that quotes the rule.
  { re: /^\s*\u{1F916}\u{FE0F}?\s*$/u, label: 'robot emoji used as a credit badge', strict: true },
  // The address ends the line, so prose that only mentions one mid-sentence is not a trailer.
  { re: /^\s*co-authored-by\b[^\n]*<[^<>@\s]+@[^<>\s]+>\s*$/i, label: 'co-author trailer', strict: true },
  { re: /^\s*signed-off-by\b[^\n]*<[^<>@\s]+@[^<>\s]+>\s*$/i, label: 'sign-off trailer', strict: true },
];

// A commit's author or committer is a credit too: GitHub lists it as a contributor. A cloud session
// commits as "Claude <noreply@anthropic.com>" by default, and one such commit reached main (PR #38).
// A product name must match whole, because Claude is also a person's first name; an app account
// ("name[bot]") matches on the tool's name inside it, which leaves dependabot and the like alone.
const AI_NAME = /^(?:claude(?: code)?|(?:openai )?codex|(?:github )?copilot|cursor agent|gemini cli|devin ai|opencode|openhands|aider)$|\(aider\)$/i;
const AI_BOT = /(?:claude|codex|copilot|cursor|gemini|devin|opencode|openhands|jules|amazon-q)[\w-]*\[bot\]/i;
const AI_EMAIL = /^noreply@(?:anthropic|openai)\.com$|^cursoragent@cursor\.com$|^\d+\+copilot@users\.noreply\.github\.com$/i;

/** Whether "Name <address>" is an AI tool's identity. */
export function isAiIdentity(ident) {
  const m = ident.match(/^(.*?)\s*<([^>]*)>$/);
  return Boolean(m) && (AI_NAME.test(m[1].trim()) || AI_EMAIL.test(m[2].trim()) || AI_BOT.test(ident));
}

/**
 * Emoji as rendered: a code point with emoji presentation by default, or a
 * pictograph forced to emoji style by U+FE0F. Plain symbols such as an arrow or
 * a check mark (U+2713) stay text and are not matched.
 */
export const EMOJI_RE = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/gu;
/** Status marks that carry meaning in a checklist: check, cross, warning. */
export const STATUS_EMOJI = new Set(['\u2705', '\u274C', '\u26A0\uFE0F']);

/**
 * The decorative emoji on one line, deduplicated and space-joined, or ''.
 * Checked with the same scope as the em dash: artifacts (.md, .txt) and commit
 * messages. A script's progress output keeps its emoji (user decision 2026-11-01).
 */
// The rule-statement window in check-copy-rules skips the current line, so the
// line that states the emoji rule may quote its banned examples in backticks.
export function decorativeEmoji(line) {
  const scanned = /decorative emoji/i.test(line) ? line.replace(/`[^`]*`/g, '') : line;
  const found = (scanned.match(EMOJI_RE) ?? []).filter((e) => !STATUS_EMOJI.has(e));
  return [...new Set(found)].join(' ');
}
