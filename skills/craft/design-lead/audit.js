#!/usr/bin/env node
// Measures the design system a codebase really has: node audit.js <folder> [--all]
// Reads styles and markup only, changes nothing, needs no packages.
const fs = require('fs');
const path = require('path');

const EXT = /\.(css|scss|sass|less|pcss|tsx|jsx|ts|js|mjs|vue|svelte|astro|html)$/i;
const SKIP = /^(node_modules|dist|build|out|coverage|vendor|target|public|__snapshots__|.*\.min\..*|.*\.(test|spec)\..*)$/i;
const STYLE = /\.(css|scss|sass|less|pcss)$/i;
const MAX_BYTES = 1500000;
const NEAR = 9; // RGB distance under which two colours read as one.
const MAX_SOLID = 400; // Pairs grow with the square, so only the most used colours are compared.

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP.test(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.isFile() && EXT.test(e.name) && fs.statSync(full).size < MAX_BYTES) out.push(full);
  }
  return out;
}

// One spelling per colour: #abc and #AABBCC match, and alpha is kept apart from the colour.
function hex(raw) {
  let h = raw.slice(1).toLowerCase();
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  return `#${h}`;
}
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const distance = (a, b) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]));

// The nested selectors and at-rules around each token definition, outermost first, so a dark
// theme's override isn't taken for a clash with the light one.
function scopes(css) {
  // Braces and semicolons inside a string, such as content: "{", are not structure.
  const text = css.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (s) => s.replace(/[{};]/g, ' '));
  const at = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '{') { stack.push(text.slice(start, i).trim().replace(/\s+/g, ' ')); start = i + 1; } else if (c === '}') { stack.pop(); start = i + 1; } else if (c === ';') start = i + 1;
    else if (c === '-' && text[i + 1] === '-' && !/[\w-]/.test(text[i - 1] || ' ')) at.push([i, stack.join(' > ')]);
  }
  return new Map(at);
}

class Tally {
  constructor() { this.map = new Map(); }

  add(value, file) {
    const v = value.trim().replace(/\s+/g, ' ');
    if (!v || v.length > 90) return;
    const e = this.map.get(v) || { n: 0, files: new Set() };
    e.n += 1;
    e.files.add(file);
    this.map.set(v, e);
  }

  top() { return [...this.map].map(([v, e]) => ({ v, n: e.n, files: [...e.files] })).sort((a, b) => b.n - a.n); }
}

function measure(root) {
  const t = Object.fromEntries(['colour', 'family', 'size', 'weight', 'radius', 'shadow', 'motion'].map((k) => [k, new Tally()]));
  const tokens = new Map(); // name -> [{ value, at, scope }]
  const used = new Map(); // name -> first place it is used with no fallback
  const hard = new Map(); // file -> hard-coded colours outside token definitions
  const files = walk(root);
  const props = { 'font-family': 'family', 'font-size': 'size', 'font-weight': 'weight', 'border-radius': 'radius', 'box-shadow': 'shadow', transition: 'motion', 'transition-duration': 'motion', 'animation-duration': 'motion' };

  for (const full of files) {
    const file = path.relative(root, full) || path.basename(full);
    const blank = (m) => m.replace(/[^\n]/g, ' ');
    let text = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, blank);
    const styled = STYLE.test(full);
    const line = (i) => text.slice(0, i).split('\n').length;

    // A component's or a page's <style> is CSS too, with a scope of its own per file.
    const inline = [...text.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style>/gi)].map((m) => [m.index + m[1].length, m[2].length]);
    const css = styled ? text : [...inline].reduceRight((out, [at, n]) => out.slice(0, at) + text.slice(at, at + n) + out.slice(at + n), blank(text));
    const scoped = scopes(css);
    if (!styled) for (const [at, scope] of scoped) scoped.set(at, `${file} > ${scope}`);
    // In code a quoted name has a value that ends at its own quote or comma, not at a semicolon.
    const TOKEN = /(^|[;{\s])(--[\w-]+)\s*:\s*([^;}\n]+)|(["'])(--[\w-]+)\4\s*:\s*(?:(["'`])([^\n]*?)\6|([^,}\n]+))/g;
    const found = [...text.matchAll(TOKEN)].map((m) => (m[2] ? { index: m.index + m[1].length, 2: m[2], 3: m[3] } : { index: m.index + 1, 2: m[5], 3: m[7] ?? m[8] }));
    for (const m of found) {
      const start = m.index;
      if (!tokens.has(m[2])) tokens.set(m[2], []);
      tokens.get(m[2]).push({ value: m[3].trim().replace(/["'],?$/, ''), at: `${file}:${line(start)}`, scope: scoped.get(start) });
    }
    for (const m of text.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) if (!used.has(m[1])) used.set(m[1], `${file}:${line(m.index)}`);

    const bare = text.replace(TOKEN, blank);
    // In markup and code a hex counts only as a value or a Tailwind arbitrary value, so ids and links stay out.
    const hexes = styled ? /#[0-9a-f]{3,8}\b/gi : /(?<=["'`[\s:(,])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?=["'`\]\s;,)])/gi;
    // An id selector such as #abc is not a colour: in a stylesheet only what follows a colon counts, up to { or ;.
    const isValue = (s, i) => !styled || /:[^;{}]*$/.test(s.slice(Math.max(0, i - 400), i)) && !/^[^;}]*\{/.test(s.slice(i, i + 400));
    const notColour = /\b(?:href|to)\s*[=:]\s*\{?\s*["'`]#[\w-]+["'`]|\burl\(\s*["']?#[\w-]+["']?\s*\)|\b(?:querySelector(?:All)?|closest|matches)\(\s*["'`]#[\w-]+/g;
    const colours = (raw) => { const s = raw.replace(notColour, blank); return [...[...s.matchAll(hexes)].filter((m) => isValue(s, m.index)).map((m) => m[0]).filter((h) => [4, 5, 7, 9].includes(h.length)).map(hex),
      ...[...s.matchAll(/\b(?:rgba?|hsla?|oklch|oklab)\([^()]*\)/gi)].map((m) => m[0].toLowerCase().replace(/\s+/g, ' '))]; };
    for (const c of colours(text)) t.colour.add(c, file);
    const loose = colours(bare).length;
    if (loose) hard.set(file, loose);

    for (const m of text.matchAll(/(^|[;{\s"'])(font-family|font-size|font-weight|border-radius|box-shadow|transition|transition-duration|animation-duration)\s*:\s*([^;}\n]+)/g)) {
      if (props[m[2]] === 'motion') for (const d of m[3].match(/(?<![\w.])(?:\d*\.)?\d+m?s\b/g) || []) t.motion.add(d, file);
      else t[props[m[2]]].add(m[3].replace(/\s*!important/, ''), file);
    }
    if (!styled) {
      const camel = { fontFamily: 'family', fontSize: 'size', fontWeight: 'weight', borderRadius: 'radius', boxShadow: 'shadow' };
      for (const m of text.matchAll(/\b(fontFamily|fontSize|fontWeight|borderRadius|boxShadow)\s*:\s*(["'`][^"'`\n]+["'`]|[\d.]+)/g)) t[camel[m[1]]].add(m[2].replace(/["'`]/g, ''), file);
      for (const m of text.matchAll(/(?<=["'`\s:])(rounded|shadow|text)(-(?:xs|sm|base|md|lg|xl|[2-9]xl|full|none|\[[^\]\s]+\]))(?=["'`\s])/g)) {
        // text-[#fafafa] and text-[color:...] are colours, not sizes.
        if (m[1] === 'text' && m[2][1] === '[' && !/^-\[(?:length:)?(?:[\d.]|calc|clamp|min|max|var)/.test(m[2])) continue;
        t[{ rounded: 'radius', shadow: 'shadow', text: 'size' }[m[1]]].add(m[1] + m[2], file);
      }
    }
  }

  const plain = t.colour.top().filter((c) => /^#[0-9a-f]{6}$/.test(c.v));
  const solid = plain.slice(0, MAX_SOLID);
  const near = [];
  solid.forEach((a, i) => solid.slice(i + 1).forEach((b) => { const d = distance(a.v, b.v); if (d < NEAR) near.push({ a, b, d }); }));
  near.sort((x, y) => (y.a.n + y.b.n) - (x.a.n + x.b.n));
  // Same name, same scope, different value: one of them silently loses.
  const clash = [];
  for (const [name, defs] of tokens) {
    const byScope = new Map();
    for (const d of defs) if (d.scope !== undefined) byScope.set(d.scope, [...(byScope.get(d.scope) || []), d]);
    for (const [scope, list] of byScope) if (new Set(list.map((d) => d.value)).size > 1) clash.push({ name, scope, list });
  }
  const missing = [...used].filter(([name]) => !tokens.has(name));
  return { files: files.length, skipped: plain.length - solid.length, t, tokens, near, clash, missing, hard: [...hard].sort((a, b) => b[1] - a[1]) };
}

function report(root, all) {
  const r = measure(root);
  const cap = (n) => (all ? Infinity : n);
  const out = [`${r.files} files, ${r.tokens.size} tokens`];
  const section = (title, rows, n) => {
    if (!rows.length) return;
    out.push(`\n${title} (${rows.length})`);
    for (const x of rows.slice(0, cap(n))) out.push(`  ${x}`);
    if (rows.length > cap(n)) out.push(`  ... ${rows.length - n} more, --all shows them`);
  };
  const where = (e) => `${e.n}x in ${e.files.length} file${e.files.length > 1 ? 's' : ''}, ${e.files[0]}`;
  const list = (tally) => tally.top().map((e) => `${e.v}  ${where(e)}`);
  section('Tokens defined twice in one scope, with different values', r.clash.map((c) => `${c.name} in "${c.scope.slice(0, 60)}": ${c.list.map((d) => `${d.value} (${d.at})`).join(' vs ')}`), 8);
  section('Tokens used, never defined here', r.missing.map(([n, at]) => `${n}  ${at}`), 8);
  section('Colours that read as one', r.near.map((p) => `${p.a.v} ${p.a.n}x ~ ${p.b.v} ${p.b.n}x  (${p.a.files[0]}, ${p.b.files[0]})`), 8);
  if (r.skipped) out.push(`  (${r.skipped} least used colours were not compared)`);
  section('Files with most hard-coded colours', r.hard.map(([f, n]) => `${f}  ${n}`), 6);
  section('Colours', list(r.t.colour), 12);
  section('Font families', list(r.t.family), 6);
  section('Font sizes', list(r.t.size), 8);
  section('Font weights', list(r.t.weight), 5);
  section('Radii', list(r.t.radius), 8);
  section('Shadows', list(r.t.shadow), 5);
  section('Durations', list(r.t.motion), 6);
  return out.join('\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const root = args.find((a) => !a.startsWith('--'));
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    console.error('Usage: node audit.js <source folder> [--all]');
    process.exit(1);
  }
  console.log(report(path.resolve(root), args.includes('--all')));
}

module.exports = { measure, report };
