---
name: full-slice
description: "Use when a feature crosses data, server and screen, a mock UI must become real, or a page needs a backend. Not for work inside one layer."
user-invocable: false
---
# Full slice
Job: Ship one user-visible feature through data, server and screen, working for real.
Takes: a feature, or a screen that runs on fake data.   Gives: a commit whose flow was driven end to end.
Team moves: dispatch, check

Work in vertical slices: one action a user can finish, through every layer, before the next. Three finished layers with no working action is the usual way this goes wrong.

## Steps

1. **Name the action** a user can finish ("an admin schedules an email and sees it send"), and who may do it. Find the nearest feature the repo already has, follow it from table to screen, and copy its path. Its shape beats a better one of your own.

2. **Fix the contract first.** Write the data shape, the input schema shared by client and server, the errors, and who is allowed. Commit it. From here the server and the screen can go to two workers at once, each with the contract as its base.

3. **Data.** Migrations add; they don't drop or rename in the same release. Seed enough rows to show empty, one, many and long. Running one on a shared or production database is the user's gate.

4. **Server.** Rules live in one place, called by thin routes. The server works out prices, totals, stock, ownership and time itself and never takes them from the client. Use the skill `failing-test-first` at that seam, with a test for the wrong user and one for the same request sent twice.

5. **Screen.** Use the skill `design-lead`; it finds out first how much design the person wants. Wire it to the real endpoint, and build each state: loading, empty, one, many, error with a way back, not allowed, slow. Then remove the mock it replaces.

6. **Drive it.** Run the real app on its own port and database, do the action as a user in a browser, reload, and check the stored row. Do it once as someone who shouldn't be able to. A green type check proves none of this.

7. **Finish the slice** with the skill `finish-line`, commit, then take the next action.

## Done when

- The action was completed in a running app, survived a reload, and its stored row was read.
- The wrong user was refused by the server, in a test.
- Every state in step 5 was seen on screen, with screenshots at 390 and 1440 px.
- No mock data, dead button or unused endpoint is left on the path.
- The commit names the action, and any step on shared data is listed for the user's OK.
