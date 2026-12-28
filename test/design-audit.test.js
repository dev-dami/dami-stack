// The design audit reads a codebase and reports what its design system really is.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const AUDIT = path.join(__dirname, '..', 'skills', 'craft', 'design-lead', 'audit.js');
const { measure } = require(AUDIT);

function project(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

test('a token redefined in the same scope is a clash; a theme override is not', (t) => {
  const r = measure(project(t, {
    'a.css': ':root { --brand: #ff0000; --ok: #00aa00; }\n@media (prefers-color-scheme: dark) { :root { --ok: #55ff55; } }',
    'b.css': ':root { --brand: #0000ff; }\n[data-theme="dark"] { --brand: #8888ff; }',
  }));
  assert.deepStrictEqual(r.clash.map((c) => c.name), ['--brand']);
  assert.deepStrictEqual(r.clash[0].list.map((d) => `${d.value} ${d.at}`), ['#ff0000 a.css:1', '#0000ff b.css:1']);
});

test('a token used without a definition is reported, one with a fallback is not', (t) => {
  const r = measure(project(t, { 'a.css': '.x { color: var(--gone); background: var(--maybe, #fff); }' }));
  assert.deepStrictEqual(r.missing, [['--gone', 'a.css:1']]);
});

test('short and long hex count as one colour, and close colours are paired', (t) => {
  const r = measure(project(t, { 'a.css': '.a { color: #abc; } .b { color: #AABBCC; } .c { color: #aabbcf; } .d { color: #102030; }' }));
  const top = r.t.colour.top()[0];
  assert.deepStrictEqual([top.v, top.n], ['#aabbcc', 2]);
  assert.deepStrictEqual(r.near.map((p) => [p.a.v, p.b.v]), [['#aabbcc', '#aabbcf']]);
});

test('only colours outside token definitions count as hard-coded', (t) => {
  const r = measure(project(t, { 'tokens.css': ':root { --ink: #111111; }', 'card.css': '.card { color: #222222; border-color: rgb(1 2 3); }' }));
  assert.deepStrictEqual(r.hard, [['card.css', 2]]);
});

test('markup: Tailwind and inline styles count, link targets and ids do not', (t) => {
  const r = measure(project(t, { 'App.tsx': '<a href="#section" className="rounded-xl text-lg bg-[#ff8800]" style={{ borderRadius: 7 }}>Issue #1234567</a>' }));
  assert.deepStrictEqual(r.t.colour.top().map((c) => c.v), ['#ff8800']);
  assert.deepStrictEqual(r.t.radius.top().map((c) => c.v).sort(), ['7', 'rounded-xl']);
});

test('dependencies, builds and hidden folders are not read', (t) => {
  const css = '.x { color: #123456; }';
  const r = measure(project(t, { 'node_modules/a/a.css': css, 'dist/a.css': css, '.next/a.css': css, 'src/a.css': css }));
  assert.strictEqual(r.files, 1);
});

test('the command prints a bounded report and refuses a missing folder', (t) => {
  const many = Array.from({ length: 300 }, (_, i) => `.c${i} { color: #${(i * 5000 + 1000).toString(16).padStart(6, '0')}; font-size: ${i}px; }`).join('\n');
  const ok = spawnSync(process.execPath, [AUDIT, project(t, { 'a.css': many })], { encoding: 'utf8' });
  assert.strictEqual(ok.status, 0);
  assert.ok(ok.stdout.split('\n').length < 110);
  assert.match(ok.stdout, /--all shows them/);
  assert.strictEqual(spawnSync(process.execPath, [AUDIT, '/no/such/folder'], { encoding: 'utf8' }).status, 1);
});

test('an id selector is not a colour, and a Tailwind colour is not a font size', (t) => {
  const r = measure(project(t, {
    'a.css': '#abc { color: #fff }\n.x #def, a:hover #fed { background: linear-gradient(#123456, #654321) }',
    'b.jsx': '<p className="text-[#fafafa] text-[17px] text-sm">x</p>',
  }));
  assert.deepStrictEqual(r.t.colour.top().map((c) => c.v).sort(), ['#123456', '#654321', '#fafafa', '#ffffff']);
  assert.deepStrictEqual(r.t.size.top().map((c) => c.v).sort(), ['text-[17px]', 'text-sm']);
});

test('hundreds of close colours print in full without failing, and the cut is stated', (t) => {
  let css = '';
  for (let i = 0; i < 729; i += 1) css += `.c${i} { color: #${[i % 9, Math.floor(i / 9) % 9, Math.floor(i / 81)].map((v) => (100 + v).toString(16)).join('')} }\n`;
  const r = spawnSync(process.execPath, [AUDIT, project(t, { 'a.css': css }), '--all'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /329 least used colours were not compared/);
});

test('a brace inside a string does not hide a clash, and a style block has scopes too', (t) => {
  const twice = ':root { --a: #111111; }\n.x::before { content: "{"; }\n:root { --a: #222222; }';
  assert.deepStrictEqual(measure(project(t, { 'a.css': twice })).clash.map((c) => c.name), ['--a']);
  const vue = measure(project(t, { 'App.vue': `<template><p>{ x }</p></template>\n<style scoped>\n${twice}\n</style>` }));
  assert.deepStrictEqual(vue.clash.map((c) => c.list.map((d) => d.at)), [['App.vue:3', 'App.vue:5']]);
  const apart = measure(project(t, { 'A.vue': '<style scoped>\n:root { --a: #111111; }\n</style>', 'B.vue': '<style scoped>\n:root { --a: #222222; }\n</style>' }));
  assert.deepStrictEqual(apart.clash, []);
});

test('tokens in a style object end at their own value, and a link target is not a colour', (t) => {
  const r = measure(project(t, {
    'a.tsx': 'const style = {\n  "--brand": "#112233", "--ink": "#223344", color: "#445566"\n};\nconst use = "var(--ink)";',
    'b.html': '<a href="#abc">Go</a><svg fill="url(#fed)"></svg><i data-c="#010203"></i>',
  }));
  assert.deepStrictEqual([...r.tokens].map(([n, d]) => `${n} ${d[0].value}`), ['--brand #112233', '--ink #223344']);
  assert.deepStrictEqual(r.missing, []);
  assert.deepStrictEqual(r.hard, [['a.tsx', 1], ['b.html', 1]]);
  assert.ok(!r.t.colour.top().some((c) => ['#aabbcc', '#ffeedd'].includes(c.v)));
});
