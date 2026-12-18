#!/usr/bin/env bash
# scripts/check-cepat.sh: cheap checks the global Stop hook (~/.claude/hooks/check-cepat-stop.py)
# runs at every turn end while this repo has changes. A failing exit sends the session back to fix
# it, at most 3 times in a row.
#
# What it checks, on the files changed against origin/main (branch commits, uncommitted edits and
# untracked files; deleted, binary and empty files skipped):
#   1. conflict markers: a line that starts with seven '<', seven '>' or seven '|' followed by a space
#      (a bare '=======' line is not checked: Markdown setext headings use it).
#   2. AI attribution trailers in the commit messages of origin/main..HEAD;
#   3. secrets: when gitleaks is on PATH, the ADDED lines of the branch diff, the uncommitted diff
#      and the untracked text files (under 1 MB) go to gitleaks stdin, redacted, with
#      .gitleaks.toml when the repo has one. A false positive takes a gitleaks:allow comment;
#   4. this repo's diff gates, each well under a second: scripts/check-copy-rules.mjs,
#      check-design-tells.mjs, check-duplicate-defs.mjs and check-secrets.mjs, all --diff origin/main.
# No tests, typecheck, lint, build, install or network: the hook runs outside heavy-local-guard, so
# those stay on ma-run (rule A47) and CI. Target under 10 s, hard limit 90 s (the hook stops it).
# A cold worktree on the USB disk can spend most of that in git's first walk of the tree.
#
# Exit 0 when every check passed, 1 when any failed (the list is printed last), 2 outside git.
# Why: owner-approved plan ~/backups/claude-setup-audit-20261218/PLAN.md (M2), 2026-12-18.
# Run by hand from anywhere in the repo: bash scripts/check-cepat.sh
# Off for every repo: touch ~/.local/state/check-cepat/off
# Revert: revert the pull request that added this file; the hook skips a repo without it.
set -uo pipefail

root="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "check-cepat: not inside a git repository" >&2; exit 2; }
cd "$root" || exit 2

BASE=origin/main
GREP="$(command -pv grep)"   # GNU grep, never a wrapper earlier on PATH
BUN="$(command -v bun || echo "$HOME/.bun/bin/bun")"
failed=()
tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT
g() { git -c core.quotepath=off "$@"; }

has_base=0
if g rev-parse -q --verify "$BASE^{commit}" >/dev/null; then
  has_base=1
else
  echo "check-cepat: $BASE not found, branch commits not checked (run git fetch origin)"
fi

# Changed files, with ONE walk of the working tree (git status; on the USB disk each walk can take
# minutes when cold): uncommitted edits and untracked files, plus the branch commits from the trees.
g status --porcelain=v1 -z --untracked-files=all > "$tmp/status"
: > "$tmp/edited"
: > "$tmp/untracked"
while IFS= read -r -d '' entry; do
  xy="${entry:0:2}"
  path="${entry:3}"
  case "$xy" in
    R* | C*) IFS= read -r -d '' _ ;;   # a rename or copy is followed by its source path
  esac
  if [ "$xy" = '??' ]; then
    printf '%s\n' "$path" >> "$tmp/untracked"
  else
    printf '%s\n' "$path" >> "$tmp/edited"
  fi
done < "$tmp/status"
{
  if [ "$has_base" = 1 ]; then g diff --name-only --diff-filter=d "$BASE...HEAD"; fi
  cat "$tmp/edited" "$tmp/untracked"
} | sort -u > "$tmp/all"
sort -u -o "$tmp/untracked" "$tmp/untracked"
while IFS= read -r f; do
  if [ -f "$f" ] && [ ! -L "$f" ]; then printf '%s\0' "$f"; fi
done < "$tmp/all" | xargs -0 -r "$GREP" -Il -- '' > "$tmp/files" 2>/dev/null
nfiles="$(wc -l < "$tmp/files")"

# 1. Conflict markers.
if [ -s "$tmp/files" ]; then
  tr '\n' '\0' < "$tmp/files" | xargs -0 -r "$GREP" -nHE -- '^(<{7} |>{7} |[|]{7} )' > "$tmp/markers" 2>/dev/null
  if [ -s "$tmp/markers" ]; then
    echo "conflict markers:"
    head -n 20 "$tmp/markers" | cut -c1-200
    failed+=("conflict markers")
  fi
fi

# 2. AI attribution trailers in branch commit messages (patterns split so copy gates do not flag this file).
if [ "$has_base" = 1 ]; then
  attr='co-authored''-by:.*(claude|anthropic)|noreply@''anthropic[.]com|generated'' with [[]?claude'
  : > "$tmp/attr"
  while IFS= read -r c; do
    if g show -s --format=%B "$c" | "$GREP" -qiE -- "$attr"; then
      g log -1 --format='  %h %s' "$c" >> "$tmp/attr"
    fi
  done < <(g rev-list "$BASE..HEAD")
  if [ -s "$tmp/attr" ]; then
    echo "AI attribution in commit messages (reword them):"
    cat "$tmp/attr"
    failed+=("commit attribution")
  fi
fi

# 3. Secrets in added lines (a removed secret is not a new leak).
if command -v gitleaks >/dev/null 2>&1; then
  {
    if [ "$has_base" = 1 ]; then g diff --no-color --no-ext-diff "$BASE...HEAD"; fi
    if [ -s "$tmp/edited" ]; then
      tr '\n' '\0' < "$tmp/edited" | xargs -0 git -c core.quotepath=off --literal-pathspecs diff --no-color --no-ext-diff HEAD --
    fi
  } | awk '/^\+\+\+ /{print; next} /^\+/{print}' > "$tmp/added"
  "$GREP" -Fx -f "$tmp/untracked" "$tmp/files" 2>/dev/null | while IFS= read -r f; do
    if [ "$(stat -c %s -- "$f")" -le 1048576 ]; then
      printf '+++ b/%s\n' "$f"
      sed 's/^/+/' -- "$f"
    fi
  done >> "$tmp/added"
  cfg=()
  if [ -f .gitleaks.toml ]; then cfg=(-c .gitleaks.toml); fi
  gitleaks stdin --no-banner --redact --log-level error ${cfg[@]+"${cfg[@]}"} -f json -r "$tmp/leaks.json" < "$tmp/added"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    if [ -s "$tmp/leaks.json" ] && command -v jq >/dev/null 2>&1 && jq -e 'length > 0' "$tmp/leaks.json" >/dev/null 2>&1; then
      echo "gitleaks findings (file: rule; values redacted):"
      jq -r '.[] | [.StartLine, .RuleID] | @tsv' "$tmp/leaks.json" |
        awk -F'\t' 'NR==FNR { want[$1] = want[$1] " " $2; next }
                    /^\+\+\+ / { cur = substr($0, 7) }
                    (FNR in want) { print "  " cur ":" want[FNR] }' - "$tmp/added" | head -n 20
    else
      echo "gitleaks failed (exit $rc) or found leaks it could not report"
    fi
    failed+=("secrets (gitleaks)")
  fi
else
  echo "check-cepat: gitleaks not on PATH, secret scan skipped"
fi

# 4. This repo's own cheap diff-scoped gates.
run_gate() {
  local name="$1" out rc
  shift
  out="$(timeout 30 "$@" 2>&1 < /dev/null)"
  rc=$?
  if [ "$rc" -eq 124 ]; then
    # A cold disk can make even a cheap gate slow; a timeout is not a finding, so it does not fail.
    echo "check-cepat: $name took over 30 s and was skipped; run it by hand before the PR"
  elif [ "$rc" -ne 0 ]; then
    printf '%s (exit %s):\n' "$name" "$rc"
    printf '%s\n' "$out" | tail -n 25 | cut -c1-300
    failed+=("$name")
  fi
}
if [ "$has_base" = 1 ]; then
  run_gate copy-rules "$BUN" scripts/check-copy-rules.mjs --diff "$BASE"
  run_gate design-tells "$BUN" scripts/check-design-tells.mjs --diff "$BASE"
  run_gate duplicate-defs "$BUN" scripts/check-duplicate-defs.mjs --diff "$BASE"
  run_gate check-secrets "$BUN" scripts/check-secrets.mjs --diff "$BASE"
else
  echo "check-cepat: repo gates skipped (no $BASE)"
fi

if [ "${#failed[@]}" -gt 0 ]; then
  echo "check-cepat: FAILED ($nfiles changed text files): $(IFS=,; echo "${failed[*]}")"
  exit 1
fi
echo "check-cepat: ok ($nfiles changed text files)"
exit 0
