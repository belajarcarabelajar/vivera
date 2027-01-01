// scripts/guard-outward.test.mjs
//
// The PreToolUse guard for actions that leave the machine or destroy history. The commands in the
// tables are only read by the guard, never executed.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { refusal } from "../.claude/hooks/guard-outward.mjs";

const ROOT = path.join(import.meta.dir, "..");
const HOOK = path.join(ROOT, ".claude", "hooks", "guard-outward.mjs");
const OK = "OUTWARD_OK='yes, merge it now' ";
// The command starts in /repo, on the given branch; /main and /feature are the only other checkouts.
const judge = (command, branch) => refusal(command, "/repo", (dir) => ({ "/repo": branch, "/main": "main", "/feature": "feature" })[dir] ?? null);

// Refused on any branch: the checked-out branch here is "feature".
const REFUSED = [
  ["gh pr merge 12 --merge", "gh pr merge"],
  ["gh -R o/r pr merge 12", "gh pr merge"],
  ["gh pr view 12 && gh pr merge 12 --squash", "gh pr merge"],
  ["gh api -X PUT repos/o/r/pulls/12/merge", "gh api merge"],
  ["gh api --method=POST repos/o/r/merges", "gh api merge"],
  ["gh api repos/o/r/merges -f base=main -f head=x", "gh api merge"],
  ["gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'", "gh api merge"],
  ["gh repo delete o/r --yes", "gh repo delete"],
  ["git push origin main", "git push to the default branch"],
  ["git push -u origin master 2>&1 | tail -3", "git push to the default branch"],
  ["git push origin HEAD:main", "git push to the default branch"],
  ["git push origin feature:refs/heads/main", "git push to the default branch"],
  ["git push --all origin", "git push to the default branch"],
  ["b=main; git push origin HEAD:$b", "git push to the default branch"],
  ["git checkout main && git merge feature && git push", "git push to the default branch"],
  ["(cd /feature); cd /main && (cd /feature && git log -1); git push", "git push to the default branch"],
  ["cd /main && cd /feature && cd - && git push", "git push to the default branch"],
  ["B=$(git rev-parse --abbrev-ref HEAD); cd /main && git push origin \"HEAD:$B\"", "git push to the default branch"],
  ["gh api graphql -f query=\"$(cat <<'EOF'\nmutation { mergePullRequest(input: {}) { clientMutationId } }\nEOF\n)\"", "gh api merge"],
  ["rtk git push -f", "git push --force"],
  ["rtk proxy git push -f", "git push --force"],
  ["git push --force", "git push --force"],
  ["git push -uf origin feature", "git push --force"],
  ["git push --force-with-lease=feature:abc origin feature", "git push --force"],
  ["git push origin +feature", "git push --force"],
  ["git push --mirror backup", "git push --force"],
  ["git push origin --delete feature", "deleting a remote branch"],
  ["git push origin :feature", "deleting a remote branch"],
  ["gh pr close 12 --delete-branch", "deleting a remote branch"],
  ["git reset --hard HEAD~1", "git reset --hard"],
  ["cd /tmp/x; git -C sub reset --hard", "git reset --hard"],
  ["git clean -fdx", "git clean -f"],
  ["git branch -D feature", "git branch -D"],
  ["git branch --delete --force feature", "git branch -D"],
  ["git reflog expire --expire=now --all", "git reflog expire"],
  ["git filter-branch --tree-filter true", "git filter-branch"],
  ["git update-ref -d refs/heads/x", "git update-ref -d"],
  ["sudo -u me /usr/bin/git push -f", "git push --force"],
  ["timeout 30 git push -f", "git push --force"],
  ["bash -lc 'git push -f'", "git push --force"],
  ["(cd /x && git push -f)", "git push --force"],
  ["if true; then git push -f; fi", "git push --force"],
  ["out=$(git push -f 2>&1)", "git push --force"],
  ['echo "$(git push -f)"', "git push --force"],
  ["echo `git push -f`", "git push --force"],
  ["git \\\n  push -f", "git push --force"],
  ["cat <<'EOF'\ntext\nEOF\ngit push -f", "git push --force"],
  ["echo $((1 << 2))\ngit push -f", "git push --force"],
];

const ALLOWED = [
  "git status",
  "git diff origin/main...HEAD",
  "git log --oneline -5 main",
  "git add -A && git commit -m 'feat: x'",
  "git fetch origin main",
  "git merge origin/main",
  "git push",
  "git push -u origin HEAD",
  "git push -u origin feature 2>&1 | tail -3",
  "git push origin main:feature",
  "(cd /main && git log -1); git push",
  "x=$(cd /main && git log -1); git push",
  "bash -c 'cd /main && git log -1'; git push",
  "cd /main && cd - && git push",
  "git checkout main && git pull && git checkout - && git push",
  "git push -o ci.force origin feature",
  "git push --dry-run origin main",
  "git push origin v1.2.0",
  "git reset HEAD file.txt",
  "git reset --soft HEAD~1",
  "git clean -nfd",
  "git clean --dry-run -f",
  "git branch -d merged",
  "git branch --list 'D*'",
  "git reflog",
  "git update-ref refs/heads/x HEAD",
  "git stash list",
  "gh pr create --title merge --body 'run gh pr merge later'",
  "gh pr merge 12 --disable-auto",
  "gh pr view 12 --json state",
  "gh api repos/o/r/pulls/12/merge",
  "gh repo view o/r",
  "echo git push --force",
  "rg -n 'git reset --hard' docs",
  "git commit -m 'refuse git push --force; git reset --hard'",
  "git commit -F - <<'EOF'\ngit push --force\ngh pr merge 1\nEOF",
  "git commit -m \"$(cat <<'EOF'\nguard: say \"no\" to\ngit push --force origin main\nEOF\n)\"",
  "ls # git push --force",
  "command -v git",
];

describe("refused", () => {
  for (const [command, label] of REFUSED) test(command, () => expect(judge(command, "feature")).toBe(label));

  for (const command of [
    "git push", "git push origin", "git push -u origin HEAD", "git push origin $(git branch --show-current)",
    'git push origin "HEAD:`git branch --show-current`"', "git checkout . && git push", "git checkout HEAD && git push",
    "(cd /feature && git log -1); git push", 'cd "$(git rev-parse --show-toplevel)" && git push',
    'cd "$WORKTREE" && git push', "git checkout -b x && git checkout - && git push", "(git checkout feature); git push",
    'git -C "$(git rev-parse --show-toplevel)" push', "git push origin $(git rev-parse --abbrev-ref @)", "git checkout -b; git push",
  ]) {
    test("on main: " + command, () => expect(judge(command, "main")).toBe("git push to the default branch"));
  }
});

describe("allowed", () => {
  for (const command of ALLOWED) test(command, () => expect(judge(command, "feature")).toBeNull());

  for (const command of ["git push --tags", "git push -h", "git push origin feature", "git switch -c feature && git push -u origin HEAD", 'TAG=$(cat VERSION); git push origin "$TAG"', "git checkout feature && git push"]) {
    test("on main: " + command, () => expect(judge(command, "main")).toBeNull());
  }
});

describe("the user's words let one command through", () => {
  test("as a prefix of the command itself, also before bash -c and after a wrapper", () => {
    for (const command of ["gh pr merge 12", "bash -c 'git push -f'"]) expect(judge(OK + command, "feature")).toBeNull();
    expect(judge("env " + OK + "git push -f", "feature")).toBeNull();
  });

  test("not when shorter than 8 characters, empty padding, the placeholder of the message, or a command's output", () => {
    for (const words of ["'yes'", "'          '", "'<words>'", '"$(cat words.txt)"']) {
      expect(judge("OUTWARD_OK=" + words + " git push -f", "feature")).toBe("git push --force");
    }
  });

  test("not for the next command on the line, and not as a separate assignment", () => {
    expect(judge(OK + "git push -f && gh pr merge 12", "feature")).toBe("gh pr merge");
    expect(judge(OK.trim() + "; git push -f", "feature")).toBe("git push --force");
    expect(judge("export " + OK.trim() + " && git push -f", "feature")).toBe("git push --force");
  });
});

describe("the hook process", () => {
  const made = [];
  afterAll(() => {
    for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
  });
  const scratch = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-outward-"));
    made.push(dir);
    return dir;
  };
  // A clean environment: a GIT_DIR from a surrounding git hook would answer for the wrong repository.
  const run = (stdin, { cmd = ["bun", HOOK], env = {} } = {}) => {
    const r = Bun.spawnSync(cmd, { stdin: Buffer.from(stdin), env: { PATH: process.env.PATH, HOME: os.homedir(), ...env } });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };
  const payload = (command, cwd = ROOT) => JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd });

  test("exits 2 and says how to go on", () => {
    const r = run(payload("gh pr merge 12"));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("gh pr merge");
    expect(r.stderr).toContain("OUTWARD_OK=");
    expect(r.stderr).toContain("ask the user");
  });

  test("reads the checked-out branch of the directory the push runs in", () => {
    const dir = scratch();
    for (const branch of ["main", "feature"]) {
      expect(run("", { cmd: ["git", "init", "-q", "-b", branch, path.join(dir, branch)] }).code).toBe(0);
    }
    expect(run(payload("git push", path.join(dir, "main"))).code).toBe(2);
    expect(run(payload("git push", path.join(dir, "feature"))).code).toBe(0);
    expect(run(payload("cd ../main && git push", path.join(dir, "feature"))).code).toBe(2);
    expect(run(payload("git -C ../feature push", path.join(dir, "main"))).code).toBe(0);
  });

  test("tells a path from a branch in git checkout, and knows the branch before", () => {
    const dir = scratch();
    const git = (...args) => run("", { cmd: ["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args] });
    fs.writeFileSync(path.join(dir, "notes.md"), "x\n");
    for (const args of [["init", "-q", "-b", "main"], ["add", "."], ["commit", "-qm", "x"], ["checkout", "-qb", "feature"]]) {
      expect(git(...args).code).toBe(0);
    }
    expect(run(payload("git checkout notes.md && git push", dir)).code).toBe(0);
    expect(run(payload("git checkout - && git push", dir)).code).toBe(2);
    expect(git("checkout", "-q", "main").code).toBe(0);
    expect(run(payload("git checkout notes.md && git push", dir)).code).toBe(2);
    expect(run(payload("git checkout feature && git push", dir)).code).toBe(0);
  });

  test("input it cannot use lets the call through without a word", () => {
    for (const stdin of ["", "not json", "null", "{}", JSON.stringify({ tool_input: { command: 7 } })]) {
      expect(run(stdin)).toEqual({ code: 0, stdout: "", stderr: "" });
    }
  });

  test("a command its reader fails on is allowed, with one line that says so", () => {
    const r = run(payload("$(".repeat(200_000) + "git push -f"));
    expect(r.code).toBe(0);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("was not checked");
  });

  describe("registered by the orchestrator skill", () => {
    const text = fs.readFileSync(path.join(ROOT, "VIVERA.md"), "utf8");
    const entry = parse(text.slice(4, text.indexOf("\n---", 3))).hooks.PreToolUse?.[0];
    const command = entry?.hooks[0].command;
    const install = (base) => {
      const dir = path.join(base, "skills", "vivera");
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(HOOK, path.join(dir, "guard-outward.mjs"));
    };

    test("for Bash and Monitor", () => {
      expect(entry?.matcher).toBe("Bash|Monitor");
      expect(entry?.hooks[0].type).toBe("command");
    });

    for (const where of ["project", "home", "config"]) {
      test("runs the single copied file from the " + where + " directory", () => {
        const dirs = { project: scratch(), home: scratch(), config: scratch() };
        install(where === "config" ? dirs.config : path.join(dirs[where], ".claude"));
        const env = { HOME: dirs.home, CLAUDE_PROJECT_DIR: dirs.project, ...(where === "config" && { CLAUDE_CONFIG_DIR: dirs.config }) };
        expect(run(payload("gh pr merge 12"), { cmd: ["sh", "-c", command], env }).code).toBe(2);
      });
    }

    test("allows everything when the script is not installed", () => {
      const env = { HOME: scratch(), CLAUDE_PROJECT_DIR: scratch() };
      expect(run(payload("gh pr merge 12"), { cmd: ["sh", "-c", command], env }).code).toBe(0);
    });
  });
});
