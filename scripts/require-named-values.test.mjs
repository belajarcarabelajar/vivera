// scripts/require-named-values.test.mjs
//
// The name check of the Stop hook: a done message after edits is sent back once when a literal name the
// user typed is in none of the edits. The marker is spelled out here, so the file also loads on a hook
// that has no name check.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, REQUEST_MARKER, REQUEST_REASON } from "../.claude/hooks/require-exit-code.mjs";

const HOOK = path.join(import.meta.dir, "..", ".claude", "hooks", "require-exit-code.mjs");
const MARKER = "Name check: the user typed these names, and none of the edits contains them:";
const DONE = "Done. The client reads the timeout from the environment.";

const dirs = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "named-values-"));
  dirs.push(dir);
  return dir;
};

const use = (name, input) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input }] } });
const user = (content, extra = {}) => ({ type: "user", ...extra, message: { role: "user", content } });
const write = (content) => use("Write", { file_path: "/repo/src/a.mjs", content });
const queued = (prompt, kind) => ({ type: "attachment", attachment: { type: "queued_command", prompt, origin: { kind } } });
// Loading vivera-ship switches the request check off, so a block here comes from the name check.
const SHIP = use("Skill", { skill: "vivera-ship" });

const ASK = user("Read the timeout from API_TIMEOUT_MS.");
const ASK_FLAG = user("Add a --dry-run flag.");
const OTHER = write("const t = process.env.API_TIMEOUT;");

const transcript = (records) => {
  const file = path.join(scratch(), "t.jsonl");
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return file;
};
const run = (records, message = DONE, extra = {}) =>
  check({ last_assistant_message: message, transcript_path: transcript(records), cwd: "/repo", ...extra });

describe("sends the message back", () => {
  test("names the missing literal and says what to do, also after vivera-ship was loaded", () => {
    expect(run([SHIP, ASK, OTHER])).toBe(
      MARKER + " API_TIMEOUT_MS. Use the exact name in the code and its tests, or say why it is not needed.");
  });

  test("names every missing literal", () => {
    expect(run([SHIP, user("Read API_TIMEOUT_MS and add --dry-run."), OTHER])).toContain(" API_TIMEOUT_MS, --dry-run. ");
  });

  const FIRES = {
    "a longer env name": [ASK, write("process.env.API_TIMEOUT_MS_MAX")],
    "an env name with a prefix": [ASK, write("process.env.VITE_API_TIMEOUT_MS")],
    "another spelling of a flag": [ASK_FLAG, write("if (args.includes('--dryrun')) return;")],
    "a longer flag": [ASK_FLAG, write("if (args.includes('--dry-run-all')) return;")],
    "a name that only tool output holds": [ASK, OTHER, user([{ type: "tool_result", tool_use_id: "t1", content: "API_TIMEOUT_MS" }])],
    "a name that only a read names": [ASK, OTHER, use("Read", { file_path: "/repo/API_TIMEOUT_MS" })],
    "a name typed while Claude works": [queued("Read API_TIMEOUT_MS", "human"), OTHER],
    "a name in the arguments of a typed command": [
      user("<command-message>vivera</command-message>\n<command-name>/vivera</command-name>\n<command-args>Read API_TIMEOUT_MS</command-args>"), OTHER],
    "a name next to a paste": [user("<pasted_content id=\"1\">\nlog\n</pasted_content>\nRead API_TIMEOUT_MS"), OTHER],
  };
  for (const [name, records] of Object.entries(FIRES)) {
    test("for " + name, () => expect(run([SHIP, ...records])).toStartWith(MARKER));
  }
});

describe("stays quiet", () => {
  const typed = (text, extra) => [user(text, extra), OTHER];
  const QUIET = {
    "the name is in an edit": [ASK, write("const t = process.env.API_TIMEOUT_MS;")],
    "the edit removes the name": [ASK, use("Edit", { file_path: "/repo/a.mjs", old_string: "API_TIMEOUT_MS", new_string: "" })],
    "the name follows an escaped line break in REPL code": [ASK, use("REPL", { code: "await edit('/repo/.env', 'A=1', 'A=1\\nAPI_TIMEOUT_MS=5')" })],
    "the name is in a shell command": [ASK, OTHER, use("Bash", { command: "API_TIMEOUT_MS=5 bun run a.mjs" })],
    "the name is in a REPL shell command": [ASK, OTHER, use("REPL", { code: "await $('API_TIMEOUT_MS=5 bun run a.mjs')" })],
    "a subagent got the name": [ASK, OTHER, use("Agent", { description: "d", prompt: "Read API_TIMEOUT_MS in b.mjs" })],
    "the flag is in an edit": [ASK_FLAG, write("if (args.includes('--dry-run')) return;")],
    "the flag is declared without its dashes": [ASK_FLAG, write("parseArgs({ options: { 'dry-run': { type: 'boolean' } } })")],
    "the flag is a typed field": [ASK_FLAG, write("struct Args {\n    dry_run: bool,\n}")],
    "the name is only in pasted text": typed("<pasted_content id=\"1\">\nAPI_TIMEOUT_MS=1\n</pasted_content>\nFix this error."),
    "the name is only in a reminder": typed("Fix the client.\n<system-reminder>\nAPI_TIMEOUT_MS\n</system-reminder>"),
    "the name is only in the user's shell output": typed("<bash-stdout>run with --remote and API_TIMEOUT_MS</bash-stdout><bash-stderr></bash-stderr>"),
    "the name is only in a URL": typed("See https://example.test/?q=API_TIMEOUT_MS"),
    "the name is part of a path": typed("Update docs/API_NOTES_V2.md"),
    "the user rules the flag out": typed("Commit it without --no-verify"),
    "the user rules the flag out in Indonesian": typed("Jangan pakai \x60--no-verify\x60."),
    "the user takes the name back": [ASK, OTHER, user("Do not use API_TIMEOUT_MS after all."), OTHER],
    "the name comes from a hook or skill": typed("Read API_TIMEOUT_MS", { isMeta: true }),
    "the name comes from a compaction summary": typed("Read API_TIMEOUT_MS", { isCompactSummary: true }),
    "the name comes from another agent": typed("Read API_TIMEOUT_MS", { origin: { kind: "peer" } }),
    "the name comes from a queued notification": [queued("human: read API_TIMEOUT_MS", "task-notification"), OTHER],
    "no edit follows the name": [OTHER, user("What does API_TIMEOUT_MS do?")],
    "nothing was edited": [ASK],
  };
  for (const [name, records] of Object.entries(QUIET)) {
    test("when " + name, () => expect(run([SHIP, ...records])).toBeNull());
  }

  test("on a question", () => {
    expect(run([SHIP, ASK, OTHER], "The client is done. Should I rename the variable?")).toBeNull();
  });

  test("within a second when the user typed one very long word", () => {
    const started = performance.now();
    expect(run([SHIP, user("Decode " + "A".repeat(100_000)), OTHER])).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("on the stop right after a block", () => {
    expect(run([SHIP, ASK, OTHER], DONE, { stop_hook_active: true })).toBeNull();
  });

  test("once the session was sent back for a name", () => {
    expect(run([SHIP, ASK, OTHER, user("Stop hook feedback:\n" + MARKER + " API_TIMEOUT_MS.", { isMeta: true }), ASK_FLAG, OTHER])).toBeNull();
  });
});

describe("the edited file as it is now", () => {
  const edited = (content, target = (cwd) => path.join(cwd, "a.mjs")) => {
    const cwd = scratch();
    fs.writeFileSync(path.join(cwd, "a.mjs"), content);
    const edit = use("Edit", { file_path: target(cwd), old_string: "const a = 1", new_string: "const a = 2" });
    return run([SHIP, ASK, edit], DONE, { cwd });
  };

  test("holds the name: no block, by absolute or relative path", () => {
    expect(edited("process.env.API_TIMEOUT_MS")).toBeNull();
    expect(edited("process.env.API_TIMEOUT_MS", () => "a.mjs")).toBeNull();
  });

  test("does not hold the name: block", () => {
    expect(edited("process.env.API_TIMEOUT")).toStartWith(MARKER);
  });

  test("above 1 MB is not read", () => {
    expect(edited("API_TIMEOUT_MS\n" + "x".repeat(1024 * 1024))).toStartWith(MARKER);
  });
});

describe("together with the other checks", () => {
  test("puts all reasons in one block", () => {
    const reason = run([ASK, OTHER], "Done. 4 tests pass.");
    expect(reason).toStartWith(REQUEST_REASON + "\n\n" + MARKER);
    expect(reason).toContain('does not say "exit 0"');
    expect(reason).not.toContain("start no new work");
  });

  test("still runs after the request check was sent", () => {
    const reason = run([ASK, OTHER, user("Stop hook feedback:\n" + REQUEST_REASON, { isMeta: true })]);
    expect(reason).toStartWith(MARKER);
    expect(reason).not.toContain(REQUEST_MARKER);
  });

  test("the request check asks for a next step on an open risk", () => {
    expect(REQUEST_REASON).toContain("An open risk you name is either resolved or reported with its next step.");
  });
});

test("the hook process blocks through stdin", () => {
  const input = { hook_event_name: "Stop", last_assistant_message: DONE, transcript_path: transcript([SHIP, ASK, OTHER]), cwd: "/repo" };
  const r = Bun.spawnSync(["bun", HOOK], { stdin: Buffer.from(JSON.stringify(input)) });
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout.toString());
  expect(out.decision).toBe("block");
  expect(out.reason).toContain("API_TIMEOUT_MS");
});
