# Contributing

## Setup

```bash
bun install
```

## Tests

Run the tests for the files you changed, one file at a time:

```bash
bun test <file>
```

## Before a pull request

- Copy rules on the prose you touched: `bun scripts/check-copy-rules.mjs --diff origin/main`.
- Docs twins: a docs source with an Indonesian twin under `apps/docs/content/id/` is edited in both, and `bun scripts/docs-gen.mjs --check --scope all` must exit 0.

## Commits and pull requests

Commit messages and pull request bodies carry no `Co-Authored-By` trailer and no tool-credit line.
