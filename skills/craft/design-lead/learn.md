# Learn the person, and keep DESIGN.md

Taste is learned from what a person does with the work. It is never assumed, and never carried from one person's work into another's.

## What counts

| Signal | Weight |
|---|---|
| They say it as a rule: "always", "never", "I hate" | Record it now |
| They correct the same thing twice, or in two places | Record it now |
| They keep one direction over another | Record what set the two apart, if they said or it is the only difference |
| One correction on one screen | Fix it on that screen. Note it under Decided in `DESIGN.md`, marked `(once)`, if the project has that file, and wait for a second |
| Silence | Nothing |

Newer beats older. When a signal contradicts a line, replace the line; don't stack both.

## Where it goes

- **True of this project** (its colours, its type, a rule about its screens): the project's `DESIGN.md`, in the same change as the work.
- **True of this person anywhere:** a `taste:` line for `~/.dami/prefs.md`. Show them the line; their yes adds it. With no `design:` line there yet, offer one beside it that says how much process they chose, because a `taste:` line alone turns on every part.
- **How much design process they want:** a `design:` line, the same way.

Write what they want and why, in their terms: "dense tables, because people scan forty rows", not "premium feel". A public repo gets no quotes or names.

## DESIGN.md, in parts

`DESIGN.md` describes the design that is live and lets the next person build on it. Write one when a project has none and the person says yes; fix one when it disagrees with the screens. The screens win, unless the person says the file is the goal.

Each part stands alone, so someone can take the colour and leave the motion:

- **Idea, colour, type, shape, motion, words,** then one part for each component people reuse. Skip a part that has nothing to say.
- In each part: **Fixed** (what breaks the design if changed, with the reason), **Open** (what anyone may choose), and **Where** (the file and token that hold it). Values live in code; quote only the ones people look up.
- **Mixing:** which parts depend on each other, and what to check after swapping one.
- **Decided:** one dated line for each thing learned, newest first, with the reason.
- **Gaps:** where the live design breaks its own rules.

Keep Fixed short. A rule nobody can give a reason for belongs under Open.

## Done when

- Every signal from this round was recorded, proposed, or left waiting for a second one.
- No line in `DESIGN.md` disagrees with the live screens, except those listed under Gaps.
- Every Fixed line has a reason, and every part names its files.
- Nothing personal went into a public repo, and no prefs line was written without a yes.
