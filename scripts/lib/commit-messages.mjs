// scripts/lib/commit-messages.mjs
//
// Commits as [{ sha, author, committer, text }], for the gates that judge messages
// (check-secrets.mjs, check-copy-rules.mjs). NUL ends every field and every commit,
// and neither a name nor a message can contain it, so an empty message or a control
// character cannot shift or cut a record.

import { gitText } from './git.mjs';

/** `revArgs` is what `git log` selects on; a git failure throws GitError. */
export function commitMessages(cwd, revArgs, { label } = {}) {
  const fields = gitText(cwd, ['log', '-z', ...revArgs, '--format=%H%x00%an <%ae>%x00%cn <%ce>%x00%B'], { label }).split('\u0000');
  const commits = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [sha, author, committer, text] = fields.slice(i, i + 4);
    commits.push({ sha, author, committer, text });
  }
  return commits;
}
