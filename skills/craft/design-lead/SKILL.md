---
name: design-lead
description: "Use when anything people look at is built, changed, judged or complained about: page, app screen, email, logo, film. Also for design system, token and colour questions."
user-invocable: false
---
# Design lead
Job: Take a visual request, a design system question or a complaint to a result the user keeps.
Takes: a request, a question, or feedback on shown work.   Gives: judged screenshots, or an answer with its evidence.
Team moves: race, check

Two failures cause most rejected design work: taking the wrong thing from a reference, and stopping after one pass. Steps 3 and 6 exist for them.

## Steps

1. **Size the change from the user's words.** Doing more than asked is rejected as often as doing less.

   | They say | Do | Keep |
   |---|---|---|
   | New thing, "full redesign", "don't preserve it" | New arrangement and components, all steps | Brand, real content, routes |
   | "I like it, but..." | Change the named quality everywhere it appears, then steps 6 and 7 | Everything else |
   | "Remove this", "add that" | That edit, then look at its page | Everything else |
   | A question about the system, or pages that don't match | The file `system.md` in this skill | |
   | Bare dislike ("trash", "basic", "off") | The file `feedback.md` in this skill | |

2. **Read home first.** Open the product, its live pages, logo, tokens and the last version the user liked. Write one line each: what it sells and to whom, the message of this screen, and the real things it can show (product screens, photos, data, places). A design with none of its own material comes out generic whatever the styling.

3. **Write a reference contract.** Open 3 to 5 references and look at them as images, never from memory. For each write `take:` and `leave:`.

   | The user's words | Take | Leave |
   |---|---|---|
   | "Make it look like X", "follow this" | Composition, proportion, density, component behaviour, closely | Its name, copy, images, logo |
   | "Inspired by", "the vibe of", "like X" | The principle behind it, restated for this brand | Its layout, colours, art |
   | "See how they do the type" (one aspect) | That aspect only | All the rest; the current look stays |
   | You found it yourself | One principle | Everything else |

   State the contract in your first message or packet and carry on. It travels to every worker and to the judge.

4. **Set the direction in five lines, before code.**
   - Idea: one sentence true only of this brand. If a competitor's logo would fit on it, write another.
   - Colour: roles and shares (about 60, 30 and 10), from the brand.
   - Type: families, scale, and where the large type goes.
   - Signature: the one thing people will remember, usually interactive or moving, made from the product's own material.
   - Words: a limit per section. Show it before you say it.

5. **Build from real parts.** Use established component and motion libraries, and real screenshots, photos and logos. Generate an image only when no real one can exist, and look at it before using it. For a new or open look, race two or three directions that differ in arrangement, by the file `look-spike.md` in the skill `throwaway-spike`.

6. **Look, then refine, at least once.** Screenshot at 390 and 1440 px, in each theme, scrolled through, with hover, open and empty states. Check against the file `tells.md` in this skill and the contract, fix, and shoot again. The first render is a draft even when it looks fine.

7. **Get it judged.** The judge is another agent kind; with none, take the next rung of the check ladder in the file `levels.md` in the skill `house-rules` and name it. It gets the screenshots, the contract, the direction and `tells.md`, never your opinion. It scores message, hierarchy, colour, type, density, motion, originality and fit to brand out of 10, and lists every tell with its place. Ship at 8 or more with no tell left. Two rounds without a 0.5 gain mean the idea is wrong: go back to step 4, not to polish.

8. **Show it, then learn.** Share the screenshots, winner first, with the contract in one line. Lasting preferences the user states go to prefs as `taste:` lines.

**Asked for advice, not a build?** Do steps 1 to 4 and put them in the reply, because the reader can only act on what is written there: what you take and leave from each reference, what stays as it is, the files or selectors to change, and the actual words or values to put in them.

A packet for a design worker carries the contract, the direction, the user's `taste:` lines and the asset paths. The worker owns how to get there. "Tasteful" or "premium" with none of these is an invalid packet.

## Done when

- The size of the change matches the user's words, and what they liked is untouched.
- Every reference was opened and has a `take:` and a `leave:`, and the result honours both.
- At least one refine pass followed the first render, with before and after screenshots.
- An other-kind judge, or the named next rung, scored it 8 or more with no tell left, or the report gives the score and what blocks it.
- The user has the screenshots, not a server address alone.
- A question was answered by the finish list in `system.md`.
- Advice names its take, its leave, what stays, and the places to change.
