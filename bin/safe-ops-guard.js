#!/usr/bin/env node
// Plugin PreToolUse hook on Bash: refuse the host-damaging calls agents keep making.
// pkill -f and pgrep -f match the agent's own shell and kill it (exit 144) [observed];
// IS_SANDBOX skips Claude Code's root check, which the classifier reads as undermining
// oversight [observed]; a checker wrote /chk and /webci.log at the filesystem root [observed].
// Exit 2 refuses the call and shows stderr to the agent. Anything unexpected exits 0, and
// DAMI_SAFE_OPS=0 turns the guard off. The rules themselves: safe-ops.md in house-rules.
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { blankData, dropHeredocs, pieces, substitutions } = require('./wait-guard');

const SEE = ' See safe-ops.md in the skill house-rules.';
const MATCH_SELF = `pkill -f, pgrep -f and killall match your own shell. Kill only PIDs you recorded at launch (\`cmd & echo $! > "$TMPDIR/pids"\`), or \`kill -- -$PGID\`.${SEE}`;
const ROOT_CHECK = `Never get around the root or permission check. Run as a non-root user, or in a container: \`podman run --rm -v "$PWD":/w -w /w <image> <cmd>\`.${SEE}`;
const KILL_ALONE = `Kill in its own call; only echo, printf, sleep, wait, true, : or another kill may follow it.${SEE}`;
const HOST_PATH = (p, word) => `${word === p ? p : `${word} (${p})`} is a host-global path. Write only inside your tree, $TMPDIR (\`mktemp -d\`) or the scratchpad.${/\$\{?TMPDIR\b/.test(word) && !process.env.TMPDIR ? ' $TMPDIR is unset here, so it expands to nothing: set it first (`export TMPDIR=$(mktemp -d)`).' : ''}${SEE}`;
const LOOSE_RM = (w) => `rm -r on unquoted ${w} can expand anywhere. Quote it and resolve it first, or name the exact path.${SEE}`;

const WRITERS = new Set(['rm', 'rmdir', 'mkdir', 'tee', 'cp', 'mv', 'touch']);
// Wrappers that run the next word as the command, with the options that take a value.
const WRAPPERS = new Map([
  ['sudo', /^-[ugCDhprtUT]$/], ['doas', /^-[uC]$/], ['env', /^-[uCS]$/], ['nice', /^-n$/], ['nohup', null],
  ['command', null], ['exec', /^-a$/], ['time', /^-[fo]$/], ['timeout', /^-[ks]$/], ['stdbuf', /^-[ioe]$/],
  ['ionice', /^-[cnp]$/], ['setsid', null],
]);
const SHELLS = /^(?:ba|z|da|k)?sh$/;
// A kill may be followed only by these: nothing that does work after it.
const AFTER_KILL = new Set(['', 'echo', 'printf', 'sleep', 'true', ':', 'wait', 'kill', '}', ')', 'done', 'fi', 'esac']);
const DEVICES = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
const VAR = /\$\{(\w+)\}|\$(\w+)/g;

// Shell words of one piece: { text, quoted, bare, parts, redirect }. parts holds each run of
// quoted or unquoted text; bare marks an unquoted expansion or glob. A `>` target is marked
// redirect; fd duplications such as 2>&1 are dropped.
function words(piece) {
  const out = [];
  let cur = null;
  let quote = '';
  let redirect = false;
  const end = () => { if (cur) out.push(cur); cur = null; };
  const add = (c, quoted) => {
    if (!cur) { cur = { text: '', quoted: false, bare: false, parts: [], redirect }; redirect = false; }
    cur.text += c;
    if (quoted) cur.quoted = true;
    else if (/[$*?[`]/.test(c)) cur.bare = true;
    const last = cur.parts[cur.parts.length - 1];
    if (last && last.quoted === quoted) last.text += c; else cur.parts.push({ text: c, quoted });
  };
  const sub = (i) => {
    // A command substitution stays one word, whatever spaces it holds.
    let j = i + 1;
    if (piece[i] === '`') { while (j < piece.length && piece[j] !== '`') j += 1; } else {
      let depth = 0;
      for (; j < piece.length; j += 1) { if (piece[j] === '(') depth += 1; else if (piece[j] === ')' && --depth === 0) break; }
    }
    return j;
  };
  for (let i = 0; i < piece.length; i += 1) {
    const c = piece[i];
    if (quote === '"' && ((c === '$' && piece[i + 1] === '(') || c === '`')) { const j = sub(i); add(piece.slice(i, j + 1), true); i = j; continue; }
    if (quote) { if (c === quote) quote = ''; else add(c, true); continue; }
    if (c === '"' || c === "'") { quote = c; add('', true); continue; }
    if (c === '\\') { add(piece[i + 1] || '', true); i += 1; continue; }
    if ((c === '$' && piece[i + 1] === '(') || c === '`') { const j = sub(i); add(piece.slice(i, j + 1), false); i = j; continue; }
    if (/\s/.test(c)) { end(); continue; }
    if (c === '>') {
      if (cur && /^[0-9&]*$/.test(cur.text) && !cur.quoted) cur = null; else end();
      if (piece[i + 1] === '>') i += 1;
      if (piece[i + 1] === '&') { i += 1; while (/[0-9-]/.test(piece[i + 1] || '')) i += 1; continue; }
      redirect = true;
      continue;
    }
    if (c === '<') { end(); continue; }
    add(c, false);
  }
  end();
  return out;
}

// The executable a word names: /bin/mkdir and ./mkdir both run mkdir.
const base = (text) => (text.includes('/') && !/^[$`]/.test(text) ? path.basename(text) : text);

// The index of the command word of a piece, after env assignments, redirections and
// wrappers such as `sudo -u x` or `env -i`, with their options.
function head(list) {
  let i = 0;
  for (;;) {
    while (i < list.length && (list[i].redirect || /^\w+=/.test(list[i].text) || /^[({!]+$/.test(list[i].text))) i += 1;
    const name = i < list.length ? base(list[i].text) : '';
    if (!WRAPPERS.has(name)) return i;
    const takesValue = WRAPPERS.get(name);
    i += 1;
    while (i < list.length && !list[i].quoted && list[i].text.startsWith('-')) {
      const opt = list[i].text;
      i += 1;
      if (opt === '--') break;
      if (takesValue && takesValue.test(opt)) i += 1;
    }
    if (name === 'timeout') i += 1; // The duration.
  }
}

// True when the call itself sets the variable, so its value is unknown here.
const setHere = (name, command) => new RegExp(`(?:^|[\\s;&|(])${name}=|\\bfor\\s+${name}\\s+in\\b|\\bread\\s+(?:-\\w+\\s+)*${name}\\b`).test(command);

// The fields a word expands to, as the shell would: ~ and variables expand, an unset
// variable expands to nothing, and unquoted expansions split at whitespace. Returns null
// when a variable is set by the call itself, so its value is unknown.
function fields(w, cwd, command) {
  let unknown = false;
  const value = (text) => text.replace(VAR, (_, a, b) => {
    const name = a || b;
    if (name === 'PWD') return cwd;
    if (name === 'HOME') return process.env.HOME || os.homedir();
    if (setHere(name, command)) { unknown = true; return ''; }
    return process.env[name] || '';
  });
  const out = [''];
  w.parts.forEach((part, k) => {
    const text = !part.quoted && k === 0 ? part.text.replace(/^~(?=\/|$)/, os.homedir()) : part.text;
    const expanded = value(text);
    if (part.quoted) { out[out.length - 1] += expanded; return; }
    const split = expanded.split(/\s+/);
    out[out.length - 1] += split[0];
    out.push(...split.slice(1));
  });
  return unknown ? null : out.filter((f) => f !== '');
}

// True when an unquoted part of the word names a variable that is unset and not set here.
const unsetIn = (w, command) => w.parts.some((part) => !part.quoted && [...part.text.matchAll(VAR)]
  .some((m) => !['PWD', 'HOME'].includes(m[1] || m[2]) && process.env[m[1] || m[2]] === undefined && !setHere(m[1] || m[2], command)));

const inside = (p, dir) => { const rel = path.relative(dir, p); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

// True when an absolute path is a host-global location: outside home, temp, the cwd and
// its git tree. Relative paths are never judged, since a cd earlier in the call moves them.
function hostGlobal(p, cwd) {
  if (!path.isAbsolute(p) || DEVICES.test(p)) return false;
  const target = path.resolve(p);
  const safe = [os.homedir(), os.tmpdir(), '/tmp', '/var/tmp', process.env.TMPDIR].filter(Boolean);
  if (target === os.homedir()) return true;
  if (safe.some((dir) => inside(target, dir))) return false;
  if (inside(target, cwd) && path.resolve(cwd) !== path.parse(cwd).root) return false;
  const top = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
  return !(top.status === 0 && top.stdout.trim() && inside(target, top.stdout.trim()));
}

// The unquoted rm -r operand that could expand anywhere, or undefined. Command substitutions
// pass. An unset variable refuses when it leaves a directory root: $X, $X/, $X/* or
// "$TMPDIR"/$X. A glob refuses when bare (*, .*), right under home or / (~/*, /*), or under a
// host-global dir.
function looseRm(operands, command, cwd) {
  return operands.find((w) => {
    if (!w.bare || /^(?:\$\(|`)/.test(w.text)) return false;
    const list = fields(w, cwd, command);
    if (!list) return false;
    if (unsetIn(w, command) && (!list.length || list.some((f) => /\/\.?\*?$/.test(f)))) return true;
    return list.some((p) => {
      if (/^\.?\*$/.test(p)) return true;
      const glob = p.search(/[*?[]/);
      if (glob < 0) return false;
      const dir = path.resolve(cwd, p.slice(0, glob).replace(/[^/]*$/, '') || '.');
      const cut = p.slice(0, glob).lastIndexOf('/');
      if (cut >= 0 && /^\/\.?\*$/.test(p.slice(cut)) && (dir === os.homedir() || dir === path.parse(dir).root)) return true;
      return path.isAbsolute(p) && dir !== os.homedir() && hostGlobal(dir, cwd);
    });
  });
}

// The words a cp or mv writes. cp writes only its destination, the last operand or the
// -t / --target-directory value; mv also removes every source.
function moved(name, args) {
  let dest = null;
  const rest = [];
  for (let k = 0; k < args.length; k += 1) {
    const w = args[k];
    if (!w.quoted && (w.text === '-t' || w.text === '--target-directory')) { dest = args[k + 1] || null; k += 1; continue; }
    const m = !w.quoted && /^(?:-t|--target-directory=)(.+)$/.exec(w.text);
    if (m) { dest = { ...w, text: m[1], parts: [{ text: m[1], quoted: false }] }; continue; }
    if (w.quoted || !w.text.startsWith('-')) rest.push(w);
  }
  if (!dest) dest = rest.pop();
  return [...(dest ? [dest] : []), ...(name === 'mv' ? rest : [])];
}

// Returns a reason to refuse, or '' to allow. Shell run through sh -c, eval or a command
// substitution is judged the same way, a few levels deep.
function judge(raw, cwd, depth) {
  if (depth > 4) return '';
  const command = dropHeredocs(raw);
  const code = blankData(command);
  if (/\b(?:pkill|pgrep)\s+(?:-\w+\s+)*-\w*f\b|\bkillall\b/.test(code)) return MATCH_SELF;
  if (/\bIS_SANDBOX=|--dangerously-skip-permissions\b/.test(code)) return ROOT_CHECK;

  const parsed = pieces(command).map(words).filter((list) => list.length);
  const names = parsed.map((list) => base((list[head(list)] || { text: '' }).text));
  // A kill may end a chain (`sleep 5 && kill $!`); only harmless commands may follow it.
  const firstKill = names.findIndex((n) => n === 'kill' || n === 'pkill');
  if (firstKill >= 0 && names.slice(firstKill + 1).some((n) => !AFTER_KILL.has(n))) return KILL_ALONE;

  for (let k = 0; k < parsed.length; k += 1) {
    const list = parsed[k];
    const name = names[k];
    const args = list.slice(head(list) + 1).filter((w) => !w.redirect);
    const operands = args.filter((w) => w.quoted || !w.text.startsWith('-'));
    const targets = list.filter((w) => w.redirect);
    if (WRITERS.has(name)) targets.push(...(['cp', 'mv'].includes(name) ? moved(name, args) : operands));
    if (name === 'rm' && args.some((w) => !w.quoted && (/^-\w*[rR]/.test(w.text) || w.text === '--recursive'))) {
      const loose = looseRm(operands, command, cwd);
      if (loose) return LOOSE_RM(loose.text);
    }
    for (const w of targets) {
      const bad = (fields(w, cwd, command) || []).find((p) => hostGlobal(p, cwd));
      if (bad) return HOST_PATH(bad, w.text);
    }
    if (SHELLS.test(name)) {
      const c = args.findIndex((w) => !w.quoted && /^-\w*c\w*$/.test(w.text));
      const script = c >= 0 && args.slice(c + 1).find((w) => w.quoted || !w.text.startsWith('-'));
      const reason = script ? judge(script.text, cwd, depth + 1) : '';
      if (reason) return reason;
    }
    if (name === 'eval') {
      const reason = judge(args.map((w) => w.text).join(' '), cwd, depth + 1);
      if (reason) return reason;
    }
  }
  for (const sub of substitutions(code)) {
    const reason = judge(sub.startsWith('`') ? sub.slice(1, -1) : sub.slice(2, -1), cwd, depth + 1);
    if (reason) return reason;
  }
  return '';
}

function verdict(call) {
  if (process.env.DAMI_SAFE_OPS === '0') return '';
  if (!call || (call.tool_name && call.tool_name !== 'Bash')) return '';
  const input = call.tool_input || call;
  return judge(String(input.command || ''), call.cwd || process.cwd(), 0);
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    let reason = '';
    try { reason = verdict(JSON.parse(raw)); } catch { reason = ''; }
    if (reason) {
      process.stderr.write(`${reason}\n`);
      process.exitCode = 2;
    }
  });
}

module.exports = { verdict };
