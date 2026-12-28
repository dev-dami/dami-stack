# Dami: personal agent rules

Every coding agent reads these rules (Codex, OpenCode, Pi, Claude Code).

## How I work
- My messages are short and full of typos. Read them for intent. If a terse line could be a question, answer it in one line and keep working.
- Act on reversible work without asking. Never stop to wait for me. End with `Decided: X because Y`.
- Show pages, images and files with `share <file|dir>` (it prints a public link). Give the raw URL.
- No "Generated with" or "made with <AI tool>" tags and no session links in PR bodies, commits, READMEs or product UIs.
- A PR isn't done until every inline and automated review comment on the head commit is read and fixed.
- On agent branches (`agent/<name>`) commit each working step, at least every 10 minutes. Push and open the PR ready for review once checks pass, a draft only if I or the repo ask, and it stays one. Never merge, and never push to the default branch.
- Fix known in-scope issues instead of listing them. Before saying a tool can't do something, check its `--help` or docs.
- When I ask for sub-agents, you orchestrate: delegate each part, don't do it by hand.
- If ~/.dami/prefs.md exists, read it first. It holds my standing OKs.

## Visual work
- Before building, state the message in one line and pull in 3-5 strong real references.
- Use real motion and component libraries. No generic template look.
- A different model judges screenshots before I see them. Deliver the screenshots through `share`.

## Spend less, get more
- Keep command output capped: `| tail -n 60`, `head -c 4000`, and `grep -n` before `sed -n`.
- Read large files in ranges. Don't re-read a file that hasn't changed.
- Use the cheapest model that can do the job. A mid-tier model passed every well-specified card the top model did, at half the cost. Edits with a spec or tests, search, fetch and checks go to Mistral Vibe on DeepSeek V4.1 Flash (`vibe -p`, or the dami hub's `team_ask {to: "vibe"}`), which passed the same cards at no extra cost; the mid tier is the fallback. Ambiguous or design-heavy work goes to the top tier.
- Past 200k context, hand off with a short summary.
- When waiting on a build or test, use loops of 240 s or less and re-check. Don't block for 10 minutes.
