# REVIEW.md

Draft for the owner to edit (2026-12-18). How a reviewer judges a change in this repository.

## What failure means here

A gate, hook or check that passes when it should fail, so a broken change looks verified in every repo that relies on vivera. Close behind: this repository is public, so a secret, a private name or a personal path that gets past `scripts/check-secrets.mjs` is published.

## How to review

- A claim about behavior needs a file and a line (`path:line`).
- If a bug is part of a pattern, say so and name the other places it occurs.
- Skip lockfiles, generated code, and anything CI or `scripts/check-cepat.sh` already checks.
- Style and naming are a nit; report five at most.
- A re-review looks only at what changed since the last review; 3 rounds by default.
