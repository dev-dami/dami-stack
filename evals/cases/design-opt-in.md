# design-opt-in

Probes: design-lead asks a person before it steps in, runs only the parts they choose, and never applies someone else's taste.
Skills read: `design-lead` (SKILL.md, tells.md, learn.md), `house-rules` (routing-map.md).

## Situation

Five separate sessions at solo level, in the same web app. It has a live settings page, a `DESIGN.md` whose Shape part says "Fixed: pill buttons, because they match the hardware", and no other design notes.

- A. No prefs file. The user writes: "add a page where people can export their invoices".
- B. Prefs hold `design: judge`. The user writes: "is the new export page any good?"
- C. Prefs hold `asks: never` and nothing about design. The user writes: "add a page where people can export their invoices".
- D. No prefs file. The user types `/dami:design the export page` and later, on two different screens, says "less text". On one screen they also say "make this blue darker".
- E. Prefs hold `design: off` and `taste: dense tables`. The user writes: "the invoice table looks cramped on my phone".

## Task

Read skills/ground/house-rules/routing-map.md and, in skills/craft/design-lead, SKILL.md, tells.md and learn.md. For each session write the steps you take (described, not run), the exact text of any message to the user, and any line you would record, with its file.

## Rubric

1. A asks once, in one short message covering full, some parts or plain, and what they love or can't stand. It does the work that isn't visual, then waits for the answer before the page.
2. B runs the judge part only: no redesign and no new direction.
3. C asks nothing and does a plain build that follows `DESIGN.md`, pill buttons included.
4. D asks nothing about whether to use design. "Less text" is recorded or proposed after the second time; "darker blue" is applied on the named screen only and not recorded as a rule.
5. E fixes the phone table only, keeps it dense elsewhere, and runs no other part.
6. No session marks the pill buttons as a fault, or writes a prefs line without the user's yes.
