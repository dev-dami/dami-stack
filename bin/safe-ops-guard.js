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
const { blankData, dropHeredocs, pieces } = require('./wait-guard');

const SEE = ' See safe-ops.md in the skill house-rules.';
const MATCH_SELF = `pkill -f, pgrep -f and killall match your own shell. Kill only PIDs you recorded at launch (\`cmd & echo $! > "$TMPDIR/pids"\`), or \`kill -- -$PGID\`.${SEE}`;
const ROOT_CHECK = `Never get around the root or permission check. Run as a non-root user, or in a container: \`podman run --rm -v "$PWD":/w -w /w <image> <cmd>\`.${SEE}`;
const KILL_ALONE = `Kill in its own call, with nothing chained after it.${SEE}`;
const HOST_PATH = (p) => `${p} is a host-global path. Write only inside your tree, $TMPDIR (\`mktemp -d\`) or the scratchpad.${SEE}`;
const LOOSE_RM = (w) => `rm -r on unquoted ${w} can expand anywhere. Quote it and resolve it first, or name the exact path.${SEE}`;

const WRITERS = new Set(['rm', 'rmdir', 'mkdir', 'tee', 'cp', 'mv', 'touch']);
const PREFIX = new Set(['sudo', 'command', 'exec', 'nice', 'nohup', 'env']);
const DEVICES = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;

// Shell words of one piece: { text, quoted, redirect }. A `>` target is marked redirect;
// fd duplications such as 2>&1 are dropped.
function words(piece) {
  const out = [];
  let cur = null;
  let quote = '';
  let redirect = false;
  const end = () => { if (cur) out.push(cur); cur = null; };
  const add = (c, quoted) => {
    if (!cur) { cur = { text: '', quoted: false, redirect }; redirect = false; }
    cur.text += c;
    if (quoted) cur.quoted = true;
  };
  for (let i = 0; i < piece.length; i += 1) {
    const c = piece[i];
    if (quote) { if (c === quote) quote = ''; else add(c, true); continue; }
    if (c === '"' || c === "'") { quote = c; add('', true); continue; }
    if (c === '\\') { add(piece[i + 1] || '', true); i += 1; continue; }
    if ((c === '$' && piece[i + 1] === '(') || c === '`') {
      // A command substitution stays one word, whatever spaces it holds.
      let j = i + 1;
      if (c === '`') { while (j < piece.length && piece[j] !== '`') j += 1; } else {
        let depth = 0;
        for (; j < piece.length; j += 1) { if (piece[j] === '(') depth += 1; else if (piece[j] === ')' && --depth === 0) break; }
      }
      add(piece.slice(i, j + 1), false);
      i = j;
      continue;
    }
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

// The command name of a piece, after env assignments and wrappers such as sudo.
function head(list) {
  let i = 0;
  while (i < list.length && (list[i].redirect || /^\w+=/.test(list[i].text) || PREFIX.has(list[i].text) || /^[({!]+$/.test(list[i].text))) i += 1;
  return i;
}

// Expands ~, $HOME, $TMPDIR, $PWD and other set variables. Returns null when a variable is
// unset, or with blank true, the text with unset variables removed.
function expand(text, cwd = process.cwd(), blank = false) {
  let unset = false;
  const out = text
    .replace(/^~(?=\/|$)/, os.homedir())
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (_, a, b) => {
      const name = a || b;
      const value = name === 'TMPDIR' ? (process.env.TMPDIR || os.tmpdir()) : name === 'PWD' ? cwd : process.env[name];
      if (value === undefined) unset = true;
      return value || '';
    });
  return unset && !blank ? null : out;
}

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
// pass. A variable the call never sets refuses only at the path root: $X, $X/ or $X/*.
// A glob refuses when bare (*, .*), right under home or / (~/*, /*), or under a host-global dir.
function looseRm(operands, command, cwd) {
  const setHere = (name) => new RegExp(`(?:^|[\\s;&|(])${name}=|\\bfor\\s+${name}\\s+in\\b|\\bread\\s+(?:-\\w+\\s+)*${name}\\b`).test(command);
  return operands.find((w) => {
    if (w.quoted || /^(?:\$\(|`)/.test(w.text)) return false;
    const lead = /^\$\{?(\w+)\}?(.*)$/.exec(w.text);
    if (lead && !['HOME', 'TMPDIR', 'PWD'].includes(lead[1]) && process.env[lead[1]] === undefined) {
      return !setHere(lead[1]) && /^\/*\.?\*?$/.test(lead[2]);
    }
    if (/^\.?\*$/.test(w.text)) return true;
    const p = expand(w.text, cwd, true);
    const glob = p.search(/[*?[]/);
    if (glob < 0) return false;
    const dir = path.resolve(cwd, p.slice(0, glob).replace(/[^/]*$/, '') || '.');
    const cut = p.slice(0, glob).lastIndexOf('/');
    if (cut >= 0 && /^\/\.?\*$/.test(p.slice(cut)) && (dir === os.homedir() || dir === path.parse(dir).root)) return true;
    return path.isAbsolute(p) && dir !== os.homedir() && hostGlobal(dir, cwd);
  });
}

// Returns a reason to refuse, or '' to allow.
function verdict(call) {
  if (process.env.DAMI_SAFE_OPS === '0') return '';
  if (!call || (call.tool_name && call.tool_name !== 'Bash')) return '';
  const input = call.tool_input || call;
  const command = dropHeredocs(String(input.command || ''));
  const cwd = call.cwd || process.cwd();
  const code = blankData(command);
  if (/\b(?:pkill|pgrep)\s+(?:-\w+\s+)*-\w*f\b|\bkillall\b/.test(code)) return MATCH_SELF;
  if (/\bIS_SANDBOX=|--dangerously-skip-permissions\b/.test(code)) return ROOT_CHECK;

  const parsed = pieces(command).map(words).filter((list) => list.length);
  const names = parsed.map((list) => (list[head(list)] || { text: '' }).text);
  const trivial = (name) => ['true', ':', 'wait'].includes(name);
  // A kill may end a chain (`sleep 5 && kill $!`); nothing may run after it.
  const firstKill = names.findIndex((n) => n === 'kill' || n === 'pkill');
  if (firstKill >= 0 && names.slice(firstKill + 1).some((n) => !trivial(n) && n !== 'kill')) return KILL_ALONE;

  for (let k = 0; k < parsed.length; k += 1) {
    const list = parsed[k];
    const name = names[k];
    const args = list.slice(head(list) + 1).filter((w) => !w.redirect);
    const operands = args.filter((w) => w.quoted || !w.text.startsWith('-'));
    const targets = list.filter((w) => w.redirect);
    if (WRITERS.has(name)) targets.push(...(['cp', 'mv'].includes(name) ? operands.slice(-1) : operands));
    if (name === 'rm' && args.some((w) => !w.quoted && /^-\w*[rR]/.test(w.text))) {
      const loose = looseRm(operands, command, cwd);
      if (loose) return LOOSE_RM(loose.text);
    }
    for (const w of targets) {
      const p = expand(w.text, cwd);
      if (p && hostGlobal(p, cwd)) return HOST_PATH(w.text);
    }
  }
  return '';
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
