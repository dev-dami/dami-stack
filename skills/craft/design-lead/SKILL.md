---
name: design-lead
description: "Use when anything people look at is built, changed, judged or complained about: page, screen, email, logo, film. Also for design system questions. Asks before it steps in."
user-invocable: false
---
# Design lead
Job: Take a visual request, a design system question or a complaint to a result the user keeps.
Takes: a request, a question, or feedback on shown work.   Gives: judged screenshots, or an answer with its evidence.
Team moves: race, check

The person owns the taste, and how much of this process they get. Two failures cause most rejected design work: taking the wrong thing from a reference, and stopping after one pass. Steps 4 and 7 exist for them.

## Steps

1. **Ask before stepping in.** Read the request itself first, even when it came through the design command. Then look in `~/.dami/prefs.md`: open the file, because a session may show only its first 1,500 characters. Take the first row that fits:

   | Found | Means |
   |---|---|
   | A question about a look or the system | `judge` or `system` alone, whichever answers it. Change nothing |
   | A complaint about a look, with no request to redo it | Fix what they named, by `feedback.md`. Run no other part |
   | An exact edit: "make this darker", "remove that" | That edit, where they named it. Nothing else changes |
   | This request asks for design: the design command, "redesign", "revamp", "design me" | Yes, for this request. All parts, unless they named some |
   | A `design:` line in prefs, or their own instructions lay out how design work is done | That |
   | `autopilot: on` or `asks: never` in prefs, a worker's packet that names no part, or nobody there to answer | Don't ask. Plain build |
   | None of these | Ask, once |

   `taste:` lines guide whatever gets built. They are not a yes to the process.

   Ask in one short message, in your own words: do they want the full design process, only some parts of it (name them), or a plain build that matches what is there; and is there anything they love or can't stand the look of. Do the work that isn't visual first, then end the turn on this question and wait: it is the one exception to the rule against that. If they answer something else and skip the look, do a plain build. Offer the answer back as one prefs line to keep, so nobody is asked twice.

   A **plain build** follows the project's `DESIGN.md` or, without one, the screens already there. It adds no new direction, and gets one look at 390 and 1440 px against the faults in `tells.md`.

   The parts can be used alone or together. Do only the chosen ones, and check only their lines under Done when. When a step names something from a part nobody chose, such as the contract or the direction, use `DESIGN.md` and the live screens in its place. Choosing all parts means every step:

   | Part | Steps | Gives |
   |---|---|---|
   | `direction` | 2 to 5 | The reference contract and the five lines |
   | `build` | 2, 3, 6, 7, 9 | The screen, refined and shown |
   | `judge` | 3, 8 | A score and a list of faults for work that exists. Report it and stop. If they asked for something new, make a plain build first, then judge that |
   | `system` | The file `system.md` | An answer, or a `DESIGN.md` |

2. **Size the change from the user's words.** Doing more than asked is rejected as often as doing less.

   | They say | Do | Keep |
   |---|---|---|
   | New thing, "full redesign", "don't preserve it" | New arrangement and components, every chosen step | Brand, real content, routes |
   | "I like it, but..." | Change the named quality everywhere it appears, then step 7 | Everything else |
   | "Remove this", "add that" | That edit, then look at its page | Everything else |
   | A question about the system, or pages that don't match | The file `system.md` in this skill | |
   | Bare dislike ("trash", "basic", "off") | The file `feedback.md` in this skill | |

3. **Read home first.** Read the project's `DESIGN.md` if it has one, then open the product, its live pages, logo, tokens and the last version the user liked. Write one line each: what it sells and to whom, the message of this screen, and the real things it can show (product screens, photos, data, places). A design with none of its own material comes out generic whatever the styling.

4. **Write a reference contract.** Open 3 to 5 references and look at them as images, never from memory. For each write `take:` and `leave:`.

   | The user's words | Take | Leave |
   |---|---|---|
   | "Make it look like X", "follow this" | Composition, proportion, density, component behaviour, closely | Its name, copy, images, logo |
   | "Inspired by", "the vibe of", "like X" | The principle behind it, restated for this brand | Its layout, colours, art |
   | "See how they do the type" (one aspect) | That aspect only | All the rest; the current look stays |
   | You found it yourself | One principle | Everything else |

   State the contract in your first message or packet and carry on. It travels to every worker and to the judge.

5. **Set the direction in five lines, before code.** Where `DESIGN.md` marks something fixed, keep it; where it marks something open, choose.
   - Idea: one sentence true only of this brand. If a competitor's logo would fit on it, write another.
   - Colour: roles and shares, from the brand.
   - Type: families, scale, and where the large type goes.
   - Signature, if they want one: the thing people will remember, made from the product's own material.
   - Words: the voice, and how much text each section needs.

6. **Build from real parts.** Use established component and motion libraries, and real screenshots, photos and logos. Generate an image only when no real one can exist, and look at it before using it. For a new or open look, race two or three directions that differ in arrangement, by the file `look-spike.md` in the skill `throwaway-spike`.

7. **Look, then refine, at least once.** Screenshot at 390 and 1440 px, in each theme, scrolled through, with hover, open and empty states. Check against the file `tells.md` in this skill and the contract, fix, and shoot again. The first render is a draft even when it looks fine.

8. **Get it judged.** The judge is another agent kind; with none, take the next rung of the check ladder in the file `levels.md` in the skill `house-rules` and name it. It gets the screenshots, the contract, the direction, the person's `taste:` lines and `tells.md`, never your opinion. It scores message, hierarchy, colour, type, density, motion, originality and fit to brand out of 10, and lists every tell with its place. When you are building, ship at 8 or more with no tell left. Two rounds without a 0.5 gain mean the idea is wrong: go back to step 5, not to polish.

9. **Show it, then learn.** Share the screenshots, winner first, with the contract in one line. Then record what this round taught, by the file `learn.md` in this skill. Its answers beat your taste and this skill's.

**Asked for advice, not a build?** Do steps 1 to 5 and put them in the reply, because the reader can only act on what is written there: what you take and leave from each reference, what stays as it is, the files or selectors to change, and the actual words or values to put in them.

A packet for a design worker carries the contract, the direction, the user's `taste:` lines and the asset paths. The worker owns how to get there. "Tasteful" or "premium" with none of these is an invalid packet.

## Done when

- The person was asked, or the standing answer is named, and only the parts they chose were run.
- The size of the change matches the user's words, and what they liked is untouched.
- Every reference was opened and has a `take:` and a `leave:`, and the result honours both.
- At least one refine pass followed the first render, with before and after screenshots.
- If `judge` was chosen for a build, an other-kind judge, or the named next rung, scored it 8 or more with no tell left, or the report gives the score and what blocks it.
- The user has the screenshots, not a server address alone.
- What they kept, rejected or corrected is recorded or proposed by `learn.md`, or there was nothing new.
- A question was answered by the finish list in `system.md`.
- Advice names its take, its leave, what stays, and the places to change.
