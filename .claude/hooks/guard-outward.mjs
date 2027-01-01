#!/usr/bin/env bun
// .claude/hooks/guard-outward.mjs
//
// PreToolUse hook for Bash and Monitor, registered by the vivera skill: an action that reaches
// other people or destroys history waits for the user's own words. Exit 2 refuses the call and
// shows stderr to the model; exit 0 allows it. It is a seat belt for a hasty agent, not a sandbox.
//
// Refused: gh pr merge and gh api calls that merge, a push to main or master, any force push,
// deleting a remote branch, git reset --hard, git clean -f, git branch -D, git reflog expire,
// git filter-branch, git update-ref -d, gh repo delete.
// The way through is OUTWARD_OK='<the user's words>' in front of that one command. The hook only
// counts the characters; it cannot know who said them.
//
// Self-contained because copy mode installs each hook as one file, so an import of a sibling would
// break there, and block-git-writes.mjs acts as soon as it is imported. The reader below also
// differs from that one: it follows $( ) and backticks, so a commit message built with
// "$(cat <<'EOF' ...)" stays text while a push inside a substitution is seen.
//
// Does not catch: git run by a script or another program, an alias or a function, text piped or
// redirected into a shell, a command sent over ssh, a $( ) inside a heredoc body, a target held in
// a variable this command line does not set or printed by another program, a default branch with
// another name, an upstream or push config that sends a bare push elsewhere, a shortened long
// option (--forc), a git checkout of a deleted file, which looks like a branch switch, a switch
// followed by a cd into a subfolder, and other gh api writes, such as moving or deleting a ref.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DEFAULT_BRANCHES = ["main", "master"];
const MIN_CONSENT = 8;
const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s;
const LEADING = new Set(["{", "}", "!", "if", "then", "else", "elif", "do", "while", "until"]);
const WRAPPERS = new Set([
  "time", "nohup", "exec", "command", "builtin", "env", "sudo", "doas", "xargs", "timeout", "nice",
  "ionice", "stdbuf", "flock", "setsid", "taskset", "chrt", "rtk",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const TARGETS = new Set(["git", "gh", "eval", ...SHELLS]);
// Options that take a separate value, so the value is not read as a branch or as more flags.
const GIT_GLOBALS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path"];
const VALUED = {
  push: ["-o", "--push-option", "--receive-pack", "--exec", "--repo"],
  clean: ["-e", "--exclude"],
  branch: ["-u", "--set-upstream-to"],
  "update-ref": ["-m"],
};
// The names and lookups that stand for the checked-out branch.
const HERE = /^(?:HEAD|@|\$\(\s*git (?:-C \S+ )?(?:branch --show-current|(?:rev-parse --abbrev-ref|symbolic-ref (?:-q )?--short) (?:HEAD|@))(?: 2>\/dev\/null)?\s*\))$/;
const HEREDOC = /<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|()<>'"\\])+)/y;

// Splits a command line into commands, each an array of words, in the order the shell runs them.
// Redirections, comments and heredoc bodies are dropped; the body of $( ), backticks and ( )
// becomes commands between "(" and ")", and a word keeps the source of its substitution.
function readCommandLine(src) {
  const commands = [];

  function read(start, closer) {
    if (closer) commands.push("(");
    let i = start;
    let words = [];
    let word = null;
    let isRedirectTarget = false;
    const heredocs = [];
    const add = (text) => {
      word = (word ?? "") + text;
    };
    const endWord = () => {
      if (word === null) return;
      if (!isRedirectTarget) words.push(word);
      isRedirectTarget = false;
      word = null;
    };
    const endCommand = () => {
      endWord();
      isRedirectTarget = false;
      if (words.length) commands.push(words);
      words = [];
    };
    // The index after the substitution that starts at "at", or 0 when none starts there.
    const substitution = (at) => {
      if (src.startsWith("$((", at)) {
        const end = src.indexOf("))", at);
        add("0");
        return end < 0 ? at + 3 : end + 2;
      }
      if (src.startsWith("$(", at)) {
        const end = read(at + 2, ")");
        add(src.slice(at, end));
        return end;
      }
      if (src[at] !== "`") return 0;
      let end = at + 1;
      while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
      commands.push("(", ...readCommandLine(src.slice(at + 1, end)), ")");
      add("$(" + src.slice(at + 1, end) + ")");
      return end + 1;
    };

    while (i < src.length) {
      const c = src[i];
      const after = substitution(i);
      if (after) i = after;
      else if (c === closer) break;
      else if (c === "\\") {
        if (src[i + 1] !== "\n") add(src[i + 1] ?? "");
        i += 2;
      } else if (c === "'") {
        const end = src.indexOf("'", i + 1);
        add(src.slice(i + 1, end < 0 ? src.length : end));
        i = end < 0 ? src.length : end + 1;
      } else if (c === "$" && src[i + 1] === "'") {
        let end = i + 2;
        while (end < src.length && src[end] !== "'") end += src[end] === "\\" ? 2 : 1;
        add(src.slice(i + 2, end).replace(/\\(.)/gs, (_, e) => (e === "n" ? "\n" : e)));
        i = end + 1;
      } else if (c === "$" && src[i + 1] === '"') i++;
      else if (c === '"') {
        add("");
        i++;
        while (i < src.length && src[i] !== '"') {
          const inner = substitution(i);
          if (inner) i = inner;
          else if (src[i] === "\\" && '$`"\\\n'.includes(src[i + 1])) {
            if (src[i + 1] !== "\n") add(src[i + 1]);
            i += 2;
          } else add(src[i++]);
        }
        i++;
      } else if (c === " " || c === "\t" || c === "\r") {
        endWord();
        i++;
      } else if (c === "#" && word === null) {
        while (i < src.length && src[i] !== "\n") i++;
      } else if (c === "\n") {
        endCommand();
        i++;
        for (const { strip, delimiter } of heredocs.splice(0)) {
          while (i < src.length) {
            const newline = src.indexOf("\n", i);
            const end = newline < 0 ? src.length : newline;
            const line = src.slice(i, end);
            i = end + 1;
            if ((strip ? line.replace(/^\t+/, "") : line) === delimiter) break;
          }
        }
      } else if ((c === "<" || c === ">") && src[i + 1] === "(") {
        add("$()");
        i = read(i + 2, ")");
      } else if (c === "<" || c === ">") {
        if (/^\d+$/.test(word ?? "")) word = null;
        endWord();
        HEREDOC.lastIndex = i;
        const heredoc = HEREDOC.exec(src);
        if (heredoc) {
          heredocs.push({ strip: heredoc[1] === "-", delimiter: heredoc[2].replace(/['"\\]/g, "") });
          i += heredoc[0].length;
        } else {
          i += /^(?:<<<|[<>][>&|]?)/.exec(src.slice(i, i + 3))[0].length;
          isRedirectTarget = true;
        }
      } else if (c === "&" && src[i + 1] === ">") i++;
      else if (c === "(" && src[i + 1] === "(" && word === null) {
        const end = src.indexOf("))", i);
        i = end < 0 ? i + 2 : end + 2;
      } else if (c === "(") {
        endCommand();
        i = read(i + 1, ")");
      } else if (";|&)".includes(c)) {
        endCommand();
        i++;
      } else {
        add(c);
        i++;
      }
    }
    endCommand();
    if (closer) commands.push(")");
    return i + 1;
  }

  read(0);
  return commands;
}

// Flags as a set of names, one per letter of a short cluster, and the words that are not flags.
function readOptions(args, valued = []) {
  const flags = new Set();
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      flags.add(a.split("=")[0]);
      if (valued.includes(a)) i++;
    } else if (a.startsWith("-") && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        flags.add("-" + a[k]);
        if (!valued.includes("-" + a[k])) continue;
        if (k === a.length - 1) i++;
        break;
      }
    } else pos.push(a);
  }
  return { flags, pos };
}

const tildePath = (p) => p.replace(/^~(?=\/|$)/, () => homedir());

function checkedOutBranch(dir, ref = "HEAD") {
  const ask = ref === "HEAD" ? ["symbolic-ref", "--short", "-q"] : ["rev-parse", "--abbrev-ref"];
  const r = spawnSync("git", ["-C", dir, ...ask, ref], { encoding: "utf8", timeout: 2000 });
  return r.stdout?.trim() || null;
}

function pushLabel({ flags, pos }, currentBranch) {
  const has = (...names) => names.some((n) => flags.has(n));
  const refspecs = pos.slice(1);
  if (has("-n", "--dry-run")) return null;
  if (has("-f", "--force", "--force-with-lease", "--mirror") || refspecs.some((r) => r.startsWith("+"))) return "git push --force";
  if (has("-d", "--delete", "--prune") || refspecs.some((r) => /^:./.test(r))) return "deleting a remote branch";
  if (!refspecs.length && has("--tags")) return null;
  const toDefault = (refspec) => {
    const target = refspec.split(":").pop();
    return DEFAULT_BRANCHES.includes((HERE.test(target) ? currentBranch() : target)?.replace(/^(?:refs\/)?heads\//, ""));
  };
  // A lone ":" pushes every branch that exists on both sides.
  const hit = has("--all", "--branches") || refspecs.includes(":") || (refspecs.length ? refspecs : ["HEAD"]).some(toDefault);
  return hit ? "git push to the default branch" : null;
}

function ghLabel(args) {
  const { flags, pos } = readOptions(args, ["-R", "--repo", "--hostname"]);
  const verb = pos.slice(0, 2).join(" ");
  if (args.some((a) => /^(?:-h|--help|--disable-auto)$/.test(a))) return null;
  if (verb === "pr merge" || verb === "repo delete") return "gh " + verb;
  if (verb === "pr close" && (flags.has("-d") || flags.has("--delete-branch"))) return "deleting a remote branch";
  if (pos[0] !== "api") return null;
  if (args.includes("graphql") && args.some((a) => /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/.test(a))) return "gh api merge";
  const method = /(?:^| )(?:-X|--method)[ =]?(\w+)/.exec(args.join(" "))?.[1].toUpperCase();
  // Without a method, gh api sends GET, or POST as soon as a field is given.
  const writes = method ? method !== "GET" : args.some((a) => /^(?:-[fF]|--(?:raw-)?field|--input)/.test(a));
  const mergePath = args.some((a) => /(?:^|\/)repos\/.+\/(?:pulls\/[^/]+\/merge|merges)$/.test(a));
  return writes && mergePath ? "gh api merge" : null;
}

// Names the action to refuse, or null. branchOf(dir) gives the branch checked out in dir, and
// branchOf(dir, "@{-1}") the one before it.
export function refusal(command, cwd, branchOf = checkedOutBranch) {
  // switched: per directory, the branch this command line put there and the one before it.
  let shell = { dir: cwd, back: cwd, vars: new Map([["HOME", homedir()]]), switched: new Map() };
  const outer = [];

  const fill = (word) => {
    const whole = /^\$(?:(\w+)|\{(\w+)\})$/.exec(word);
    const text = word.replace(/\$(?:(\w+)|\{(\w+)\})/g, (raw, a, b) => shell.vars.get(a ?? b) ?? raw);
    return whole && text !== word && !text.includes("$(") ? text.split(/\s+/).filter(Boolean) : [text];
  };

  function gitLabel(args) {
    let repo = shell.dir;
    let k = 0;
    while (args[k]?.startsWith("-")) {
      if (args[k] === "-C" && !args[k + 1]?.includes("$")) repo = path.resolve(repo, tildePath(args[k + 1] ?? ""));
      k += GIT_GLOBALS.includes(args[k]) ? 2 : 1;
    }
    const [sub, ...rest] = args.slice(k);
    const options = readOptions(rest, VALUED[sub]);
    const { flags, pos } = options;
    if (rest.some((a) => /^(?:-h|--help)$/.test(a))) return null;
    const forced = flags.has("-f") || flags.has("--force");
    switch (sub) {
      case "checkout":
      case "switch": {
        const [now, before] = shell.switched.get(repo) ?? [branchOf(repo), branchOf(repo, "@{-1}")];
        const made = rest.findIndex((a) => /^(?:-[bBcC]|--(?:force-)?create|--orphan)$/.test(a));
        const to = (made >= 0 ? rest[made + 1] : pos.length === 1 && !rest.includes("--") && pos[0]) || ".";
        // git checkout also takes a path, which leaves the branch as it is.
        const isPath = HERE.test(to) || (sub === "checkout" && existsSync(path.resolve(repo, to)));
        if (to === "-") shell.switched.set(repo, [before, now]);
        else if (to !== "." && (made >= 0 || !isPath)) shell.switched.set(repo, [to, now]);
        return null;
      }
      case "push":
        return pushLabel(options, () => (shell.switched.get(repo) ?? [branchOf(repo)])[0]);
      case "reset":
        return flags.has("--hard") ? "git reset --hard" : null;
      case "clean":
        return forced && !flags.has("-n") && !flags.has("--dry-run") ? "git clean -f" : null;
      case "branch":
        return flags.has("-D") || (forced && (flags.has("-d") || flags.has("--delete"))) ? "git branch -D" : null;
      case "reflog":
        return pos[0] === "expire" ? "git reflog expire" : null;
      case "update-ref":
        return flags.has("-d") ? "git update-ref -d" : null;
      case "filter-branch":
        return "git filter-branch";
      default:
        return null;
    }
  }

  function judge(words, allowed) {
    let consent = allowed;
    let isWrapped = false;
    let i = 0;
    for (; i < words.length; i++) {
      const set = ASSIGNMENT.exec(words[i]);
      const name = path.basename(words[i]);
      if (set) consent ||= set[1] === "OUTWARD_OK" && !set[2].includes("$(") && set[2].trim().length >= MIN_CONSENT;
      else if (WRAPPERS.has(name)) isWrapped = true;
      else if (!LEADING.has(name) && !(isWrapped && !TARGETS.has(name))) break;
    }
    if (i === words.length) return null;
    const name = path.basename(words[i]);
    const args = words.slice(i + 1);
    if (name === "cd") {
      const to = args.find((a) => a === "-" || !a.startsWith("-")) ?? "~";
      const dir = to === "-" ? shell.back : path.resolve(shell.dir, tildePath(to));
      if (!to.includes("$")) Object.assign(shell, { dir, back: shell.dir });
      return null;
    }
    if (name === "eval") return scan(args.join(" "), consent);
    if (SHELLS.has(name)) {
      const flag = args.findIndex((a) => /^-[A-Za-z]*c$/.test(a));
      return flag < 0 ? null : scan("( " + (args[flag + 1] ?? "") + "\n)", consent);
    }
    const label = name === "git" ? gitLabel(args) : name === "gh" ? ghLabel(args) : null;
    return consent ? null : label;
  }

  function scan(src, consent) {
    for (const raw of readCommandLine(src)) {
      if (raw === "(") {
        outer.push(shell);
        shell = { ...shell, vars: new Map(shell.vars), switched: new Map(shell.switched) };
      } else if (raw === ")") shell = outer.pop();
      if (typeof raw === "string") continue;
      const words = raw.flatMap(fill);
      const assigned = (words[0] === "export" ? words.slice(1) : words).map((w) => ASSIGNMENT.exec(w));
      if (assigned.every(Boolean)) for (const [, name, value] of assigned) shell.vars.set(name, value);
      const label = judge(words, consent);
      if (label) return label;
    }
    return null;
  }

  return scan(command, false);
}

if (import.meta.main) {
  let input;
  try {
    input = JSON.parse(await Bun.stdin.text());
  } catch {
    process.exit(0);
  }
  const command = input?.tool_input?.command;
  if (typeof command !== "string") process.exit(0);
  let label = null;
  try {
    label = refusal(command, input.cwd ?? process.cwd());
  } catch (error) {
    console.error("guard-outward could not read this command, so it was not checked: " + error.message);
  }
  if (label) {
    console.error(
      "Refused: " + label + ". Only when the user asked for exactly this action, put OUTWARD_OK='<words>' in front of " +
        "this one command, quoting the user (" + MIN_CONSENT + " characters or more). Otherwise ask the user first.",
    );
    process.exit(2);
  }
  process.exit(0);
}
