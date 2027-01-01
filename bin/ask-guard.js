#!/usr/bin/env node
// Plugin PreToolUse hook: put the calls that hurt someone else's things, or can't be undone,
// in front of the user. It answers "ask", which opens the permission prompt even under
// bypassPermissions [observed, 2.1.358, and in T3 Code full access by its source]; with nobody
// to ask (claude -p, hub workers) the call is refused instead [observed].
// Each rule comes from real traces: a Ctrl-C sent into another session, a seed run on the live
// database, a live build deleted, a production rollback nobody asked for. Where the machine can
// tell harm from routine (is the tree dirty, whose process is it) the rule looks, so that
// ordinary work never prompts. safe-ops-guard.js refuses; this one asks.
// Anything unexpected stays silent, and DAMI_ASK=0 turns the guard off.
// What a call would make or touch is noted under its tool_use_id. As a PostToolUse hook (--ran)
// the guard keeps the notes that came true: tmux sessions the user approved or this session made.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { blankData, dropHeredocs, split, substitutions } = require('./wait-guard');
const { words, head, cmdWord, hostGlobal } = require('./safe-ops-guard');
const { withoutRepoEnv } = require('../mcp/repo-env');

const TAIL = ' Approve only if you asked for it. (Agent: if nobody can answer, don\'t retry or route around this; carry on and report it under Needs OK.)';
const LIVE = /(?:^|[^a-z])(?:live|prod|production)(?![a-z])/i;
const SCRATCH_DB = /test|tmp|temp|scratch|bench|(?:^|_)ci(?:_|$)/i;
// Output any build can make again, so losing it is never a loss of work.
const REBUILT = /^(?:node_modules|dist|build|out|target|coverage|\.next|\.turbo|\.vite|\.cache|\.?zig-cache|zig-out|__pycache__|\.venv|venv|test-results|playwright-report)$/;
// Worktrees agents make for themselves: resetting one from inside is how a worker starts.
const AGENT_TREE = /^.*(?:\/\.claude\/worktrees\/|\/\.dami\/hub\/[^/]+\/worktrees\/)[^/]+\//;
const STATE_MAX_AGE = 14 * 86400000;
const MAX_REASONS = 5;

const sh = (cmd, args, cwd, timeout = 2500) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, windowsHide: true, env: { ...withoutRepoEnv(), GIT_TERMINAL_PROMPT: '0' } });
  return r.status === 0 ? r.stdout : null;
};
const lines = (text) => (text || '').split('\n').filter(Boolean);
const some = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
const home = () => process.env.HOME || os.homedir();
const within = (p, dir) => p === dir || p.startsWith(`${dir}${path.sep}`);
const isTemp = (p) => ['/tmp', '/var/tmp', os.tmpdir(), process.env.TMPDIR].some((d) => d && within(p, path.resolve(d)));

// The tmux sessions this session started, and what the user approved doing to others, one small
// file per session. A line "?id key" is only a note of what call id would do; a bare key is
// settled. Keys hold tmux's own id for the session, since a name can pass to another one. Folders
// have no such exemption: making one says nothing about what was put in it since.
function ledger(session) {
  const dir = path.join(home(), '.dami', 'ask');
  const file = path.join(dir, String(session || 'none').replace(/[^\w-]/g, ''));
  let known = new Set();
  try { known = new Set(lines(fs.readFileSync(file, 'utf8'))); } catch { /* first use */ }
  const add = (line) => {
    if (known.has(line)) return;
    known.add(line);
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const name of fs.readdirSync(dir)) {
        const old = path.join(dir, name);
        if (old !== file && Date.now() - fs.statSync(old).mtimeMs > STATE_MAX_AGE) fs.rmSync(old, { force: true });
      }
      fs.appendFileSync(file, `${line}\n`);
    } catch { /* without the file the guard only asks more often */ }
  };
  return {
    has: (key) => known.has(key),
    note: (id, key) => { if (id) add(`?${id} ${key}`); },
    // The call ran, so what the user approved is settled. A session the call meant to start is
    // this one's only if tmux gave it a higher id than any there was before.
    settle(id) {
      const notes = id ? [...known].filter((line) => line.startsWith(`?${id} `)).map((line) => line.slice(id.length + 2)) : [];
      const live = notes.some((key) => key.startsWith('new:')) ? sessions() : null;
      for (const key of notes) {
        const [, last, name] = /^new:(-?\d+):(.*)$/.exec(key) || [];
        if (!name) add(key);
        else if (live && live.has(name) && live.get(name).id > Number(last)) add(`own:${live.get(name).tag}`);
      }
    },
  };
}

// True when a cd into p works: it is a folder, and this user may enter it.
const isDir = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isDirectory(); } catch { return false; } };

// The simple commands of a call in order, each as { name, args, text, cwd, vars, chain }.
// Literal assignments, cd and a for over plain words are followed, so `O=/x; cd $O && rm -rf y`
// names /x/y. A word that still holds a $ or ` could not be read. cwd is '' once it is unknown,
// vars is what the command itself sees, and commands joined by && share a chain number: a later
// one runs only if the earlier ones worked. Where a cd may have failed or been skipped, what
// follows is listed for both folders.
function commands(raw, cwd, vars = new Map(), depth = 0, call = { chain: 0, made: new Set() }) {
  if (depth > 4) return [];
  const command = dropHeredocs(raw);
  const out = [];
  const stack = [];
  let dir = cwd;
  let other = null; // Where the shell is if a cd didn't happen, as { dir, chain, missing }; not within that cd's own chain.
  let sure = true; // Nothing earlier in this chain can keep the next command from running.
  let ended = '';
  let chain = call.chain += 1;
  const value = (w) => w.parts.map((part, k) => {
    if (part.quoted === "'" || part.quoted === true) return part.text;
    const text = !part.quoted && k === 0 ? part.text.replace(/^~(?=\/|$)/, home()) : part.text;
    return text.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, a, b) => {
      const name = a || b;
      if (vars.has(name)) return vars.get(name);
      if (name === 'HOME') return home();
      if (name === 'PWD' && dir) return dir;
      return process.env[name] === undefined ? all : process.env[name];
    });
  }).join('');
  const loops = new Map();
  let joined = true;
  for (const { text: each, sep } of split(command)) {
    if (!joined) { chain = call.chain += 1; sure = ended !== '||'; }
    // cd x || exit: past this, the cd worked.
    if (ended === '||' && other && other.missing && /^\s*[{(]?\s*(?:exit|return)\b/.test(each)) other = null;
    joined = sep === '&&';
    ended = sep;
    const loop = /^\s*(?:do\s+)?for\s+(\w+)\s+in\s+([^$`*?[]+)$/.exec(each);
    if (loop) { loops.set(loop[1], words(loop[2]).map((w) => w.text).slice(0, 20)); vars.set(loop[1], `$${loop[1]}`); continue; }
    if (/^\s*for\s+(\w+)/.test(each)) { const name = /for\s+(\w+)/.exec(each)[1]; vars.set(name, `$${name}`); loops.delete(name); }
    const used = [...loops.keys()].find((k) => !/^\s*(?:do\s+)?cd\s/.test(each) && new RegExp(`\\$\\{?${k}\\b`).test(each));
    for (const item of used ? loops.get(used) : ['']) {
      if (used) vars.set(used, item);
      one(each);
    }
    if (used) vars.set(used, `$${used}`);
  }
  return out;

  function one(piece) {
    const bare = substitutions(blankData(piece)).reduce((text, sub) => text.replace(sub, ''), blankData(piece));
    // What ( ) encloses keeps its folder and variables to itself; the () of a function doesn't count.
    const parens = bare.replace(/[\w-]+\s*\(\)/g, '');
    const opens = (parens.match(/\(/g) || []).length;
    const closes = (parens.match(/\)/g) || []).length;
    for (let k = 0; k < opens; k += 1) stack.push({ dir, other, held: new Map(vars) });
    const list = words(piece.replace(/^\s*(?:(?:if|then|elif|else|do|while|until)\s+|[\w-]+\s*\(\)\s*|[!{(]\s*)+/, '')).filter((w) => !w.input);
    const at = head(list);
    // Before a command an assignment holds for that command alone. One that can't be read is kept
    // as $NAME, so that an inherited value doesn't stand in for it.
    const scope = new Map(vars);
    for (const w of list.slice(0, at)) {
      const m = /^(\w+)=/.exec(w.text);
      if (!m) continue;
      const text = value(w).slice(m[0].length);
      (list[at] ? scope : vars).set(m[1], /[$`]/.test(text) ? `$${m[1]}` : text);
    }
    const name = list[at] ? cmdWord(list[at]) : '';
    const words_ = list.slice(at + 1).filter((w) => !w.redirect);
    const args = words_.map(value);
    // An unquoted ) at the end closes a subshell; one that ends a $(...) is part of the word.
    if (closes && args.length && !words_[args.length - 1].quoted) args[args.length - 1] = args[args.length - 1].replace(new RegExp(`\\){1,${closes}}$`), '');
    if (name === 'export') for (const a of args) { const m = /^(\w+)=([\s\S]*)$/.exec(a); if (m) vars.set(m[1], unread(m[2]) ? `$${m[1]}` : m[2]); }
    if (name === 'unset') for (const a of operands(args)) vars.set(a, '');
    const writes = list.some((w) => w.redirect && !/^\/dev\//.test(w.text) && !isTemp(path.resolve(dir || '/', value(w))));
    const places = other && other.chain !== chain && other.dir !== dir ? [dir, other.dir] : [dir];
    if (name) for (const at_ of places) out.push({ name, args, cwd: at_, chain, vars: scope, fresh: call.made.has(at_), writes, env: list.slice(0, at).map(value).join(' '), text: [name, ...args].join(' ') });
    if (dir && creates(name, args)) for (const a of operands(args)) for (const p of [a, path.basename(a, '.git')]) call.made.add(path.resolve(dir, p));
    if (name === 'cd') {
      const to = operands(args)[0] || (args.includes('-') ? '$OLDPWD' : home());
      const next = !unread(to) && (dir || path.isAbsolute(to)) ? path.resolve(dir || '/', to) : '';
      const missing = Boolean(next) && !isDir(next);
      if (other) {
        const too = unread(to) ? '' : path.resolve(other.dir, to);
        other = too && isDir(too) && sure ? { ...other, dir: too } : other;
        if (other.dir === next) other = null;
      } else if (dir && (missing || !sure)) other = { dir, chain, missing: missing && sure };
      dir = next;
      if (missing) sure = false;
    } else if (!/^(?:|set|true|:|echo|export|unset|pwd)$/.test(name)) sure = false;
    if (/^(?:ba|z|da|k)?sh$/.test(name)) {
      const c = args.findIndex((a) => /^-\w*c\w*$/.test(a));
      if (c >= 0 && args[c + 1]) for (const at_ of places) out.push(...commands(args[c + 1], at_, new Map(scope), depth + 1, call));
    }
    if (name === 'ssh') {
      // The far side's disk can't be read from here, so only rules that go by the words apply.
      const at = args.findIndex((a, k) => !a.startsWith('-') && !/^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[k - 1] || ''));
      if (at >= 0 && args[at + 1]) out.push(...commands(args.slice(at + 1).join(' '), '', new Map(), depth + 1, call).map((c) => ({ ...c, remote: true })));
    }
    if (name === 'eval') for (const at_ of places) out.push(...commands(args.join(' '), at_, vars, depth + 1, call));
    for (const s of substitutions(blankData(piece))) for (const at_ of places) out.push(...commands(s.startsWith('`') ? s.slice(1, -1) : s.slice(2, -1), at_, new Map(vars), depth + 1, call));
    for (let k = 0; k < closes && stack.length; k += 1) {
      const outer = stack.pop();
      ({ dir, other } = outer);
      vars.clear();
      for (const [key, held] of outer.held) vars.set(key, held);
    }
  }
}

const operands = (args) => args.filter((a) => !a.startsWith('-'));
const unread = (text) => /[$`]/.test(text);
// True when the command makes the folders it names.
const creates = (name, args) => name === 'mkdir' || (/^(?:git|gh)$/.test(name) && /\b(?:clone|worktree add|init)\b/.test(args.join(' ')));

// ---- Whose session is it?

// The sessions tmux has now, as name => { id, tag }: none without a server, null when it can't
// tell. The tag adds the time of creation, since ids start over with the server.
function sessions() {
  const r = spawnSync('tmux', ['list-sessions', '-F', '#{session_id} #{session_created} #{session_name}'], { encoding: 'utf8', timeout: 2500, windowsHide: true });
  if (r.status === 0) {
    return new Map(lines(r.stdout).map((l) => {
      const [id, created, ...name] = l.split(' ');
      return [name.join(' '), { id: Number(id.slice(1)), tag: `${id}.${created}` }];
    }));
  }
  return (r.error && r.error.code === 'ENOENT') || /no server running|error connecting/.test(r.stderr || '') ? new Map() : null;
}

function tmux({ args }, { book, id }) {
  if (args.some((a) => /^-[LS]/.test(a))) return ''; // A private server.
  const at = args.findIndex((a) => !a.startsWith('-'));
  const verb = args[at] || '';
  const option = (flag) => { const k = args.findIndex((a, j) => j > at && new RegExp(`^-\\w*${flag}`).test(a)); return k < 0 ? '' : args[k].replace(new RegExp(`^-\\w*${flag}`), '') || args[k + 1] || ''; };
  if (/^new(?:-session)?$/.test(verb)) {
    const fresh = option('s');
    const live = fresh && !unread(fresh) ? sessions() : null;
    if (live) book.note(id, `new:${Math.max(-1, ...[...live.values()].map((s) => s.id))}:${fresh}`);
    return '';
  }
  if (verb === 'kill-server') return 'This ends every tmux session on this machine.';
  if (!/^(?:send(?:-keys)?|kill-(?:session|window|pane)|killw|killp|respawn-\w+|respawn[pw]|paste-buffer|pasteb)$/.test(verb)) return '';
  const target = option('t');
  if (verb === 'kill-session' && args.some((a) => /^-\w*a/.test(a))) return 'This ends every tmux session but one.';
  const does = /^kill/.test(verb) ? 'ends' : /^respawn/.test(verb) ? 'restarts' : 'types into';
  if (!target || unread(target)) return `This ${does} a tmux session whose name can't be read from the command.`;
  const named = /^[%@$]/.test(target) ? (sh('tmux', ['display-message', '-p', '-t', target, '#{session_name}']) || target).trim() : target.replace(/^=/, '').replace(/[:.].*$/, '');
  const live = sessions();
  // tmux takes the start of a name for the whole of it.
  const name = !live || live.has(named) ? named : [...live.keys()].find((s) => s.startsWith(named)) || named;
  if (live && !/^[%@$]/.test(name) && !live.has(name)) return '';
  const { tag } = (live && live.get(name)) || {};
  // Leave to type into a session is not leave to end it.
  const key = tag ? `${does}:${tag}` : '';
  if (tag && (book.has(`own:${tag}`) || book.has(key))) return '';
  return { key, why: `This ${does} the tmux session "${name}", which this session did not start.` };
}

const proc = (pid, file) => { try { return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8'); } catch { return ''; } };

// True when the process or one it descends from carries this session's id. A process that can't
// be read counts as ours, so the guard stays quiet where there is no /proc.
function ours(pid, session) {
  for (let p = pid, k = 0; p > 1 && k < 20; k += 1) {
    const vars = proc(p, 'environ');
    if (!vars && p === pid) return true;
    if (vars.split('\0').includes(`CLAUDE_CODE_SESSION_ID=${session}`)) return true;
    p = Number((/^PPid:\s*(\d+)/m.exec(proc(p, 'status')) || [])[1] || 0);
  }
  return false;
}

const onPort = (port) => [...(sh('ss', ['-ltnpH', `sport = :${port}`]) || '').matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]));

function kill({ name, args }, { session, raw }) {
  let pids = [];
  if (name === 'fuser') {
    if (!args.some((a) => /^-\w*k/.test(a))) return '';
    pids = args.flatMap((a) => { const m = /^(\d+)\/tcp$/.exec(a); return m ? onPort(m[1]) : []; });
  } else {
    if (/^-(?:0|l)$/.test(args[0] || '')) return '';
    args.forEach((a, k) => {
      const file = /^(?:\$\(\s*cat\s+|\$\(\s*<\s*)([^\s$`)]+)\s*\)$/.exec(a);
      if (/^\d+$/.test(a)) pids.push(Number(a));
      else if (k > 0 && /^-\d+$/.test(a)) pids.push(Number(a.slice(1)));
      else if (file) { try { pids.push(...(fs.readFileSync(file[1], 'utf8').match(/\d+/g) || []).map(Number)); } catch { /* made later in the call */ } }
    });
    const port = /lsof\s[^|;&)]*-\w*i\s*(?:tcp)?:(\d+)/.exec(raw);
    if (port && (name === 'kill' || args.includes('kill'))) pids.push(...onPort(port[1]));
  }
  const other = pids.find((pid) => !ours(pid, session));
  if (!other) return '';
  return `This stops process ${other} (${proc(other, 'cmdline').split('\0').join(' ').trim().slice(0, 80)}), which this session did not start.`;
}

// ---- Is it production?

const DEPLOYS = [
  [/^(?:vercel|vc)(?:@\S+)?$/, (all) => {
    const a = all.filter((x, k) => !/^(?:--cwd|--token|-t|--scope|-S|--team|-T|--local-config|-A|--global-config|-Q)$/.test(all[k - 1] || ''));
    const [verb = '', next = ''] = operands(a);
    if (/^(?:promote|rollback)$/.test(verb)) return next !== 'status';
    if (/^(?:rm|remove)$/.test(verb) || (/^(?:alias|domains|dns|project|projects|env)$/.test(verb) && /^(?:set|rm|remove|move)$/.test(next))) return true;
    return !/^(?:ls|list|build|pull|inspect|logs|env|metrics|open|project|projects)$/.test(verb) && a.some((x, k) => x === '--prod' || x === '--target=production' || (x === '--target' && a[k + 1] === 'production'));
  }],
  [/^netlify$/, (a) => a.includes('deploy') && a.some((x) => /^--prod/.test(x) || x === '-p')],
  [/^wrangler$/, (a) => /^(?:deploy|delete|rollback)$/.test(operands(a)[0] || '') && !a.includes('--dry-run')],
  [/^(?:fly|flyctl)$/, (a) => /^(?:deploy|destroy)$/.test(operands(a)[0] || '') || /^apps? destroy/.test(operands(a).join(' '))],
  [/^railway$/, (a) => /^(?:up|down|delete)$/.test(operands(a)[0] || '')],
];

// The command past a package runner: `npx -y vercel rm` runs vercel.
function tool({ name, args }) {
  let list = [name, ...args];
  if (/^(?:npx|bunx|pnpx)$/.test(name)) list = args;
  else if (/^(?:pnpm|yarn|npm|bun)$/.test(name) && /^(?:dlx|exec|x)$/.test(args[0] || '')) list = args.slice(1);
  while (list.length && list[0].startsWith('-')) list = list.slice(1);
  return { name: path.basename(list[0] || ''), args: list.slice(1) };
}

function deploy(cmd) {
  const t = tool(cmd);
  const rule = DEPLOYS.find(([re]) => re.test(t.name));
  return rule && rule[1](t.args) ? `This changes what is live in production: ${`${t.name} ${t.args.join(' ')}`.slice(0, 100)}.` : '';
}

const MIGRATES = /(?:^|\s)(?:db:(?:migrate|push|reset|seed|drop)\S*|(?:drizzle-kit|prisma)\s+(?:migrate|push|drop|db)\b|alembic\s+(?:upgrade|downgrade)|knex\s+(?:migrate|seed)|manage\.py\s+(?:migrate|flush)|supabase\s+db\s+(?:push|reset))/;
const SQL = /^(?:psql|mysql|mariadb|sqlite3|dropdb|createdb)$/;
const SQL_WRITES = /\b(?:drop\s+(?:table|database|schema)|truncate\b|delete\s+from|alter\s+(?:table|database)|update\s+\S+\s+set|insert\s+into)\b/i;

function database(cmd, { seen, raw }) {
  const list = [cmd.name, ...cmd.args];
  const client = list.findIndex((w, k) => SQL.test(path.basename(w)) && (k === 0 || /^(?:docker|podman|kubectl)$/.test(cmd.name)));
  const text = list.join(' ');
  if (client >= 0) {
    // Who made a database, and on which server, can't be told from here, so every drop asks.
    // A client with no drop among its own words may read one from a pipe or a heredoc, somewhere in the call.
    const inline = /drop\s+database/i.test(text);
    const sql = inline ? text : `${text}\n${raw.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, a, b) => cmd.vars.get(a || b) || all)}`;
    for (const m of sql.matchAll(/(?:drop\s+database\s+(?:if\s+exists\s+)?|dropdb\s+(?:-\S+\s+)*)["']?(?!if\s)([\w$`({-]+)/gi)) {
      if (unread(m[1]) && !SCRATCH_DB.test(m[1])) return 'This drops a database whose name can\'t be read from the command.';
      if (!SCRATCH_DB.test(m[1])) return `This drops the database "${m[1]}".`;
    }
  }
  // SQL can also come through a pipe or a heredoc, so a client is judged by the whole call.
  const migrates = MIGRATES.test(text);
  if (!migrates && !(client >= 0 && SQL_WRITES.test(raw))) return '';
  // A migration reads DATABASE_URL by itself, from the call or from what the shell inherited.
  const inherited = cmd.vars.has('DATABASE_URL') ? cmd.vars.get('DATABASE_URL') : (!cmd.remote && process.env.DATABASE_URL) || '';
  const url = [cmd.env, migrates ? inherited : '', client >= 0 ? text.replace(/(["']?)\b(?:drop|truncate|delete|alter|update|insert)\b[\s\S]*$/i, '') : ''].find((s) => LIVE.test(s));
  const from = seen.liveEnv || (url ? 'a live or production database address' : '');
  return from ? `This writes to a live database: the command changes data with ${from} loaded.` : '';
}

// ---- Would work be lost?

const rebuilt = (file) => file.split('/').some((part) => REBUILT.test(part));
// Build output is left out only while git doesn't track it: a tracked build/ is source.
function changes(dir, untracked) {
  // -z gives names as they are, where the plain output quotes é.txt; a rename adds its old name.
  const entries = (sh('git', ['-C', dir, 'status', '--porcelain', '-z', `--untracked-files=${untracked ? 'normal' : 'no'}`]) || '').split('\0');
  const files = [];
  for (let k = 0; k < entries.length; k += 1) {
    const file = entries[k].slice(3);
    if (file && !(entries[k].startsWith('??') && rebuilt(file))) files.push(file);
    if (/^(?:[RC]|.[RC])/.test(entries[k])) k += 1;
  }
  return files;
}
const unpushed = (dir, ...refs) => Number((sh('git', ['-C', dir, 'rev-list', '--count', ...refs]) || '0').trim());

// Why deleting this checkout loses work, or ''.
function unsaved(dir) {
  const dirty = changes(dir, true);
  if (dirty.length) return `has uncommitted work (${some(dirty)})`;
  let linked = false;
  try { linked = fs.statSync(path.join(dir, '.git')).isFile(); } catch { return ''; }
  // A linked worktree's branches stay in the main repository; only a detached HEAD can be lost.
  const count = linked ? unpushed(dir, 'HEAD', '--not', '--branches', '--remotes', '--tags') : unpushed(dir, '--branches', 'HEAD', '--not', '--remotes');
  return count ? `has ${count === 1 ? '1 commit that is' : `${count} commits that are`} on ${linked ? 'no branch' : 'no remote'}` : '';
}

const branchOf = (dir) => (dir && sh('git', ['-C', dir, 'branch', '--show-current']) || '').trim();
const treeOf = (p) => (AGENT_TREE.exec(`${p || ''}/`) || [''])[0];

// Commands that leave no new work behind in a checkout.
const KEEPS = /^(?:cd|echo|printf|true|:|pwd|test|\[|\[\[|export|set|unset|ls|cat|head|tail|grep|rg|wc|sleep|date|sort|uniq|cut|gh)$/;
const GIT_KEEPS = /^(?:add|commit|stash|status|log|diff|show|fetch|push|pull|rebase|reset|clean|checkout|switch|branch|worktree|rev-parse|rev-list|merge-base|ls-files|describe|config|tag|remote)$/;
const subcommand = (args) => args.find((a, k) => !a.startsWith('-') && !/^(?:-[Cc]|--git-dir|--work-tree)$/.test(args[k - 1] || '')) || '';

// The options that leave a save whole. Any other, alone or in a cluster like -qo, may leave some out.
const WHOLE = {
  add: /^(?:-[Avf]+|--all|--verbose|--force)$/,
  commit: /^(?:-[aqsnve]*(?:[mFC].*)?|--(?:all|quiet|signoff|no-verify|verbose|amend|edit|no-edit|allow-empty|allow-empty-message|reset-author|no-gpg-sign|(?:message|file|author|date)(?:=[\s\S]*)?))$/s,
  stash: /^(?:-[qua]*(?:m.*)?|--(?:quiet|include-untracked|all|message(?:=[\s\S]*)?))$/s,
};

// What a command of this chain has put away for dir: 'tracked' files, or 'all' with new ones.
// Only what surely holds everything counts, and only while && carries it: a commit can fail.
function saves(verb, rest, here, seen) {
  const given = rest.filter((a, k) => !/^(?:-[a-zA-Z]*[mFC]|--message|--file|--author|--date)$/.test(rest[k - 1] || ''));
  const names = operands(given);
  const has = (short, long) => given.some((a) => a === long || new RegExp(`^-[a-ln-zA-BD-EG-Z]*${short}`).test(a));
  if (verb === 'stash' && /^(?:pop|apply|branch)$/.test(names[0])) seen.saved.delete(here);
  if (!given.every((a) => !a.startsWith('-') || WHOLE[verb].test(a))) return;
  if (verb === 'add') {
    if (has('A', '--all') && !names.length) seen.staged.add(here);
  } else if (verb === 'commit') {
    if (names.length) return;
    if (seen.staged.has(here)) seen.saved.set(here, 'all');
    else if (has('a', '--all')) seen.saved.set(here, 'tracked');
  } else if (/^(?:push|save|)$/.test(names[0] || '') && (names[0] === 'save' || names.length < 2)) {
    seen.saved.set(here, has('[ua]', '--include-untracked') || given.includes('--all') ? 'all' : 'tracked');
  }
}

function git({ args, cwd, chain, fresh }, ctx) {
  const { seen } = ctx;
  let dir = cwd;
  let k = 0;
  for (; k < args.length && args[k].startsWith('-'); k += 1) {
    if (args[k] === '-C') { k += 1; dir = unread(args[k] || '$') || (!dir && !path.isAbsolute(args[k])) ? '' : path.resolve(dir || '/', args[k]); } else if (/^(?:-c|--git-dir|--work-tree)$/.test(args[k])) k += 1;
  }
  const verb = args[k] || '';
  const rest = args.slice(k + 1);
  const names = operands(rest);
  const here = `${chain} ${dir}`;
  if (/^(?:add|commit|stash)$/.test(verb)) saves(verb, rest, here, seen);
  if (/^(?:add|commit)$/.test(verb)) return '';
  if (verb === 'push') return push(rest, dir, chain, seen, fresh);
  if (!dir) return '';
  if (/^(?:checkout|switch)$/.test(verb)) switches(rest, dir, chain, seen);
  if (verb === 'stash' && names[0] === 'clear') {
    const stashes = lines(sh('git', ['-C', dir, 'stash', 'list']));
    return stashes.length ? `This deletes ${stashes.length === 1 ? 'the only git stash' : `all ${stashes.length} git stashes`} in ${dir}, shared by every worktree.` : '';
  }
  if (verb === 'worktree' && names[0] === 'remove' && rest.some((a) => /^(?:-f+|--force)$/.test(a)) && names[1] && !unread(names[1])) {
    const tree = path.resolve(dir, names[1]);
    const why = isTemp(tree) || (seen.saved.get(`${chain} ${tree}`) === 'all' && branchOf(tree)) ? '' : unsaved(tree);
    return why ? `This deletes the worktree ${tree}, which ${why}.` : '';
  }
  // A worker starting over in the tree that was made for it. Another worker's tree is not its own.
  const own = treeOf(dir);
  if (isTemp(dir) || (own && (own === treeOf(process.env.CLAUDE_PROJECT_DIR) || (ctx.agent && own === treeOf(ctx.cwd))))) return '';
  const saved = seen.saved.get(here);
  const whole = names.some((a) => a === '.' || a === ':/' || a === '*');
  const wipes = (verb === 'reset' && rest.includes('--hard'))
    || (verb === 'checkout' && (whole || rest.some((a) => /^(?:-f|--force)$/.test(a))))
    || (verb === 'switch' && rest.some((a) => /^(?:-f|--force|--discard-changes)$/.test(a)))
    || (verb === 'restore' && whole && (!rest.some((a) => /^(?:-S|--staged)$/.test(a)) || rest.some((a) => /^(?:-W|--worktree)$/.test(a))));
  if (wipes) {
    if (saved) return '';
    const dirty = changes(dir, false);
    return dirty.length ? `This throws away uncommitted changes in ${dir}: ${some(dirty)}.` : '';
  }
  if (verb === 'clean' && saved !== 'all' && rest.some((a) => /^-\w*f|^--force$/.test(a)) && !rest.some((a) => /^-\w*n|^--dry-run$/.test(a))) {
    const gone = lines(sh('git', ['-C', dir, 'clean', '-n', ...rest.filter((a) => !/^(?:-f+|--force|-q|--quiet)$/.test(a)).map((a) => (/^-[a-zA-Z]+$/.test(a) ? a.replace(/[fq]/g, '') : a)).filter((a) => a !== '-')]))
      .map((l) => l.replace(/^Would remove /, '')).filter((f) => !rebuilt(f));
    return gone.length ? `This deletes files git has never saved in ${dir}: ${some(gone)}.` : '';
  }
  return '';
}

// The branches dir may be on at this point of the call. A switch earlier in it surely worked only
// for what && ties to it; otherwise the branch before it is possible too.
function branches(dir, chain, seen) {
  const last = seen.branch.get(dir);
  if (!last) return [branchOf(dir)];
  return last.chain === chain ? [last.to] : [...new Set([last.to, ...last.before])];
}

function switches(rest, dir, chain, seen) {
  if (rest.includes('--')) return;
  const makes = rest.findIndex((a) => /^-[bBcC]$/.test(a));
  const named = makes >= 0 ? rest[makes + 1] : rest.find((a) => a === '-' || !a.startsWith('-'));
  if (!named || unread(named)) return;
  const now = branches(dir, chain, seen);
  // `-` is the branch before the last switch: one from this call, or the one git remembers.
  const last = seen.branch.get(dir);
  if (named === '-') {
    const back = last ? last.before : [];
    const known = last && last.chain === chain && back.length === 1;
    const to = known ? [] : [(sh('git', ['-C', dir, 'rev-parse', '--abbrev-ref', '@{-1}']) || '').trim()];
    const all = [...back, ...to];
    seen.branch.set(dir, { to: all[0], chain: all.length === 1 ? chain : 0, before: [...new Set([...all.slice(1), ...now])] });
    return;
  }
  // git checkout x may also mean a file or a commit, so only a branch that is there is certain.
  const sure = makes >= 0 || sh('git', ['-C', dir, 'rev-parse', '-q', '--verify', `refs/heads/${named}`]) !== null;
  seen.branch.set(dir, { to: named, chain: sure ? chain : 0, before: now });
}

// The remote's default branch, or '' when it gives no answer. What the last clone or fetch noted
// down may be out of date, so the remote itself is asked.
function defaultBranch(dir, remote) {
  if (!dir) return '';
  const said = sh('git', ['-C', dir, '-c', 'credential.interactive=false', 'ls-remote', '--symref', '--', remote, 'HEAD'], undefined, 6000);
  return (/^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(said || '') || [])[1] || '';
}

function push(given, dir, chain, seen, fresh) {
  const rest = given.filter((a, k) => !/^(?:-o|--push-option|--receive-pack|--exec|--repo)$/.test(given[k - 1] || ''));
  if (rest.includes('--mirror')) return 'This overwrites every branch on the remote.';
  const force = rest.some((a) => /^--force(?:$|-with-lease|-if-includes)|^-\w*f\w*$/.test(a));
  const drop = rest.some((a) => a === '--delete' || a === '-d');
  const [remote = 'origin', ...named] = operands(rest);
  if (!force && !drop && !named.some((r) => /^[+:]/.test(r))) return '';
  if (force && rest.some((a) => a === '--all' || a === '--branches')) return 'This rewrites the history of every branch on the remote.';
  const now = branches(dir, chain, seen);
  const refs = named.length ? named : ['HEAD'];
  // A bare push goes where the branch is set up to push, which can have another name.
  const sent = (branch) => {
    if (named.length || !dir || !branch) return branch;
    const to = (sh('git', ['-C', dir, 'rev-parse', '--abbrev-ref', `${branch}@{push}`]) || '').trim();
    return to.startsWith(`${remote}/`) ? to.slice(remote.length + 1) : branch;
  };
  let head_;
  for (const ref of refs) {
    const gone = drop || ref.startsWith(':');
    if (!force && !gone && !ref.startsWith('+')) continue;
    // The colon in ${x#*:} is not the one between source and destination.
    const to = (unread(ref) ? (/:([\w./-]+)$/.exec(ref) || ['', ref])[1] : ref.replace(/^\+/, '').split(':').pop()).replace(/^refs\/heads\//, '');
    for (const branch of /^(?:HEAD|@)$/.test(to) ? now.map(sent) : [to]) {
      const does = gone ? 'deletes the branch' : 'rewrites the history of';
      // A known folder with no branch checked out has nothing a bare push or HEAD could send.
      if (!branch && dir && !fresh) continue;
      if (!branch || unread(branch)) return `This ${does} ${gone ? '' : 'a branch '}on the remote whose name can't be read from the command.`.replace('  ', ' ');
      if (head_ === undefined) head_ = defaultBranch(dir, remote);
      if (branch === head_ || /^(?:main|master)$/.test(branch)) return `This ${does} ${branch} on the remote.`;
      if (!head_) return `This ${does} ${branch} on the remote, which may be its default branch.`;
    }
  }
  return '';
}

// Why deleting p, or with a glob part of what is in p, loses something; or ''. whole means all
// that is in p goes, not only what a name or a test picks.
function gone(p, whole, picked = p) {
  if (isTemp(p) || !fs.existsSync(p)) return '';
  const parts = p.split(path.sep);
  if (parts.some((part) => /^(?:live|prod|production)$/i.test(part))) return `This deletes ${picked}, which looks like part of a live site's folder.`;
  if (REBUILT.test(parts[parts.length - 1])) return '';
  const inHome = (q) => { const rel = path.relative(home(), q); return rel && !rel.startsWith('..') ? rel.split(path.sep) : []; };
  const at = inHome(picked);
  const state = /^\.(?:ssh|gnupg)$/.test(at[0] || '') || (/^\.(?:claude|codex|dami|t3|config|vibe)$/.test(at[0] || '') && at.length < 4 && (at.length === 1 || /^(?:projects|sessions|skills|agents|hooks|plugins|userdata|[.*?]+)$/.test(at[1])));
  if (state) return `This deletes ${picked}: settings, keys or transcripts that exist nowhere else.`;
  if (!whole) return '';
  const top = inHome(p);
  const repos = [p, ...(top.length < 3 ? children(p) : [])].filter((d) => fs.existsSync(path.join(d, '.git')));
  for (const d of repos) { const why = unsaved(d); if (why) return `This deletes ${d}, which ${why}.`; }
  return top.length === 1 && !top[0].startsWith('.') && !repos.length ? `This deletes ${p}, a top-level folder in your home.` : '';
}

function remove({ args, cwd }) {
  if (!args.some((a) => /^-\w*[rR]/.test(a) || a === '--recursive')) return '';
  for (const a of operands(args)) {
    if (unread(a) || (!cwd && !path.isAbsolute(a))) continue;
    // A glob is judged by the folder it empties; x/* and x/.* empty all of it.
    const glob = /(?:^|\/)[^/]*[*?[{].*$/.exec(a);
    const p = path.resolve(cwd || '/', (glob ? a.slice(0, glob.index) : a) || (a.startsWith('/') ? '/' : '.'));
    const why = gone(p, !glob || /^\/?[.*?[\]!{},]+\/?$/.test(glob[0]), path.resolve(cwd || '/', a));
    if (why) return why;
  }
  return '';
}

// A find that deletes is judged by what it would delete, which the same find can list.
function find({ args, cwd }) {
  if (!args.includes('-delete')) return '';
  const at = args.findIndex((a) => /^[-(!]/.test(a));
  const roots = (at > 0 ? args.slice(0, at) : ['.']).filter((a) => !unread(a) && (cwd || path.isAbsolute(a))).map((a) => path.resolve(cwd || '/', a));
  const runs = args.some((a) => /^-(?:exec|ok|fprint|fls)/.test(a));
  const listed = runs || !roots.length ? null : sh('find', [...roots, ...args.slice(Math.max(at, 0)).map((a) => (a === '-delete' || a === '-print' ? '-print0' : a))], cwd || '/');
  const files = listed === null ? null : listed.split('\0').filter(Boolean);
  for (const root of roots) {
    const whole = !files || files.some((f) => f === root || /\/\.git(?:\/|$)/.test(f));
    const why = files && !files.length ? '' : gone(root, whole);
    if (why) return why;
    const top = !(files && !files.length) && !isTemp(root) && isDir(root) ? (sh('git', ['-C', root, 'rev-parse', '--show-toplevel']) || '').trim() : '';
    const lost = top ? changes(top, true).filter((c) => { const q = path.join(top, c); return files ? files.some((f) => f === q || (c.endsWith('/') && f.startsWith(q))) : within(path.resolve(q), root) || within(root, path.resolve(q)); }) : [];
    if (lost.length) return `This deletes uncommitted work in ${top}: ${some(lost)}.`;
  }
  return '';
}

const children = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).slice(0, 30).map((e) => path.join(p, e.name)); } catch { return []; } };

// ---- Would the machine or a service go down?

const HOST = [
  [/^(?:reboot|shutdown|poweroff|halt)$/, () => true, 'This takes the whole machine down.'],
  [/^ufw$/, (a) => !/^(?:status|show|version)?$/.test(operands(a)[0] || ''), 'This changes the firewall and can lock you out.'],
  [/^ip6?tables$/, (a) => a.some((x) => /^-(?:[ADIFXPRNZ]|-(?:append|delete|insert|flush|policy|replace))/.test(x) && !/^-[ADI]?\d/.test(x)), 'This changes the firewall and can lock you out.'],
  [/^nft$/, (a) => /^(?:add|delete|flush|insert|replace|destroy)$/.test(operands(a)[0] || '') || a.includes('-f'), 'This changes the firewall and can lock you out.'],
  [/^tailscale$/, (a) => /^(?:down|logout)$/.test(operands(a)[0] || ''), 'This cuts the network link you may be connected through.'],
  [/^wg-quick$/, (a) => a[0] === 'down', 'This cuts the network link you may be connected through.'],
  [/^ip$/, (a) => /\b(?:link\s+set\s.*\bdown|route\s+(?:del|flush|replace)|addr(?:ess)?\s+(?:del|flush))\b/.test(a.join(' ')), 'This cuts the network link you may be connected through.'],
  [/^apt(?:-get)?$/, (a) => /^(?:remove|purge|autoremove)$/.test(operands(a)[0] || ''), 'This removes system packages.'],
  [/^crontab$/, (a) => a.includes('-r'), 'This deletes every cron job of this user.'],
  [/^(?:docker|podman)$/, (a) => /^volume (?:rm|remove|prune)/.test(operands(a).join(' ')) || (/\bprune\b/.test(a.join(' ')) && a.includes('--volumes')), 'This deletes container volumes, and the data in them.'],
  [/^(?:docker|podman)(?:-compose)?$/, (a) => a.includes('down') && a.some((x) => x === '-v' || x === '--volumes'), 'This deletes container volumes, and the data in them.'],
  [/^gh$/, (a) => /^(?:repo (?:delete|archive)|release delete)/.test(operands(a).join(' ')), 'This deletes or archives something on GitHub.'],
];

// A restart comes back by itself, so it asks only for what you may be connected through.
const LINKS = /ssh|network|tailscale|wireguard|wg-quick|ufw|firewall|nftables/i;

function service({ name, args }) {
  const list = operands(args);
  const [verb = '', ...units] = name === 'service' ? [list[1], list[0]] : list;
  const plain = units.filter(Boolean).map((u) => u.replace(/\.service$/, ''));
  if (/^(?:reboot|poweroff|halt|isolate|rescue|emergency)$/.test(verb)) return 'This takes the whole machine down.';
  const stops = /^(?:stop|disable|mask|kill)$/.test(verb);
  const other = plain.find((u) => stops || (/restart$/.test(verb) && LINKS.test(u)));
  return other ? `This ${stops ? 'stops or disables' : 'restarts'} the service "${other}"${stops ? '' : ', which you may be connected through'}.` : '';
}

function host({ name, args, cwd }) {
  const rule = HOST.find(([re, test]) => re.test(name) && test(args));
  if (rule) return rule[2];
  const edits = name === 'install' || name === 'ln' || name === 'rsync' ? operands(args).slice(-1)
    : name === 'sed' && args.some((a) => /^(?:-\w*i|--in-place)/.test(a)) ? operands(args.filter((a, k) => !/^-[ef]$/.test(args[k - 1] || ''))).slice(args.some((a) => /^-[ef]/.test(a)) ? 0 : 1)
      : /^(?:chmod|chown)$/.test(name) ? operands(args).slice(1) : [];
  const bad = edits.find((p) => !unread(p) && path.isAbsolute(p) && !within(p, '/home') && p !== home() && hostGlobal(p, cwd || '/'));
  return bad ? `This changes ${bad}, a system file outside your projects.` : '';
}

// ---- Tools other than Bash

function mcp(name) {
  const t = /^mcp__.*?vercel.*?__(\w+)$/i.exec(name);
  if (t && /^(?:delete|remove|buy|pause|clear|revoke|replace|kill)_|rollback|promote|assign_alias|rolling_release_stage|(?:start|complete)_rolling/.test(t[1])) return `This changes or deletes something live on Vercel: ${t[1]}.`;
  return /__t3_(?:project_delete|thread_interrupt)$/.test(name) ? `This acts on one of your other T3 Code threads or projects: ${name.split('__').pop()}.` : '';
}

const RULES = { tmux, kill, fuser: kill, xargs: kill, rm: remove, find, git, systemctl: service, service };

// Every reason to ask, as { why }, or null. What the prompt names is noted for --ran.
function verdict(input) {
  if (process.env.DAMI_ASK === '0' || !input) return null;
  if (input.tool_name !== 'Bash') { const why = mcp(String(input.tool_name || '')); return why ? { why } : null; }
  const raw = String((input.tool_input || {}).command || '');
  const cwd = input.cwd || process.cwd();
  const id = String(input.tool_use_id || '').replace(/[^\w-]/g, '');
  const ctx = { raw, id, cwd, session: input.session_id, agent: input.agent_id, book: ledger(input.session_id), seen: { liveEnv: '', staged: new Set(), saved: new Map(), branch: new Map() } };
  const found = new Map();
  const began = Date.now();
  for (const cmd of commands(raw, cwd)) {
    // The hook has 10 s: with a reason in hand, don't risk them looking for more.
    if (found.size >= MAX_REASONS || (found.size && Date.now() - began > 4000)) break;
    const file = /^(?:\.|source)$/.test(cmd.name) ? cmd.args[0] : (/(?:--env-file[= ]|\b(?:dotenvx?|env-cmd)\s(?:.*?\s)?-[ef]\s*)(\S+)/.exec(cmd.text) || [])[1];
    if (file && LIVE.test(path.basename(file))) ctx.seen.liveEnv = path.basename(file);
    const rule = Object.hasOwn(RULES, cmd.name) && (!cmd.remote || RULES[cmd.name] === service) ? RULES[cmd.name] : null;
    const reason = (rule && rule(cmd, ctx)) || deploy(cmd) || database(cmd, ctx) || host(cmd);
    if (reason) found.set(reason.why || reason, reason.key);
    // A save covers what was there, not what a later command writes.
    if (cmd.writes || !(cmd.name === 'git' ? GIT_KEEPS.test(subcommand(cmd.args)) : KEEPS.test(cmd.name))) { ctx.seen.saved.clear(); ctx.seen.staged.clear(); }
  }
  for (const key of found.values()) if (key) ctx.book.note(id, key);
  return found.size ? { why: [...found.keys()].join(' ') } : null;
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(raw);
      if (process.argv.includes('--ran')) { ledger(input.session_id).settle(String(input.tool_use_id || '').replace(/[^\w-]/g, '')); return; }
      const found = verdict(input);
      if (!found) return;
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `dami: ${found.why}${TAIL}` } }));
    } catch { /* a hook must never break a session */ }
  });
}

module.exports = { verdict, commands };
