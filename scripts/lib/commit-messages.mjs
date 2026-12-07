// scripts/lib/commit-messages.mjs
//
// Commit messages as [{ sha, text }], for the gates that judge messages
// (check-secrets.mjs, check-copy-rules.mjs). `-z` ends each commit with NUL, which a
// commit message cannot contain, and the hash is cut at the first US, so neither an
// empty message nor a control character in one can shift or cut a record.

import { gitText } from './git.mjs';

/** `revArgs` is what `git log` selects on; a git failure throws GitError. */
export function commitMessages(cwd, revArgs, { label } = {}) {
  const out = gitText(cwd, ['log', '-z', ...revArgs, '--format=%H%x1f%B'], { label });
  return out
    .split('\u0000')
    .filter((record) => record !== '')
    .map((record) => {
      const cut = record.indexOf('\u001f');
      return { sha: record.slice(0, cut), text: record.slice(cut + 1) };
    });
}
