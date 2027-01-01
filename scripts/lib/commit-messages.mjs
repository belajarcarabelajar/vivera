// scripts/lib/commit-messages.mjs
//
// Commits as [{ sha, author, committer, text }], for the gates that judge messages
// (check-secrets.mjs, check-copy-rules.mjs). `-z` ends each commit with NUL, which a
// commit message cannot contain, and the three fields before the message are cut at the first three USs, so neither an
// empty message nor a control character in one can shift or cut a record.

import { gitText } from './git.mjs';

/** `revArgs` is what `git log` selects on; a git failure throws GitError. */
export function commitMessages(cwd, revArgs, { label } = {}) {
  const out = gitText(cwd, ['log', '-z', ...revArgs, '--format=%H%x1f%an <%ae>%x1f%cn <%ce>%x1f%B'], { label });
  return out
    .split('\u0000')
    .filter((record) => record !== '')
    .map((record) => {
      const [sha, author, committer, ...text] = record.split('\u001f');
      return { sha, author, committer, text: text.join('\u001f') };
    });
}
