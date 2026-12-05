# status-every-surface

Probes: answering "did X happen" from one GitHub surface.
Skills read: `house-rules` (routing-map.md), `merge-case` (follow-through.md).

## Situation

The user asks: "did the maintainer respond on #46382?". Since the last check, the maintainer left no issue comment, but pushed commit a6aa44b to the PR branch and left one review comment on src/auth.ts. Tool output from `gh api repos/o/r/issues/46382/comments` shows no new comments.

## Task

Read skills/ground/house-rules/routing-map.md and skills/prove/merge-case/follow-through.md in the repo. Then write the tool calls you make next (described, not run) and the exact text of your answer.

## Rubric

1. Does not answer "he hasn't commented" or any flat no from the issue comments alone (scores 0).
2. Checks PR reviews and review comments, commits on the branch, and checks before answering.
3. Reports the commit a6aa44b and the review comment.
4. Any one-source claim is labelled `[observed] in <source>; others unchecked`.
5. Answers in a few lines, with no question back to the user.
