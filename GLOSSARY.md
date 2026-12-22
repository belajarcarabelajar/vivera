# Glossary

Technical terms of the pipeline. The Harvest Moon flavour terms live in `docs/vivera-glossary.md`.

- **Cache rebuild:** an assistant turn whose cache write exceeds half of its context on a context above 50k tokens.
- **Close-out pull request:** one pull request per repository that only flips plan status to `Complete` and ticks step boxes, for plans the owner chose to close after their work landed.
- **DONE-ASSERTED:** a plan task with no check command (an empty `skip_if` or the `false` sentinel) whose step boxes are all ticked; counted as done and labelled asserted.
- **Due list:** the landed plans that measure READY and are not kept open at their current hash.
- **False pass:** an eval attempt the scorer passes and the owner fails; a **false fail** is the reverse, an attempt the scorer fails and the owner passes.
- **First failure:** the earliest turn in a session where the pipeline went wrong; later symptoms of the same mistake are not noted.
- **Hook block:** a tool call a PreToolUse hook refused, counted per hook from the hook's script name.
- **Kept-open record:** the owner's "keep open" answer for a plan, stored with the plan's hash and a reason; it lapses when the plan text changes.
- **Look-check:** the owner looks at a finished drawing and accepts it or asks for a change, before the next drawing starts.
- **Owner label:** the owner's pass or fail verdict on one saved eval attempt, with a short reason, stored beside the scorer's verdict (`scripts/eval-label.mjs`).
- **Pixel source:** a `.px` text file in `art/` that holds one drawing as typed rows of colour letters; `scripts/pixel-art.mjs` paints it.
- **Retired rule ID:** a memory rule ID removed from its topic file and recorded in the `Retired:` line of `MEMORY.md`; never reused.
- **Rule audit:** the read-only report that lists each memory rule with its age, missing cited paths, and linking eval scenarios.
- **Same call again:** after a hook block, a later call, after the block result, in the same transcript with the same tool and input.
- **Scenario variant:** a copy of an eval scenario that differs from its base only in its prompt wording, used to measure how brittle a behaviour is to phrasing.
- **Stale handoff:** an overnight handoff that still says `Result: running` with a `Last update` older than the stale threshold.
- **Stop-hook bounce:** a final message a Stop hook sent back for a rewrite, counted per kind.
