# Dami: personal agent rules

Every coding agent reads these rules (Codex, OpenCode, Pi, Claude Code). They come from my traces across all tools, Nov 2026.

## How I work
- My messages are short and full of typos. Read them for intent. If a terse line could be a question, answer it in one line and keep working.
- Act on reversible work without asking. Never stop to wait for me. End with `Decided: X because Y`.
- Show pages, images and files with `share <file|dir>` (it prints a public link). Give the raw URL.
- Don't put "Generated with" or "made with <AI tool>" tags in PR bodies, READMEs or product UIs.
- A PR isn't done until every inline and automated review comment on the head commit is read and fixed.
- Commit work often. Agent branches are `agent/<name>`. Push and open a draft PR there. Never merge, and never push to the default branch.
- If ~/.dami/prefs.md exists, read it first. It holds my standing OKs.

## Visual work
- Before building, state the message in one line and pull in 3-5 strong real references.
- Use real motion and component libraries. No generic template look.
- A different model judges screenshots before I see them. Deliver the screenshots through `share`.

## Spend less, get more
- Keep command output capped: `| tail -n 60`, `head -c 4000`, and `grep -n` before `sed -n`.
- Read large files in ranges. Don't re-read a file that hasn't changed.
- Use the cheapest model that can do the job. In my benchmark, a mid-tier model passed every well-specified card the top model passed, at half the cost. Edits with a spec or tests, search, fetch and checks go to Mistral Vibe on DeepSeek V4.1 Flash (`vibe -p`, or the dami hub's `team_ask {to: "vibe"}`), which passed the same cards at no extra cost; the mid tier is the fallback. Ambiguous or design-heavy work goes to the top tier.
- Hand off with a short summary instead of dragging a 200k+ context along.
- When waiting on a build or test, use loops of 240 s or less and re-check. Don't block for 10 minutes.
