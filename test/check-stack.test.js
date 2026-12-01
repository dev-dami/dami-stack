// check-stack's role-agent and always-on rules, run on a scratch copy of the repo with one file broken.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const COPY = ['.claude-plugin', 'agents', 'bin', 'commands', 'hooks', 'skills'];

// Copies the parts check-stack reads, applies edit(dir), and runs check-stack there.
const checkWith = (edit) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-stack-'));
  try {
    for (const part of COPY) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
    edit(dir);
    return spawnSync(process.execPath, [path.join(dir, 'bin', 'check-stack.js')], { encoding: 'utf8' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const rewrite = (dir, rel, from, to) => {
  const file = path.join(dir, rel);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(from.test(text), `${rel} lacks ${from}`);
  fs.writeFileSync(file, text.replace(from, to));
};

test('the repo passes and prints the always-on total under its ceiling', () => {
  const r = checkWith(() => {});
  assert.strictEqual(r.status, 0, r.stderr);
  const [, total, ceiling] = /always-on (\d+) of (\d+) characters/.exec(r.stdout) || [];
  assert.ok(Number(total) > 0 && Number(total) <= Number(ceiling), r.stdout);
});

test('a checker with no tools line fails, naming the edit tools it would inherit', () => {
  const r = checkWith((dir) => rewrite(dir, 'agents/checker.md', /^tools:.*\n/m, ''));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /agents\/checker\.md: .*Edit\/Write/);
});

test('a scout that lists Edit fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'agents/scout.md', /^tools: (.*)$/m, 'tools: $1, Edit'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /agents\/scout\.md: read-only role lists Edit/);
});

test('a checker on opus fails on model routing', () => {
  const r = checkWith((dir) => rewrite(dir, 'agents/checker.md', /^model: .*$/m, 'model: opus'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /agents\/checker\.md: model "opus" breaks model routing/);
});

test('a Models table row that drifts from the agent map fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/ground/house-rules/levels.md', /\| Opus 5\.5 at medium effort, high for the hardest card \|/, '| Sonnet 5.5 |'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /levels\.md: the row for dami:worker must name Opus/);
});

test('an agent whose name differs from its file, or whose description is long, fails', () => {
  const r = checkWith((dir) => {
    rewrite(dir, 'agents/judge.md', /^name: .*$/m, 'name: referee');
    rewrite(dir, 'agents/worker.md', /^description: .*$/m, `description: "${'x'.repeat(130)}"`);
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /agents\/judge\.md: name "referee" differs/);
  assert.match(r.stderr, /agents\/worker\.md: description is 130 characters/);
});

test('descriptions over the always-on ceiling fail with the total and the ceiling', () => {
  const r = checkWith((dir) => {
    fs.writeFileSync(path.join(dir, 'commands', 'padding.md'), `---\ndescription: "${'y'.repeat(1500)}"\n---\nBody.\n`);
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /always-on: descriptions total \d+ characters, over the ceiling of \d+/);
});

test('a prefixed skill name in a skill file still fails, while agent names pass', () => {
  const r = checkWith((dir) => fs.appendFileSync(path.join(dir, 'skills/ground/house-rules/levels.md'), '\nSee dami:finish-line.\n'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /prefixed command or skill name: dami:finish-line/);
  assert.doesNotMatch(r.stderr, /dami:scout|dami:worker/);
});

test('gates.md without the Autopilot section, or Prefs without autopilot:, fails', () => {
  const r = checkWith((dir) => {
    rewrite(dir, 'skills/ground/house-rules/gates.md', /^## Autopilot$/m, '## Self-driving');
    rewrite(dir, 'skills/ground/house-rules/SKILL.md', /^- `autopilot:.*\n/m, '');
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /gates\.md: lacks the ## Autopilot section/);
  assert.match(r.stderr, /SKILL\.md: Prefs list lacks the `autopilot:` line/);
});

test('a round cap that hands the retry back to the user fails', () => {
  const r = checkWith((dir) => fs.appendFileSync(path.join(dir, 'skills/prove/finish-line/SKILL.md'), '\nAfter two rounds, show the notes and leave the retry to them.\n'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /finish-line\/SKILL\.md: hands a round cap back to the user/);
});

test('a routing map that drops the never-ask rule fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/ground/house-rules/routing-map.md', /never call AskUserQuestion/, 'avoid questions'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /routing-map\.md: lost the rule naming "never call AskUserQuestion"/);
});

test('a worker card that drops the plain-git worktree rule fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/ground/house-rules/worker.md', /one plain git command/, 'plain git'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /worker\.md: lost the worktree rule naming "one plain git command"/);
});

test('safe-ops that drops the "too complex to verify" rule fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/ground/house-rules/safe-ops.md', /too complex to verify/, 'refused'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /safe-ops\.md: lost the "too complex to verify" refusal rule/);
});

test('baton-pass that drops the single reset base step fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/crew/baton-pass/SKILL.md', /git reset --hard/g, 'git rebase'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /baton-pass\/SKILL\.md: lost the single `git reset --hard <sha>` base step/);
});

test('a worker card that drops the safe-ops pointer fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/ground/house-rules/worker.md', / \(`safe-ops\.md`\)/, ''));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /worker\.md: lost the pointer to safe-ops\.md/);
});

test('a worker card that drops SubagentHandback or the one-job wait rule fails', () => {
  const r = checkWith((dir) => {
    rewrite(dir, 'skills/ground/house-rules/worker.md', /SubagentHandback/g, 'the hand-back tool');
    rewrite(dir, 'skills/ground/house-rules/worker.md', /one background job/, 'background jobs');
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /worker\.md: lost the delivery rule naming SubagentHandback/);
  assert.match(r.stderr, /worker\.md: lost the wait rule naming "one background job"/);
});

test('each role agent names SubagentHandback', () => {
  const r = checkWith((dir) => rewrite(dir, 'agents/scout.md', /^Return only through SubagentHandback.*\n/m, ''));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /agents\/scout\.md: lacks the SubagentHandback return line/);
});

test('hooks.json without the SubagentStart or context-cap hooks fails', () => {
  const r = checkWith((dir) => {
    const file = path.join(dir, 'hooks', 'hooks.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete json.hooks.SubagentStart;
    delete json.hooks.PostToolUse;
    fs.writeFileSync(file, JSON.stringify(json));
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /SubagentStart lacks bin\/subagent-context\.js/);
  assert.match(r.stderr, /PostToolUse lacks bin\/context-cap\.js/);
});

test('a worker card that drops the Monitor load step fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/ground/house-rules/worker.md', /select:Monitor/, 'Monitor'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /worker\.md: lost the Monitor load step/);
});

test('levels without Tool reach, or crew-lead without Tools needed, fails', () => {
  const r = checkWith((dir) => {
    rewrite(dir, 'skills/ground/house-rules/levels.md', /^## Tool reach$/m, '## Tools');
    rewrite(dir, 'skills/crew/crew-lead/SKILL.md', /Tools needed/, 'Tools');
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /levels\.md: lacks the ## Tool reach section/);
  assert.match(r.stderr, /crew-lead\/SKILL\.md: lost the `Tools needed:` packet line/);
});

test('a worker card that drops the Edit-tool rule fails', () => {
  const r = checkWith((dir) => rewrite(dir, 'skills/ground/house-rules/worker.md', /Edit tool/, 'sed'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /worker\.md: lost the multi-line edit rule naming "Edit tool"/);
});

test('a packet shape or baton-pass that drops the Env section fails', () => {
  const r = checkWith((dir) => {
    rewrite(dir, 'skills/ground/house-rules/artifacts.md', /^## Env .*$/m, '');
    rewrite(dir, 'skills/crew/baton-pass/SKILL.md', /`Env`/g, 'the environment');
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /artifacts\.md: the packet shape lost its ## Env section/);
  assert.match(r.stderr, /baton-pass\/SKILL\.md: lost the step that fills `Env`/);
});

test('PR and issue edit steps that drop the REST fallback fail', () => {
  const r = checkWith((dir) => {
    rewrite(dir, 'skills/prove/merge-case/follow-through.md', /gh api -X PATCH/, 'gh api');
    rewrite(dir, 'skills/settle/intake-desk/item-flow.md', /Projects \(classic\)/, 'Projects');
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /follow-through\.md: lost the `gh api -X PATCH` fallback for "Projects \(classic\)"/);
  assert.match(r.stderr, /item-flow\.md: lost the `gh api -X PATCH` fallback for "Projects \(classic\)"/);
});
