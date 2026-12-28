# Design system questions

For "what is my design language", "where does it conflict", "make the pages match", "which should I use", and for starting or changing a system.

1. **Measure before you judge.** Run `node <this skill>/audit.js <source folder>`: it lists colours, near-duplicate colours, type, radii, shadows, motion, tokens defined twice, tokens used but never defined, and the files with most hard-coded values. Then look at the main screens side by side at one width. Code shows what is declared; screens show what wins.
2. **Write the language as it is,** in five lines: idea, colour roles and shares, type, shape and depth, motion. Mark what is deliberate (used widely, or named as a token) and what is drift (a few places, no name).
3. **List the conflicts,** worst first. Each is one of:
   - one role, two values (two primaries, three card radii)
   - one value, two roles (the accent also means error)
   - an opt-out: a screen, theme or component living by older rules
   - two ideas: parts that are each fine and don't belong together, such as soft paper texture beside hard terminal chrome
   - a missing rule: states, dark theme, density or empty screens nobody decided
4. **Decide each one.** Give the winner and the reason: the person said so, or it serves the idea, or it has the most use, or it passes contrast. Don't hand back a menu. If two ideas are both strong, say where each one lives.
5. **Order the fixes** by what a visitor notices per hour of work: tokens, shared shell, the most visited screen, the rest. Name files.
6. **If asked to write or fix the system's document,** follow DESIGN.md, in parts, in the file `learn.md` in this skill.
7. **If asked to apply it,** change tokens first, then components, then screens, with before and after screenshots of every screen touched. Add a check that fails on new hard-coded values if the repo has a lint step.

## The answer

Lead with the one-sentence answer. Then the language in five lines, the conflicts as a table (where, conflict, keep, change), and the first three fixes. Under 40 lines. Every row cites a file and line, or a screenshot.

## Done when

- The audit ran, and screens were seen or the answer says they weren't.
- Every conflict names a place, a type from the list and one decision.
- Taste calls are labelled `[assumed]`, measured ones `[observed]`.
- No row restates a preference the user has already rejected in prefs.
