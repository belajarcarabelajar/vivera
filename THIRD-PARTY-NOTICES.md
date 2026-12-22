# Third-Party Notices

This repository includes code from the following third-party projects. This file
provides the attribution required by their licenses.

## graphify

- Location in this repo:
  - `.opencode/skills/graphify/` (SKILL.md plus the files under `references/`)
  - `.opencode/plugins/graphify.js` (OpenCode plugin)
- Upstream: https://github.com/safishamsi/graphify (canonical repository now
  maintained as https://github.com/Graphify-Labs/graphify)
- Copyright (c) 2026 Safi Shamsi
- License: MIT (dual-licensed upstream under Apache-2.0 and MIT; the MIT terms
  in `LICENSE-MIT` apply to this copy)
- Note: the skill copy in this repository is included unmodified; the OpenCode
  plugin carries local modifications for this repository and may include
  upstream code, which remains covered by the same upstream license.

Footnote: upstream license verified on 2026-10-03 from
https://github.com/safishamsi/graphify and the file `LICENSE-MIT` on branch
`v8` (fetched via https://raw.githubusercontent.com/Graphify-Labs/graphify/v8/LICENSE-MIT),
which reads "Copyright (c) 2026 Safi Shamsi" under the MIT License.

Note on the MIT License: it requires that the upstream copyright notice be kept
with substantial portions of the software. This file provides that notice for
the copies listed above.

## obra/superpowers

- Location in this repo:
  - `skills/vivera-tdd/SKILL.md`: the Iron Law line "NO PRODUCTION CODE WITHOUT A
    FAILING TEST FIRST" and the Good/Bad test-quality table are adapted from the
    superpowers `test-driven-development` skill.
  - `VIVERA.md` (Purpose line): the pipeline merges ideas from the superpowers
    `brainstorming`, `writing-plans`, `test-driven-development`, and
    `verification-before-completion` skills.
- Upstream: https://github.com/obra/superpowers
- Copyright (c) 2025 Jesse Vincent
- License: MIT

Footnote: upstream license verified on 2026-12-04 from
https://raw.githubusercontent.com/obra/superpowers/main/LICENSE, which reads
"Copyright (c) 2025 Jesse Vincent" under the MIT License.

## Pagefind

- Location: not stored in this repository. The docs site build
  (`scripts/docs-remote.sh build`) runs `bunx pagefind@1.5.2`, which writes the
  Pagefind UI (`pagefind-ui.js`, `pagefind-ui.css`), its search runtime, and the
  generated index files into `apps/docs/dist/docs/pagefind/`. Those files ship
  with the published docs site, which loads the UI from `apps/docs/assets/docs.js`.
- Upstream: https://github.com/Pagefind/pagefind (formerly
  https://github.com/CloudCannon/pagefind), npm package `pagefind` 1.5.2
- Copyright 2022 Pagefind
- License: MIT

Footnote: license verified on 2026-10-17 from
https://raw.githubusercontent.com/CloudCannon/pagefind/main/LICENSE, which reads
"Copyright 2022 Pagefind" under the MIT License, and from the npm registry entry
https://registry.npmjs.org/pagefind/1.5.2 (`"license": "MIT"`).

## Space Grotesk

- Location in this repo: `apps/docs/static/fonts/space-grotesk-v1.woff2`, with its license text beside it
  in `OFL-space-grotesk.txt`. The docs site serves both under `/docs/fonts/` and uses the font for headings.
- Upstream: https://github.com/floriankarsten/space-grotesk
- Copyright 2020 The Space Grotesk Project Authors
- License: SIL Open Font License 1.1

## Lucide

- Location in this repo: the sun icon of the theme button, inlined in `apps/docs/src/layout.rs`.
- Upstream: https://github.com/lucide-icons/lucide
- Copyright (c) 2026 Lucide Icons and Contributors
- License: ISC

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is
hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE
INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE,
DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Harvest Sprites artwork

- Location in this repo: `docs/images/sprites/`, with the pixel sources in `art/sprites/`.
- The banner and the seven portraits are original pixel art drawn for this repository and are covered by
  its MIT license. No game artwork was traced, sampled, or copied. The first original set replaced, on
  2026-10-27, game artwork from the Harvest Moon Wiki that earlier commits carried. Only the sprite names and
  their rainbow colors come from *Harvest Moon: Back to Nature*.
- The game facts on the sprites page and their sources are listed in `docs/vivera-glossary.md`.
