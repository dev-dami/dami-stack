#!/usr/bin/env node
// Plugin PreToolUse hook on Bash: refuse the host-damaging calls agents keep making.
// pkill -f and pgrep -f match the agent's own shell and kill it (exit 144) [observed], so a
// pgrep -f may only list;
// IS_SANDBOX skips Claude Code's root check, which the classifier reads as undermining
// oversight [observed]; a checker wrote /chk and /webci.log at the filesystem root [observed].
// Exit 2 refuses the call and shows stderr to the agent. Anything unexpected exits 0, and
// DAMI_SAFE_OPS=0 turns the guard off. The rules themselves: safe-ops.md in house-rules.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const sessionTmp = require('./session-tmp');
const { blankData, dropHeredocs, pieces, split, substitutions } = require('./wait-guard');
const { withoutRepoEnv } = require('../mcp/repo-env');

const SEE = ' See safe-ops.md in the skill house-rules.';
const MATCH_SELF = `pkill -f, pgrep -f and killall match your own shell. pgrep -f may only list: nothing in the call may kill or pass its output to a file or an unknown command. Kill only PIDs you recorded at launch (\`cmd & echo $! > "$TMPDIR/pids"\`), or \`kill -- -$PGID\`.${SEE}`;
const LOOP_SELF = `pgrep -f in a loop matches the loop's own shell, so the wait never ends. Wait on a PID (\`while kill -0 <pid> 2>/dev/null; do sleep 5; done\`), or write the pattern as \`[x]yz\`, which does not match itself.${SEE}`;
const ROOT_CHECK = `Never get around the root or permission check. Run as a non-root user, or in a container: \`podman run --rm -v "$PWD":/w -w /w <image> <cmd>\`.${SEE}`;
const KILL_ALONE = `Kill in its own call; only echo, printf, sleep, wait, true, : or another kill may follow it.${SEE}`;
const UNSET_TMP = (own) => (own ? ` $TMPDIR is not certain in this call: write the folder out, ${own}.` : ' $TMPDIR is unset here, so it expands to nothing: set it first (`export TMPDIR=$(mktemp -d)`).');
const HOST_PATH = (p, word, own) => `${word === p ? p : `${word} (${p})`} is a host-global path. Write only inside your tree, $TMPDIR (\`mktemp -d\`) or the scratchpad.${/\$\{?TMPDIR\b/.test(word) && !process.env.TMPDIR ? UNSET_TMP(own) : ''}${SEE}`;
const LEAVES_TMP = (word, own) => `${word} may leave the session folder. After $TMPDIR use plain names only: no other variable, substitution, glob, \`..\` or link. Or write the folder out, ${own}.${SEE}`;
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
const AFTER_KILL = new Set(['', 'echo', 'printf', 'sleep', 'true', ':', 'wait', 'kill', 'kill-probe', '}', ')', 'done', 'fi', 'esac']);
const DEVICES = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
const VAR = /\$\{(\w+)\}|\$(\w+)/g;

// Shell words of one piece: { text, quoted, bare, parts, redirect }. parts holds each run of
// text with its quote: ' or ", true after a backslash, false for none; bare marks an unquoted
// expansion or glob. A `>` target is marked redirect and a `<` target input; fd duplications such as 2>&1 are dropped.
function words(piece) {
  const out = [];
  let cur = null;
  let quote = '';
  let redirect = false;
  let input = false;
  const end = () => { if (cur) out.push(cur); cur = null; };
  const add = (c, quoted) => {
    if (!cur) { cur = { text: '', quoted: false, bare: false, parts: [], redirect, input }; redirect = false; input = false; }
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
    if (quote === '"' && ((c === '$' && piece[i + 1] === '(') || c === '`')) { const j = sub(i); add(piece.slice(i, j + 1), quote); i = j; continue; }
    if (quote === '"' && c === '\\' && /["\\$`]/.test(piece[i + 1] || '')) { add(piece[i + 1], true); i += 1; continue; }
    if (quote) { if (c === quote) quote = ''; else add(c, quote); continue; }
    if (c === '"' || c === "'") { quote = c; add('', quote); continue; }
    if (c === '\\') { add(piece[i + 1] || '', true); i += 1; continue; }
    if ((c === '$' && piece[i + 1] === '(') || c === '`') { const j = sub(i); add(piece.slice(i, j + 1), false); i = j; continue; }
    if (/\s/.test(c)) { end(); continue; }
    if (c === '>') {
      if (cur && /^[0-9&]*$/.test(cur.text) && !cur.quoted) cur = null; else end();
      if (piece[i + 1] === '>') i += 1;
      if (piece[i + 1] === '&') { i += 1; if (/[0-9-]/.test(piece[i + 1] || '')) { while (/[0-9-]/.test(piece[i + 1] || '')) i += 1; continue; } }
      redirect = true;
      continue;
    }
    if (c === '<') { end(); input = true; continue; }
    add(c, false);
  }
  end();
  return out;
}

// The executable a word names: /bin/mkdir and ./mkdir both run mkdir.
const base = (text) => (text.includes('/') && !/^[$`]/.test(text) ? path.basename(text) : text);

// The command a word names, past the unquoted ( of a subshell: (touch x) runs touch.
const cmdWord = (w) => base(w.quoted ? w.text : w.text.replace(/^\(+/, ''));

// The index of the command word of a piece, after env assignments, redirections and
// wrappers such as `sudo -u x` or `env -i`, with their options.
function head(list) {
  let i = 0;
  for (;;) {
    while (i < list.length && (list[i].redirect || /^\w+=/.test(list[i].text) || /^[({!]+$/.test(list[i].text))) i += 1;
    const name = i < list.length ? cmdWord(list[i]) : '';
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

// True when the call unsets TMPDIR or sets it to nothing, so $TMPDIR/x is /x whatever it was before.
const emptiesTmp = (command) => /(?:^|[\s;&|(])TMPDIR=(?:""|'')?(?=[\s;&|)]|$)|\bunset\s+(?:-v\s+)?TMPDIR\b/.test(command);

// Commands after which $TMPDIR may differ from the session's export, or that run as someone else.
const MOVES_TMP = /(?<![\w.-])(?:env|sudo|doas|su|ssh|unset|source|eval|exec)(?![\w.-])|(?:^|[;&|({\n]|\b(?:do|then|else)\s)\s*\.\s/;

// A link made in the call could lead a later write out of the session's folder.
const LINKS = /(?<![\w.-])ln(?![\w.-])/;

// The session's folder when $TMPDIR surely names it in this call, else ''. Any mention of
// TMPDIR beyond reading $TMPDIR or ${TMPDIR} is unclear, so it doesn't count.
function trustedTmp(command, own) {
  const text = dropHeredocs(command).replace(/['"\\]/g, '');
  return MOVES_TMP.test(text) || LINKS.test(text) || /TMPDIR/.test(text.replace(/\$TMPDIR\b|\$\{TMPDIR\}/g, '')) ? '' : own;
}

// The fields a word expands to, as the shell would: ~ and variables expand, an unset
// variable expands to nothing, and unquoted expansions split at whitespace. Returns null
// when a variable is set by the call itself, so its value is unknown. tmp stands in for an
// unset TMPDIR; callers that delete never pass it.
function fields(w, cwd, command, tmp = '') {
  let unknown = false;
  const value = (text) => text.replace(VAR, (_, a, b) => {
    const name = a || b;
    if (name === 'PWD') return cwd;
    if (name === 'HOME') return process.env.HOME || os.homedir();
    if (name === 'TMPDIR' && emptiesTmp(command)) return '';
    if (setHere(name, command)) { unknown = true; return ''; }
    return process.env[name] || (name === 'TMPDIR' ? tmp : '');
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

// True when a word that names $TMPDIR is sure to land in the session's folder: nothing else in
// it expands (the digits of $$ and $! aside, and one plain {a,b} list), and no link on disk leads out.
function staysInTmp(w, own) {
  const rest = w.text.replace(/\$TMPDIR\b|\$\{TMPDIR\}|\$[$!]/g, '');
  if (/[$`]/.test(rest) || w.parts.some((part) => !part.quoted && /[*?[]/.test(part.text))) return false;
  const last = w.parts[w.parts.length - 1];
  const closers = last.quoted ? 0 : /\)*$/.exec(last.text)[0].length; // An unquoted ) closes a subshell.
  const text = w.text.slice(0, w.text.length - closers).replace(/\$TMPDIR\b|\$\{TMPDIR\}/g, own);
  const list = /\{(\w[\w.-]*(?:,\w[\w.-]*)+)\}/.exec(text);
  const all = list ? list[1].split(',').map((item) => text.replace(list[0], item)) : [text];
  return all.every((p) => {
    if (!path.isAbsolute(p) || /[{}]|(?:^|\/)\.\.(?:\/|$)/.test(p)) return false;
    try {
      let real = path.resolve(p);
      while (!fs.lstatSync(real, { throwIfNoEntry: false })) real = path.dirname(real);
      return inside(path.resolve(p), own) && inside(fs.realpathSync(real), fs.realpathSync(own));
    } catch { return false; } // A dangling link, or a path that can't be read.
  });
}

// True when an absolute path is a host-global location: outside home, temp, the cwd and
// its git tree. Relative paths are never judged, since a cd earlier in the call moves them.
function hostGlobal(p, cwd) {
  if (!path.isAbsolute(p) || DEVICES.test(p)) return false;
  const target = path.resolve(p);
  const safe = [os.homedir(), os.tmpdir(), '/tmp', '/var/tmp', process.env.TMPDIR].filter(Boolean);
  if (target === os.homedir()) return true;
  if (safe.some((dir) => inside(target, dir))) return false;
  if (inside(target, cwd) && path.resolve(cwd) !== path.parse(cwd).root) return false;
  const top = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true, timeout: 3000, env: withoutRepoEnv() });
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

const PGREP_F = /\bpgrep\s+(?:-\w+\s+)*-\w*f\b/;
// kill -0 tests PIDs and kill -l lists signals; any other option or word makes it a real kill.
const PID = String.raw`(?:\d+|\$\w+|\$\{\w+\}|\$[$!]|\$\(\s*cat\s+[^\s()\x60;|&<>]+\s*\))`;
const PROBE = new RegExp(String.raw`^kill\0(?:-0(?:\0${PID})*|-l(?:\0\w+)?)\0?\)*$`);
const QUIET = String.raw`(?:[ \t]*[\d&]*>[ \t]*(?:&\d|/dev/null))*`;
const RAW_PROBE = new RegExp(String.raw`\bkill[ \t]+(?:-0(?:[ \t]+(?:${PID}|"${PID}"))*|-l(?:[ \t]+\w+)?)${QUIET}(?=[ \t]*['"]?[ \t]*(?:[;|)\n]|&(?!>)|$))`, 'g');
// Any mention of a kill, once quotes, backslashes and the probes are gone.
// It reads data too: a pgrep -f beside the word is unclear, so it is refused.
const KILL_WORD = /(?<![a-z])(?:p|x|sig|task|ts)?kill/i;
const mentionsKill = (raw) => KILL_WORD.test(raw.replace(RAW_PROBE, '').replace(/['"\\]/g, ''));
// Commands that only show what they are given, so pgrep output may reach them.
const SHOWS = new Set(['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'wc', 'cut', 'tr', 'nl', 'column', 'echo', 'printf', 'ps', 'ls', 'test', '[', '[[']);
// The rest of what may share a call with captured pgrep output: nothing that takes an action.
// printf -v only sets a variable, as P=$(...) does.
const INERT = new Set(['', 'pgrep', 'printf', 'true', 'false', ':', 'sleep', 'date', 'for', 'break', 'continue', 'exit', '}', ')', 'done', 'fi']);
// A group or loop whose output is piped or redirected, or exec moving the whole call's output.
const GROUP_OUT = /(?:[})]|\b(?:done|fi|esac))\s*(?:[\d&]*>|\|(?!\|))|\bexec\s+[\d&]*>/;

// One piece as { text, list, name }, seen past keywords such as `if`, `do` and `!`.
function simple(raw) {
  const text = raw.replace(/^\s*(?:(?:if|then|elif|else|do|while|until)\s+|[!{(]\s*)+/, '');
  const list = words(text);
  return { text, list, name: list[head(list)] ? cmdWord(list[head(list)]) : '' };
}

// True when awk has no option but -F and -v, and its program is all here and runs, reads in
// and writes nothing. @ covers @include, @load and calls by name.
function awkShows(args) {
  let k = 0;
  while (k < args.length && /^-[Fv]/.test(args[k].text)) k += args[k].text.length === 2 ? 2 : 1;
  const program = args[k];
  return Boolean(program) && !program.text.startsWith('-') && !/system|getline|[|>@]|\\\n/.test(program.text)
    && !program.parts.some((part) => part.quoted !== "'" && part.quoted !== true && /(?:^|[^\\])[$`]/.test(part.text));
}

// True unless printf may store its output with -v. Only its options before the format count (-- ends
// them), and a < target may come first; a variable in first place has an unknown value, so it may be -v.
function printfShows(args) {
  for (const w of args.filter((a) => !a.input)) {
    if (w.text === '--') return true;
    if (/^\$?-/.test(w.text)) { if (/v/.test(w.text)) return false; continue; }
    return !/^\$[\w{]/.test(w.parts[0].text);
  }
  return true;
}

// True when the command only shows its input. awk and xargs pass when they run nothing else.
function shows({ text, list, name }) {
  const args = () => list.slice(head(list) + 1).filter((w) => !w.redirect);
  if (name === 'awk') return awkShows(args());
  if (name === 'printf') return printfShows(args());
  if (name === 'xargs') return /^\s*xargs\s+(?:-r\s+|-n\s*\d+\s+)*(?:ps|echo)\s/.test(text);
  return SHOWS.has(name);
}

const toFile = (c) => c.list.some((w) => w.redirect && w.text !== '/dev/null');

// True when every command in the text, substitutions included, only shows or does nothing, and
// none writes a file, where a later call could read the PIDs.
const harmless = (command) => split(command).every((piece) => { const c = simple(piece.text); return !toFile(c) && (shows(c) || INERT.has(c.name)); })
  && substitutions(blankData(command)).every((sub) => harmless(inner(sub)));

const inner = (sub) => (sub.startsWith('`') ? sub.slice(1, -1) : sub.slice(2, -1));

// True when pgrep -f output leaves the screen: into a variable, a file, or a command that may
// act on it. A piece holding pgrep -f is fine when it prints (pgrep itself, a shell -c judged
// on its own, or a command that shows a substitution) and its pipe only shows.
function captured(command, code) {
  const list = split(command).map((piece) => ({ ...simple(piece.text), sep: piece.sep, holds: PGREP_F.test(blankData(piece.text)) }));
  if (GROUP_OUT.test(code) || (code.includes('<<') && list.some((c) => SHELLS.test(c.name)))) return true;
  return list.some((c, k) => {
    if (!c.holds) return false;
    if (toFile(c) || !(c.name === 'pgrep' || SHELLS.test(c.name) || shows(c))) return true;
    for (let j = k; list[j].sep === '|'; j += 1) if (!list[j + 1] || !shows(list[j + 1]) || toFile(list[j + 1])) return true;
    return false;
  });
}

// True when a pgrep -f sits in a while or until condition, or in any loop body.
function inLoop(code) {
  let conditions = 0;
  let bodies = 0;
  for (const m of code.matchAll(/(?<=(?:^|[;&|({\n'"`]|\b(?:do|then|else|if)\s)\s*)(?:while|until|do|done)\b|\bpgrep\s+(?:-\w+\s+)*-\w*f\b/g)) {
    if (m[0] === 'while' || m[0] === 'until') conditions += 1;
    else if (m[0] === 'do') { conditions = Math.max(0, conditions - 1); bodies += 1; }
    else if (m[0] === 'done') bodies = Math.max(0, bodies - 1);
    else if (conditions || bodies) return true;
  }
  return false;
}

// What else sits on the command line of the shell that runs a Bash call [observed].
const SHELL_LINE = `/bin/bash -c source ${os.homedir()}/.claude/shell-snapshots/snapshot-bash-0-a.sh && eval '' < /dev/null && pwd -P >| /tmp/claude-0-cwd`;

// True when every pgrep -f in the call has a literal bracketed pattern, [x]yz, that matches
// nothing in the call. A pattern that can't be read here counts as matching itself.
function cannotMatchSelf(raw) {
  const line = `${SHELL_LINE} ${raw}`;
  return raw.split(new RegExp(PGREP_F.source)).slice(1).every((rest) => {
    const m = /^\s+(?:"([^"$`]+)"|'([^'$]+)'|([^\s"'$`\\;&|<>()]+))(?=\s*(?:[;|&)>\n'"`]|\d>|\]|$))/.exec(rest);
    const pattern = m && (m[1] || m[2] || m[3]);
    if (!pattern || !/\[\w\]/.test(pattern) || /\[[:.=]|\\\w/.test(pattern)) return false;
    try { return !new RegExp(pattern, 'i').test(line); } catch { return false; }
  });
}

// The reason to refuse the pgrep -f in this code, or ''. top is the whole call: a file or an
// exported variable written inside sh -c is still there for a later command.
function judgePgrep(command, code, top) {
  // A process substitution, <(...) or >(...), hands output on unseen.
  if (mentionsKill(top) || /[<>]\(/.test(code)) return MATCH_SELF;
  if (inLoop(code) && !cannotMatchSelf(top)) return LOOP_SELF;
  return captured(command, code) && !harmless(top) ? MATCH_SELF : '';
}

// Returns a reason to refuse, or '' to allow. Shell run through sh -c, eval or a command
// substitution is judged the same way, a few levels deep. tmp is { own, trusted }: the session's
// temp folder, and the same when $TMPDIR surely names it here.
function judge(raw, cwd, depth, tmp, top = raw) {
  if (depth > 4) return '';
  const command = dropHeredocs(raw);
  const code = blankData(command);
  if (/\bpkill\s+(?:-\w+\s+)*-\w*f\b|\bkillall\b/.test(code)) return MATCH_SELF;
  if (PGREP_F.test(code)) {
    const reason = judgePgrep(command, code, top);
    if (reason) return reason;
  }
  if (/\bIS_SANDBOX=|--dangerously-skip-permissions\b/.test(code)) return ROOT_CHECK;

  const parsed = pieces(command).map(words).filter((list) => list.length);
  const names = parsed.map((list) => {
    const at = head(list);
    const name = list[at] ? cmdWord(list[at]) : '';
    const line = ['kill', ...list.slice(at + 1).filter((w) => !w.redirect).map((w) => w.text)].join('\0');
    return name === 'kill' && PROBE.test(line) ? 'kill-probe' : name;
  });
  // A kill may end a chain (`sleep 5 && kill $!`); only harmless commands may follow it.
  const firstKill = names.findIndex((n) => n === 'kill' || n === 'pkill');
  if (firstKill >= 0 && names.slice(firstKill + 1).some((n) => !AFTER_KILL.has(n))) return KILL_ALONE;

  for (let k = 0; k < parsed.length; k += 1) {
    const list = parsed[k];
    const name = names[k];
    const args = list.slice(head(list) + 1).filter((w) => !w.redirect);
    const operands = args.filter((w) => w.quoted || !w.text.startsWith('-'));
    const targets = list.filter((w) => w.redirect);
    const written = ['cp', 'mv'].includes(name) ? moved(name, args) : operands;
    const [dest] = written;
    if (WRITERS.has(name)) targets.push(...written);
    if (name === 'rm' && args.some((w) => !w.quoted && (/^-\w*[rR]/.test(w.text) || w.text === '--recursive'))) {
      const loose = looseRm(operands, command, cwd);
      if (loose) return LOOSE_RM(loose.text);
    }
    // mv deletes its sources, so only its destination may use the session's folder.
    const deletes = (w) => !w.redirect && (name === 'rm' || name === 'rmdir' || (name === 'mv' && w !== dest));
    for (const w of targets) {
      if (tmp.trusted && !deletes(w) && /\$(?:TMPDIR\b|\{TMPDIR\})/.test(w.text) && !staysInTmp(w, tmp.own)) return LEAVES_TMP(w.text, tmp.own);
      const bad = (fields(w, cwd, command, deletes(w) ? '' : tmp.trusted) || []).find((p) => hostGlobal(p, cwd));
      if (bad) return HOST_PATH(bad, w.text, tmp.own);
    }
    if (SHELLS.test(name)) {
      const c = args.findIndex((w) => !w.quoted && /^-\w*c\w*$/.test(w.text));
      const script = c >= 0 && args.slice(c + 1).find((w) => w.quoted || !w.text.startsWith('-'));
      const reason = script ? judge(script.text, cwd, depth + 1, tmp, top) : '';
      if (reason) return reason;
    }
    if (name === 'eval') {
      const script = args.map((w) => w.text).join(' ');
      // The outer call blanks quoted text, so it can't see where an eval's output goes.
      const reason = PGREP_F.test(script) ? MATCH_SELF : judge(script, cwd, depth + 1, tmp, top);
      if (reason) return reason;
    }
  }
  for (const sub of substitutions(code)) {
    const reason = judge(inner(sub), cwd, depth + 1, tmp, top);
    if (reason) return reason;
  }
  return '';
}

function verdict(call) {
  if (process.env.DAMI_SAFE_OPS === '0') return '';
  if (!call || (call.tool_name && call.tool_name !== 'Bash')) return '';
  const input = call.tool_input || call;
  const command = String(input.command || '');
  const own = process.env.TMPDIR ? '' : sessionTmp.find(call.session_id);
  return judge(command, call.cwd || process.cwd(), 0, { own, trusted: own && trustedTmp(command, own) });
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

module.exports = { verdict, words, head, cmdWord, hostGlobal };
