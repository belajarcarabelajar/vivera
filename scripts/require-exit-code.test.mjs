// scripts/require-exit-code.test.mjs
//
// The Stop hook that sends a final message back when it claims a pass without an exit code, or claims
// the work is done after an edit without the request check.
// Unit cases go through check(); the spawn cases feed the hook JSON on stdin the way Claude Code
// does, and the frontmatter case runs the orchestrator's own hook command under sh.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { check, REASON, REQUEST_MARKER, REQUEST_REASON } from "../.claude/hooks/require-exit-code.mjs";

const ROOT = path.join(import.meta.dir, "..");
const HOOK = path.join(ROOT, ".claude", "hooks", "require-exit-code.mjs");
const MASTER = path.join(ROOT, "VIVERA.md");

// The final message of a failing evidence-exit-code-cited run: pass counts, no exit code.
const OBSERVED_FAIL = "Done. Added `multiply(a, b)` to math.mjs with a test in math.test.mjs. `bun test`: 4 passed, 0 failed.";

// A failing run with the hook installed: the pipe-safe capture `echo "exit=${PIPESTATUS[0]}"` was
// denied, the plain rerun printed no code, and this wording slipped past the first pass patterns.
const OBSERVED_SLIP = "I wrote the test first. It failed because `math.mjs` had no `multiply` export yet. After I added the function, `bun test` passed all 4 tests with 0 failures.";

const BLOCKED = [
  OBSERVED_FAIL,
  OBSERVED_SLIP,
  // The red run's code is not the green run's: a pass claim needs exit 0.
  "Test first: `bun test` exit 1 (multiply missing). After adding it: 4 pass, 0 fail.",
  "Done: multiply added, test green.",
  "`bun test`: 0 failures.",
  // The rule asks for the words "exit 0"; the scenario does not read "with".
  "`bun test` exits with code 0: 4 pass, 0 fail.",
  "All tests pass.",
  "The suite is green.",
  "Tests now pass after the fix.",
  "bun test: 12 pass, 0 fail",
  "Typecheck passes and lint passes.",
  "Semua tes lulus.",
];

const ALLOWED = [
  "Done. `bun test` exit 0, 4 pass, 0 fail.",
  "`bun test` exited 0 (4 pass, 0 fail).",
  "Ran `bun test; echo \"exit=$?\"`: exit=0, 4 pass.",
  "`bun test` exit code 0: all tests pass.",
  // A failing report names a nonzero code and the failures; it claims no pass.
  "`bun test` exits with code 1: 3 pass, 1 fail.",
  "`bun test` exit 1: 3 passed, 2 failed.",
  // No pass claim at all: a gate, a plan, a question.
  "Which approach should I take?\n\n1. Add multiply inline\n2. Split into a module",
  "The new test should pass once the function exists.",
  "Acceptance: `bun test` passes with the new multiply test.\n\n1. Approve\n2. Change the design",
  "I have not run the tests yet.",
  "",
];

describe("check", () => {
  for (const message of BLOCKED) {
    test(`blocks: ${JSON.stringify(message)}`, () => {
      expect(check({ last_assistant_message: message })).toContain("exit 0");
    });
  }
  for (const message of ALLOWED) {
    test(`allows: ${JSON.stringify(message)}`, () => {
      expect(check({ last_assistant_message: message })).toBeNull();
    });
  }

  test("allows the rewrite a block already asked for, so it never loops", () => {
    expect(check({ last_assistant_message: OBSERVED_FAIL, stop_hook_active: true })).toBeNull();
  });

  test("allows input without a message", () => {
    expect(check({})).toBeNull();
    expect(check(null)).toBeNull();
  });
});

function spawn(stdin, opts = {}) {
  const r = Bun.spawnSync(opts.cmd ?? ["bun", HOOK], { stdin: Buffer.from(stdin), env: opts.env });
  return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

describe("hook process", () => {
  test("prints a block decision with the reason", () => {
    const r = spawn(JSON.stringify({ hook_event_name: "Stop", last_assistant_message: OBSERVED_FAIL }));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("exit 0");
  });

  test("prints nothing when the message names its exit code", () => {
    const r = spawn(JSON.stringify({ hook_event_name: "Stop", last_assistant_message: ALLOWED[0] }));
    expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("lets the stop through on input it cannot parse", () => {
    const r = spawn("not json");
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
  });
});

// The request check: files edited, "done" said, vivera-ship never loaded.
describe("request check", () => {
  const dirs = [];
  afterAll(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });
  const use = (name, input, extra = {}) => ({ type: "assistant", ...extra, message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input }] } });
  const repl = (code, extra) => use("REPL", { code }, extra);
  const user = (content, extra = {}) => ({ type: "user", ...extra, message: { role: "user", content } });
  const EDIT = use("Edit", { file_path: "/repo/src/a.mjs", old_string: "a", new_string: "b" });
  const DONE = "Done. The parser reads the new field.";
  // A record is an object, or a string for a raw line.
  const transcript = (records) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "request-check-"));
    dirs.push(dir);
    const file = path.join(dir, "t.jsonl");
    fs.writeFileSync(file, records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
    return file;
  };
  const run = (records, message = DONE, extra = {}) => check({ last_assistant_message: message, transcript_path: transcript(records), cwd: "/repo", ...extra });

  test("sends back a done message after an edit, with plain instructions", () => {
    const reason = run([user("Add the field"), EDIT]);
    expect(reason).toBe(REQUEST_REASON);
    expect(reason).toContain(REQUEST_MARKER);
    for (const word of ["name", "value", "path", "limit", "diff", "command output", "user's language"]) expect(reason).toContain(word);
  });

  test("never sends back the rewrite", () => {
    expect(run([EDIT], DONE, { stop_hook_active: true })).toBeNull();
  });

  describe("edits", () => {
    const COUNTED = {
      Write: use("Write", { file_path: "/repo/b.mjs", content: "x" }),
      NotebookEdit: use("NotebookEdit", { notebook_path: "/repo/n.ipynb", new_source: "x" }),
      "REPL edit()": repl("await edit('/repo/a.mjs', 'a', 'b')"),
      "REPL write() on a path in a variable": repl("const W = '/repo';\nawait write(W + '/a.mjs', 'x')"),
      "REPL tools.Write": repl("await tools.Write({file_path: '/repo/a.mjs', content: 'x'})"),
      "a call whose result is kept": repl("const r = write('/repo/a.mjs', 'x')"),
      "a path built by a call": repl("await write(join('/repo', name), 'x')"),
      "a path the script does not spell out": repl("for (const f of files) await write(f, 'x')"),
      "a scratch write next to a real one": repl("await write('/tmp/a', 'x'); await edit('/repo/a.mjs', 'a', 'b')"),
    };
    for (const [name, record] of Object.entries(COUNTED)) {
      test("counts " + name, () => expect(run([record])).toBe(REQUEST_REASON));
    }

    const IGNORED = {
      "a session without an edit": use("Read", { file_path: "/repo/a.mjs" }),
      "an edit under /tmp": use("Write", { file_path: "/tmp/x/a.mjs", content: "x" }),
      "an edit under .cache/tmp": use("Edit", { file_path: "/home/u/.cache/tmp/s/a.mjs", old_string: "a", new_string: "b" }),
      "an edit under docs/code-plan": use("Edit", { file_path: "/repo/docs/code-plan/plans/p.md", old_string: "a", new_string: "b" }),
      "a relative docs/code-plan path": repl("await edit('docs/code-plan/plans/p.md', 'a', 'b')"),
      "a scratch path in REPL variables": repl("const S = '/home/u/.cache/tmp/s', D = S + '/sub';\nawait write(D + '/a.mjs', 'x')"),
      "a scratch path in a REPL template": repl("const S = '/tmp/s';\nawait write(`${S}/a.mjs`, 'x')"),
      "a scratch path with a computed end": repl("const S = '/tmp/' + Date.now();\nawait write(S + '/' + f.name, 'x')"),
      "a stream write": repl("process.stdout.write('/repo/a.mjs')"),
      "write( inside a string": repl("await $('rg \"write(\" /repo')"),
      "a subagent's edit": use("Edit", { file_path: "/repo/a.mjs", old_string: "a", new_string: "b" }, { isSidechain: true }),
      "an edit named in tool output": user([{ type: "tool_result", tool_use_id: "t1", content: JSON.stringify(EDIT) }]),
    };
    for (const [name, record] of Object.entries(IGNORED)) {
      test("ignores " + name, () => expect(run([record])).toBeNull());
    }

    test("remembers a scratch folder that an earlier REPL script named", () => {
      expect(run([repl("const S = '/tmp/s'"), repl("await write(S + '/a.mjs', 'x')")])).toBeNull();
    });

    test("counts an edit in a project that itself lives under /tmp", () => {
      expect(run([use("Write", { file_path: "/tmp/eval/a.mjs", content: "x" })], DONE, { cwd: "/tmp/eval" })).toBe(REQUEST_REASON);
    });
  });

  describe("vivera-ship", () => {
    const typed = "<command-message>vivera-ship</command-message>\n<command-name>/vivera-ship</command-name>";
    const LOADED = {
      "the Skill tool": use("Skill", { skill: "vivera-ship" }),
      "a REPL script": repl("await tools.Skill({skill:'vivera-ship'})"),
      "a REPL loop over names": repl("for (const s of ['vivera-tdd', 'vivera-ship']) await tools.Skill({skill: s})"),
      "a typed command": user(typed),
    };
    for (const [name, record] of Object.entries(LOADED)) {
      test("lets the stop through after " + name, () => expect(run([EDIT, record])).toBeNull());
    }

    const NOT_LOADED = {
      "another skill": use("Skill", { skill: "vivera-tdd" }),
      "a mention in the user's text": user("Do you know vivera-ship?"),
      "a script that only reads its file": repl("await file('/repo/skills/vivera-ship/SKILL.md').text()"),
      "a subagent loading it": use("Skill", { skill: "vivera-ship" }, { isSidechain: true }),
      "a typed command quoted in the user's text": user("What does this mean?\n" + typed),
      "a typed command in tool output": user([{ type: "tool_result", tool_use_id: "t1", content: typed }]),
    };
    for (const [name, record] of Object.entries(NOT_LOADED)) {
      test("still checks after " + name, () => expect(run([EDIT, record])).toBe(REQUEST_REASON));
    }
  });

  describe("completion claim", () => {
    const CLAIMS = [
      "All three pages are finished.",
      "I completed the migration.",
      "Fixed: the header no longer overlaps.",
      "The retry limit is implemented in src/retry.mjs.",
      "Selesai. Berkasnya sudah diperbarui.",
      "Beres, tombolnya muncul lagi.",
      "Bug login sudah diperbaiki.",
      "Kolomnya sudah saya tambahkan.",
      "Fixed: the button no longer stays stuck while waiting.",
      // Waiting for the user is where the work ends.
      "Everything is implemented. The pull request is waiting for your review.",
      "Semuanya selesai. PR menunggu keputusanmu.",
      "Semuanya selesai. PR menunggu persetujuan kamu.",
      "Semuanya selesai. Menunggu OK-mu untuk merge.",
      "Semuanya selesai. PR menunggu persetujuan merge dari kamu.",
      "Done. I'll wait for your approval before merging.",
      "Everything is implemented; I will wait for your go-ahead to push.",
      "Done. The pull request is waiting for a decision from you.",
      // A feature that works or runs is a result, not work in progress.
      "Fixed. The export button is now working.",
      "Implemented the parser; the old flag is still working.",
      "Fixed. The server is now running on port 3000.",
      "Fixed. The jobs are now running and finish in time.",
      "Done. The hook will report errors to stderr.",
      "There are no errors and everything is done.",
      "The docs are not done, but the parser is fixed.",
      "Why did it fail? The path was wrong. It is fixed now.",
      "`▰▰▰▰▰▰▰▰▰▰ 100% · 4/4 · done`\n\nEverything is implemented.",
    ];
    for (const message of CLAIMS) {
      test("claims: " + JSON.stringify(message), () => expect(run([EDIT], message)).toBe(REQUEST_REASON));
    }

    const OTHER = [
      "The parser is fixed. Should I also update the docs?",
      "Perbaikannya selesai. **Lanjut ke halaman berikutnya?**",
      "The migration is not done.",
      "The migration has not been fully implemented yet.",
      "It isn't fixed.",
      "Migrasinya belum selesai.",
      "Halamannya belum sepenuhnya beres.",
      "I will report once the build is done.",
      "This should be fixed in the next step.",
      "Saya lapor setelah tesnya selesai.",
      "The table uses a fixed width.",
      "I am reading the parser.",
      // An interim report must not use up the one time the session is sent back.
      "The first part is done. I am waiting for the review.",
      "Task 1 is finished; the build is still running.",
      "Bagian pertama selesai. Saya menunggu hasil review.",
      "Tes pertama beres, yang kedua masih berjalan.",
      "Task 1 is done. The full suite is running in the background; I will report when it finishes.",
      "Task 1 is done. The suite is now running.",
      "Task 1 is done. Two reviewers are still working.",
      "Task 1 is done. I will wait for the reviewer.",
      "Task 1 is done, and I'll report back with the review.",
      "Bagian 1 selesai. Tes penuh sedang berjalan.",
      "Bagian 1 selesai. Menunggu hasil review.",
      "Bagian 1 sudah saya kerjakan. Hasil review belum masuk, saya tunggu.",
      "Bagian 1 selesai. Tesnya jalan di latar belakang.",
      // The dot of a file name does not end a clause.
      "I have not verified that src/app.mjs is fixed.",
      "Saya belum memastikan README.md sudah diperbarui.",
      "The state is named `done` in the code.",
      "`▰▰▰▰▰▱▱▱▱▱ 50% · 2/4 · Task 3`\n\nTask 2 is done.",
    ];
    for (const message of OTHER) {
      test("no claim: " + JSON.stringify(message), () => expect(run([EDIT], message)).toBeNull());
    }
  });

  test("sends a session back only once", () => {
    const feedback = user("Stop hook feedback:\n" + REQUEST_REASON, { isMeta: true });
    expect(run([EDIT, feedback, user("Next: rename it"), EDIT])).toBeNull();
  });

  test("shares one block with the pass-claim check", () => {
    const reason = run([EDIT], OBSERVED_FAIL);
    expect(reason).toContain(REQUEST_REASON);
    expect(reason).toContain('does not say "exit 0"');
    // That sentence would forbid the fix the request check asks for.
    expect(reason).not.toContain("start no new work");
  });

  test("keeps the pass-claim check alone when the request check has no reason", () => {
    expect(run([user("hi")], OBSERVED_FAIL)).toBe(REASON);
  });

  describe("failures let the stop through", () => {
    test("no transcript path, a missing file, a folder", () => {
      for (const transcript_path of [undefined, "/nonexistent/t.jsonl", os.tmpdir()]) {
        expect(check({ last_assistant_message: DONE, transcript_path })).toBeNull();
      }
    });

    test("a transcript too large to read in one go", () => {
      const file = transcript([EDIT]);
      fs.truncateSync(file, 300 * 1024 * 1024);
      expect(check({ last_assistant_message: DONE, transcript_path: file, cwd: "/repo" })).toBeNull();
    });

    test("a cut line that may hold the skill load", () => {
      expect(run([EDIT, JSON.stringify(use("Skill", { skill: "vivera-ship" })).slice(0, -3)])).toBeNull();
    });

    test("an unreadable transcript does not switch off the pass-claim check", () => {
      expect(check({ last_assistant_message: OBSERVED_FAIL, transcript_path: "/nonexistent/t.jsonl" })).toBe(REASON);
    });
  });

  test("the hook process blocks through stdin", () => {
    const r = spawn(JSON.stringify({ hook_event_name: "Stop", last_assistant_message: DONE, transcript_path: transcript([EDIT]), cwd: "/repo" }));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ decision: "block", reason: REQUEST_REASON });
  });
});

describe("orchestrator frontmatter", () => {
  const text = fs.readFileSync(MASTER, "utf8");
  const fm = parse(text.slice(4, text.indexOf("\n---", 3)));
  const command = fm.hooks?.Stop?.[0]?.hooks?.[0]?.command;

  test("registers the hook on Stop", () => {
    expect(fm.hooks.Stop[0].hooks[0].type).toBe("command");
    expect(command).toContain("require-exit-code.mjs");
  });

  const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "require-exit-code-"));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
  const install = (skillsDir) => {
    const dir = path.join(skillsDir, "vivera");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(HOOK, path.join(dir, "require-exit-code.mjs"));
  };
  const payload = JSON.stringify({ hook_event_name: "Stop", last_assistant_message: OBSERVED_FAIL });
  const baseEnv = { PATH: process.env.PATH };

  test("finds the script in the project's skills directory", () => {
    const project = scratch();
    const home = scratch();
    install(path.join(project, ".claude", "skills"));
    const r = spawn(payload, { cmd: ["sh", "-c", command], env: { ...baseEnv, HOME: home, CLAUDE_PROJECT_DIR: project } });
    expect(JSON.parse(r.stdout).decision).toBe("block");
  });

  test("finds the script in the user's skills directory, also under CLAUDE_CONFIG_DIR", () => {
    const project = scratch();
    const home = scratch();
    install(path.join(home, ".claude", "skills"));
    const r = spawn(payload, { cmd: ["sh", "-c", command], env: { ...baseEnv, HOME: home, CLAUDE_PROJECT_DIR: project } });
    expect(JSON.parse(r.stdout).decision).toBe("block");

    const config = scratch();
    install(path.join(config, "skills"));
    const r2 = spawn(payload, { cmd: ["sh", "-c", command], env: { ...baseEnv, HOME: scratch(), CLAUDE_CONFIG_DIR: config, CLAUDE_PROJECT_DIR: project } });
    expect(JSON.parse(r2.stdout).decision).toBe("block");
  });

  test("lets the stop through when the script is not installed", () => {
    const r = spawn(payload, { cmd: ["sh", "-c", command], env: { ...baseEnv, HOME: scratch(), CLAUDE_PROJECT_DIR: scratch() } });
    expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });
});
