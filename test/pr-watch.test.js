// pr-watch runs against a stand-in gh that serves JSON fixtures, with HOME in a temp folder.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const WATCH = path.join(__dirname, '..', 'skills', 'prove', 'merge-case', 'scripts', 'pr-watch.js');
const FAKE = path.join(__dirname, 'fixtures', 'fake-gh.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-pr-watch-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const HEAD = 'abc1234';
const URL = 'https://github.com/acme/widgets/pull/7';
const check = (name, conclusion) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion, detailsUrl: `https://ci.example/${name}` });
const view = (over = {}) => ({
  number: 7, url: URL, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
  headRefOid: HEAD, reviewDecision: '', statusCheckRollup: [check('lint', 'SUCCESS'), check('test', 'SUCCESS')],
  comments: [], reviews: [], author: { login: 'author' }, ...over,
});

let n = 0;
function setup(fixture) {
  n += 1;
  const home = path.join(tmp, `home-${n}`);
  fs.mkdirSync(home);
  const file = path.join(tmp, `fixture-${n}.json`);
  fs.writeFileSync(file, JSON.stringify(fixture));
  return { home, file };
}
function watch({ home, file }, args) {
  return spawnSync(process.execPath, [WATCH, ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home, DAMI_GH: FAKE, FAKE_GH_FIXTURE: file },
    encoding: 'utf8',
    timeout: 20000,
  });
}

test('a failing check exits 1 with its name and link', () => {
  const env = setup({ view: view({ statusCheckRollup: [check('lint', 'SUCCESS'), check('test', 'FAILURE')] }) });
  const r = watch(env, ['7', '--until', 'green']);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^check-failed test https:\/\/ci\.example\/test$/m);

  // The same state again is nothing new: silent, and exit 3 when the chunk ends.
  const again = watch(env, ['7', '--until', 'green', '--max-seconds', '1', '--interval', '1']);
  assert.strictEqual(again.status, 3, again.stdout + again.stderr);
  assert.strictEqual(again.stdout, '');
});

test('green checks on a clean PR meet --until green', () => {
  const r = watch(setup({ view: view() }), [URL, '--until', 'green']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^checks-done pass$/m);
});

test('--until ready reports ready, and a live watcher keeps a second one out', () => {
  const env = setup({ view: view() });
  const r = watch(env, ['7']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ready$/m);

  fs.writeFileSync(path.join(env.home, '.dami', 'pr-watch', 'acme-widgets-7.lock'), String(process.pid));
  const second = watch(env, ['7']);
  assert.strictEqual(second.status, 2);
  assert.match(second.stdout + second.stderr, new RegExp(`already watching \\(pid ${process.pid}\\)`));

  // A lock left by a dead process is taken over.
  fs.writeFileSync(path.join(env.home, '.dami', 'pr-watch', 'acme-widgets-7.lock'), '999999');
  assert.strictEqual(watch(env, ['7']).status, 0);
});

test('rate-limited GraphQL falls back to REST, and a new review comment is a thread', () => {
  const env = setup({
    view: view(),
    graphqlError: 'GraphQL: API rate limit exceeded for user ID 1.',
    rest: [{ id: 501, user: { login: 'reviewer' }, path: 'src/a.js', line: 12, html_url: `${URL}#discussion_r501` }],
  });
  const r = watch(env, ['7']);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^thread reviewer src\/a\.js:12 https:\/\/github\.com\/acme\/widgets\/pull\/7#discussion_r501$/m);
});

test('REST fallback: a resolved thread the author answered last is quiet, and never ready', () => {
  const env = setup({
    view: view(),
    graphqlError: 'GraphQL: API rate limit exceeded for user ID 1.',
    rest: [
      { id: 601, user: { login: 'reviewer' }, path: 'src/a.js', line: 3, html_url: `${URL}#discussion_r601` },
      { id: 602, in_reply_to_id: 601, user: { login: 'author' }, path: 'src/a.js', line: 3, html_url: `${URL}#discussion_r602` },
    ],
  });
  const r = watch(env, ['7', '--max-seconds', '1', '--interval', '1']);
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^(thread|ready)/m);
  assert.match(r.stderr, /threads read from REST, resolution unknown/);
});

test('reviews, comments and bots: changes requested exits 1, the author and old bot reviews stay quiet', () => {
  const env = setup({
    view: view({
      reviews: [
        { id: 'R1', author: { login: 'coderabbitai' }, state: 'COMMENTED', commit: { oid: 'old0000' } },
        { id: 'R2', author: { login: 'greptile-apps[bot]' }, state: 'COMMENTED', commit: { oid: HEAD } },
        { id: 'R3', author: { login: 'maintainer' }, state: 'CHANGES_REQUESTED', commit: { oid: HEAD } },
      ],
      comments: [
        { id: 'C1', author: { login: 'author' }, url: `${URL}#c1` },
        { id: 'C2', author: { login: 'vercel' }, url: `${URL}#c2` },
      ],
    }),
  });
  const r = watch(env, ['7']);
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), ['checks-done pass', 'bot-review greptile-apps[bot]', 'review maintainer CHANGES_REQUESTED']);
});

test('--max-seconds above 240 is capped, with a note on stderr', () => {
  const r = watch(setup({ view: view() }), ['7', '--max-seconds', '900']);
  assert.strictEqual(r.status, 0);
  assert.match(r.stderr, /240/);
});

test('bad input exits 2', () => {
  const env = setup({ view: view() });
  assert.strictEqual(watch(env, ['--until', 'soon']).status, 2);
  assert.strictEqual(watch(env, ['not-a-pr']).status, 2);
  assert.strictEqual(watch(setup({ view: {} }), ['7']).status, 2);
});

test('merged exits 0, and a behind branch exits 1', () => {
  assert.strictEqual(watch(setup({ view: view({ state: 'MERGED' }) }), ['7']).status, 0);
  const behind = watch(setup({ view: view({ mergeStateStatus: 'BEHIND' }) }), ['7']);
  assert.strictEqual(behind.status, 1);
  assert.match(behind.stdout, /^behind$/m);
});

test('a review bot that acted on an earlier head holds ready with bot-pending until it reviews this head', () => {
  const env = setup({ view: view({ reviews: [{ id: 'R1', author: { login: 'chatgpt-codex-connector[bot]' }, state: 'COMMENTED', commit: { oid: 'old0000' } }] }) });
  const r = watch(env, ['7', '--bot-wait', '900', '--max-seconds', '1', '--interval', '1']);
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^bot-pending chatgpt-codex-connector\[bot\]$/m);
  assert.doesNotMatch(r.stdout, /^ready$/m);

  // Its review on the current head clears the hold.
  fs.writeFileSync(env.file, JSON.stringify({
    view: view({ reviews: [{ id: 'R2', author: { login: 'chatgpt-codex-connector[bot]' }, state: 'COMMENTED', commit: { oid: HEAD } }] }),
  }));
  const after = watch(env, ['7', '--bot-wait', '900']);
  assert.strictEqual(after.status, 0, after.stdout + after.stderr);
  assert.deepStrictEqual(after.stdout.trim().split('\n'), ['bot-review chatgpt-codex-connector[bot]', 'ready']);
});

test('a Codex comment is a bot-comment, and an in-progress one keeps the hold', () => {
  const now = () => new Date(Date.now() + 5000).toISOString();
  const busy = setup({ view: view({ comments: [{ id: 'C1', author: { login: 'chatgpt-codex-connector[bot]' }, body: 'Codex review in progress', createdAt: now(), url: `${URL}#c1` }] }) });
  const r = watch(busy, ['7', '--bot-wait', '900', '--max-seconds', '1', '--interval', '1']);
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^bot-comment chatgpt-codex-connector\[bot\] https:\/\/github\.com\/acme\/widgets\/pull\/7#c1$/m);
  assert.match(r.stdout, /^bot-pending /m);

  const done = setup({ view: view({ comments: [{ id: 'C2', author: { login: 'chatgpt-codex-connector[bot]' }, body: 'Codex Review: no major issues.', createdAt: now(), url: `${URL}#c2` }] }) });
  const d = watch(done, ['7', '--bot-wait', '900']);
  assert.strictEqual(d.status, 0, d.stdout + d.stderr);
  assert.match(d.stdout, /^bot-comment chatgpt-codex-connector\[bot\] /m);
  assert.match(d.stdout, /^ready$/m);
});

test('a bot that never reviews this head times out: bot-timeout, then ready', () => {
  const env = setup({ view: view({ reviews: [{ id: 'R1', author: { login: 'coderabbitai[bot]' }, state: 'COMMENTED', commit: { oid: 'old0000' } }] }) });
  const r = watch(env, ['7', '--bot-wait', '1', '--max-seconds', '5', '--interval', '1']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), ['checks-done pass', 'bot-pending coderabbitai[bot]', 'bot-timeout coderabbitai[bot]', 'ready']);
});

test('by default pr-watch never waits for a review bot', () => {
  const env = setup({ view: view({ reviews: [{ id: 'R1', author: { login: 'coderabbitai[bot]' }, state: 'COMMENTED', commit: { oid: 'old0000' } }] }) });
  const r = watch(env, ['7', '--max-seconds', '5', '--interval', '1']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /bot-pending/);
  assert.match(r.stdout, /^ready$/m);
});
