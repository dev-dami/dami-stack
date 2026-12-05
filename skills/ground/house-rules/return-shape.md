Report shape for workers, scouts, checkers and judges. Drop empty sections.

```markdown
---
dami: report
answers: <packet or task id>
from: <host> (<role>)
status: done | partial | blocked | failed
---
## Result     what is now true, in two lines
## Asked      1. <item>: met | partly | not. <evidence>
## Evidence   [observed] `<command>`: <result>
## Changed    branch, commits
## Needs OK   gates hit, for the lead
## Open       questions and blocked items, each with what blocks it
## Links      one raw https URL per line
```

A checker adds `## Rules findings` and `## Intent findings`, one line each: `R1 [blocker|should|nit] file:line claim. Fix: ...` (`I1` for intent). The full spec is `## report` in the file `artifacts.md` in the skill `house-rules`.
