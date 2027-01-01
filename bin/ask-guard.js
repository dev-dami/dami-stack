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
// As a PostToolUse hook (--ran) it remembers the tmux sessions the user approved.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { blankData, dropHeredocs, pieces, substitutions } = require('./wait-guard');
const { words, head, cmdWord, hostGlobal } = require('./safe-ops-guard');
const { withoutRepoEnv } = require('../mcp/repo-env');

const TAIL = ' Approve only if you asked for it. (Agent: if nobody can answer, don\'t retry or route around this; carry on and report it under Needs OK.)';
const LIVE = /(?:^|[^a-z])(?:live|prod|production)(?![a-z])/i;
const SCRATCH_DB = /test|tmp|temp|scratch|bench|(?:^|_)ci(?:_|$)/i;
// Output any build can make again, so losing it is never a loss of work.
const REBUILT = /^(?:node_modules|dist|build|out|target|coverage|\.next|\.turbo|\.vite|\.cache|\.?zig-cache|zig-out|__pycache__|\.venv|venv|test-results|playwright-report)$/;
// Worktrees agents make for themselves: resetting one from inside is how a worker starts.
const AGENT_TREE = /\/\.claude\/worktrees\/|\/\.dami\/hub\/[^/]+\/worktrees\//;
const STATE_MAX_AGE = 14 * 86400000;

const sh = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 2500, windowsHide: true, env: withoutRepoEnv() });
  return r.status === 0 ? r.stdout : null;
};
const lines = (text) => (text || '').split('\n').filter(Boolean);
const some = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
const home = () => process.env.HOME || os.homedir();
const within = (p, dir) => p === dir || p.startsWith(`${dir}${path.sep}`);
const isTemp = (p) => ['/tmp', '/var/tmp', os.tmpdir(), process.env.TMPDIR].some((d) => d && within(p, path.resolve(d)));

// What this session made or the user approved, one small file per session.
function ledger(session) {
  const dir = path.join(home(), '.dami', 'ask');
  const file = path.join(dir, String(session || 'none').replace(/[^\w-]/g, ''));
  let known = new Set();
  try { known = new Set(lines(fs.readFileSync(file, 'utf8'))); } catch { /* first use */ }
  return {
    has: (key) => known.has(key),
    add(key) {
      if (known.has(key)) return;
      known.add(key);
      try {
        fs.mkdirSync(dir, { recursive: true });
        for (const name of fs.readdirSync(dir)) {
          const old = path.join(dir, name);
          if (old !== file && Date.now() - fs.statSync(old).mtimeMs > STATE_MAX_AGE) fs.rmSync(old, { force: true });
        }
        fs.appendFileSync(file, `${key}\n`);
      } catch { /* without the file the guard only asks more often */ }
    },
  };
}

// The simple commands of a call in order, each as { name, args, text, cwd, sub }. Literal
// assignments, cd and a for over plain words are followed, so `O=/x; cd $O && rm -rf y` names
// /x/y. A word that still holds a $ or ` could not be read. cwd is '' once it is unknown.
function commands(raw, cwd, vars = new Map(), depth = 0) {
  if (depth > 4) return [];
  const command = dropHeredocs(raw);
  const out = [];
  const stack = [];
  let dir = cwd;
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
  for (const each of pieces(command)) {
    const loop = /^\s*(?:do\s+)?for\s+(\w+)\s+in\s+([^$`*?[]+)$/.exec(each);
    if (loop) { loops.set(loop[1], words(loop[2]).map((w) => w.text).slice(0, 20)); vars.delete(loop[1]); continue; }
    if (/^\s*for\s+(\w+)/.test(each)) { vars.delete(/for\s+(\w+)/.exec(each)[1]); loops.delete(/for\s+(\w+)/.exec(each)[1]); }
    const used = [...loops.keys()].find((k) => !/^\s*(?:do\s+)?cd\s/.test(each) && new RegExp(`\\$\\{?${k}\\b`).test(each));
    for (const item of used ? loops.get(used) : ['']) {
      if (used) vars.set(used, item);
      one(each);
    }
    if (used) vars.delete(used);
  }
  return out;

  function one(piece) {
    const bare = substitutions(blankData(piece)).reduce((text, sub) => text.replace(sub, ''), blankData(piece));
    const opens = (bare.match(/\(/g) || []).length;
    const closes = (bare.match(/\)/g) || []).length;
    for (let k = closes; k < opens; k += 1) stack.push(dir);
    const list = words(piece.replace(/^\s*(?:(?:if|then|elif|else|do|while|until)\s+|[!{(]\s*)+/, '')).filter((w) => !w.input);
    const at = head(list);
    for (const w of list.slice(0, at)) {
      const m = /^(\w+)=/.exec(w.text);
      if (!m) continue;
      const text = value(w).slice(m[0].length);
      if (/[$`]/.test(text)) vars.delete(m[1]); else vars.set(m[1], text);
    }
    const name = list[at] ? cmdWord(list[at]) : '';
    const words_ = list.slice(at + 1).filter((w) => !w.redirect);
    const args = words_.map(value);
    // An unquoted ) at the end closes a subshell; one that ends a $(...) is part of the word.
    if (closes && args.length && !words_[args.length - 1].quoted) args[args.length - 1] = args[args.length - 1].replace(new RegExp(`\\){1,${closes}}$`), '');
    if (name === 'export') for (const a of args) { const m = /^(\w+)=([^$`]*)$/.exec(a); if (m) vars.set(m[1], m[2]); }
    if (name) out.push({ name, args, cwd: dir, env: list.slice(0, at).map(value).join(' '), text: [name, ...args].join(' ') });
    if (name === 'cd') dir = args[0] && !/[$`]/.test(args[0]) && (dir || path.isAbsolute(args[0])) ? path.resolve(dir || '/', args[0]) : '';
    if (/^(?:ba|z|da|k)?sh$/.test(name)) {
      const c = args.findIndex((a) => /^-\w*c\w*$/.test(a));
      if (c >= 0 && args[c + 1]) out.push(...commands(args[c + 1], dir, new Map(vars), depth + 1));
    }
    if (name === 'ssh') {
      // The far side's disk can't be read from here, so only rules that go by the words apply.
      const at = args.findIndex((a, k) => !a.startsWith('-') && !/^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[k - 1] || ''));
      if (at >= 0 && args[at + 1]) out.push(...commands(args.slice(at + 1).join(' '), '', new Map(), depth + 1).map((c) => ({ ...c, remote: true })));
    }
    if (name === 'eval') out.push(...commands(args.join(' '), dir, vars, depth + 1));
    for (const s of substitutions(blankData(piece))) out.push(...commands(s.startsWith('`') ? s.slice(1, -1) : s.slice(2, -1), dir, new Map(vars), depth + 1));
    for (let k = opens; k < closes && stack.length; k += 1) dir = stack.pop();
  }
}

const operands = (args) => args.filter((a) => !a.startsWith('-'));
const unread = (text) => /[$`]/.test(text);

// ---- Whose session is it?

function tmux({ args }, { book }) {
  if (args.some((a) => /^-[LS]/.test(a))) return ''; // A private server.
  const at = args.findIndex((a) => !a.startsWith('-'));
  const verb = args[at] || '';
  const option = (flag) => { const k = args.findIndex((a, j) => j > at && new RegExp(`^-\\w*${flag}`).test(a)); return k < 0 ? '' : args[k].replace(new RegExp(`^-\\w*${flag}`), '') || args[k + 1] || ''; };
  if (/^new(?:-session)?$/.test(verb)) { if (option('s')) book.add(`tmux:${option('s')}`); return ''; }
  if (verb === 'kill-server') return 'This ends every tmux session on this machine.';
  if (!/^(?:send(?:-keys)?|kill-(?:session|window|pane)|killw|killp|respawn-\w+|respawn[pw]|paste-buffer|pasteb)$/.test(verb)) return '';
  const target = option('t');
  if (verb === 'kill-session' && args.some((a) => /^-\w*a/.test(a))) return 'This ends every tmux session but one.';
  const does = /^kill/.test(verb) ? 'ends' : /^respawn/.test(verb) ? 'restarts' : 'types into';
  if (!target || unread(target)) return `This ${does} a tmux session whose name can't be read from the command.`;
  const name = /^[%@$]/.test(target) ? (sh('tmux', ['display-message', '-p', '-t', target, '#{session_name}']) || target).trim() : target.replace(/^=/, '').replace(/[:.].*$/, '');
  if (book.has(`tmux:${name}`)) return '';
  const live = sh('tmux', ['list-sessions', '-F', '#{session_name}']);
  if (live !== null && !/^[%@$]/.test(name) && !lines(live).some((s) => s.startsWith(name))) return '';
  return { key: `tmux:${name}`, why: `This ${does} the tmux session "${name}", which this session did not start.` };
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

function database(cmd, { book, seen, raw }) {
  const list = [cmd.name, ...cmd.args];
  const client = list.findIndex((w, k) => SQL.test(path.basename(w)) && (k === 0 || /^(?:docker|podman|kubectl)$/.test(cmd.name)));
  const text = list.join(' ');
  if (client >= 0) {
    for (const m of text.matchAll(/(?:create\s+database|createdb)\s+(?:-\S+\s+)*"?([\w-]+)/gi)) book.add(`db:${m[1]}`);
    for (const m of text.matchAll(/(?:drop\s+database\s+(?:if\s+exists\s+)?|dropdb\s+(?:-\S+\s+)*)["']?(?!if\s)([\w$`({-]+)/gi)) {
      if (unread(m[1]) && !SCRATCH_DB.test(m[1])) return 'This drops a database whose name can\'t be read from the command.';
      if (!SCRATCH_DB.test(m[1]) && !book.has(`db:${m[1]}`)) return `This drops the database "${m[1]}", which this session did not create.`;
    }
  }
  // SQL can also come through a pipe or a heredoc, so a client is judged by the whole call.
  if (!MIGRATES.test(text) && !(client >= 0 && SQL_WRITES.test(raw))) return '';
  const url = [cmd.env, seen.vars.get('DATABASE_URL') || '', client >= 0 ? text.replace(/(["']?)\b(?:drop|truncate|delete|alter|update|insert)\b[\s\S]*$/i, '') : ''].find((s) => LIVE.test(s));
  const from = seen.liveEnv || (url ? 'a live or production database address' : '');
  return from ? `This writes to a live database: the command changes data with ${from} loaded.` : '';
}

// ---- Would work be lost?

const changes = (dir, untracked) => lines(sh('git', ['-C', dir, 'status', '--porcelain', `--untracked-files=${untracked ? 'normal' : 'no'}`])).map((l) => l.slice(3)).filter((f) => !f.split('/').some((part) => REBUILT.test(part)));
const unpushed = (dir, ...refs) => Number((sh('git', ['-C', dir, 'rev-list', '--count', ...refs]) || '0').trim());

// Why deleting this checkout loses work, or ''.
function unsaved(dir) {
  // New files in a worker's own tree are left out: checkpoint.js has saved them.
  const dirty = changes(dir, !AGENT_TREE.test(`${dir}/`));
  if (dirty.length) return `has uncommitted work (${some(dirty)})`;
  let linked = false;
  try { linked = fs.statSync(path.join(dir, '.git')).isFile(); } catch { return ''; }
  // A linked worktree's branches stay in the main repository; only a detached HEAD can be lost.
  const count = linked ? unpushed(dir, 'HEAD', '--not', '--branches', '--remotes', '--tags') : unpushed(dir, '--branches', 'HEAD', '--not', '--remotes');
  return count ? `has ${count === 1 ? '1 commit that is' : `${count} commits that are`} on ${linked ? 'no branch' : 'no remote'}` : '';
}

function git({ args, cwd }, { seen }) {
  let dir = cwd;
  let k = 0;
  for (; k < args.length && args[k].startsWith('-'); k += 1) {
    if (args[k] === '-C') { k += 1; dir = unread(args[k] || '$') || (!dir && !path.isAbsolute(args[k])) ? '' : path.resolve(dir || '/', args[k]); } else if (/^(?:-c|--git-dir|--work-tree)$/.test(args[k])) k += 1;
  }
  const verb = args[k] || '';
  const rest = args.slice(k + 1);
  const names = operands(rest);
  if (verb === 'commit' || (verb === 'stash' && !/^(?:drop|clear|list|show)$/.test(names[0] || ''))) { seen.saved.add(dir); return ''; }
  if (verb === 'push') return push(rest, dir);
  if (!dir || seen.saved.has(dir)) return '';
  if (verb === 'stash' && names[0] === 'clear') {
    const stashes = lines(sh('git', ['-C', dir, 'stash', 'list']));
    return stashes.length ? `This deletes all ${stashes.length} git stashes in ${dir}, shared by every worktree.` : '';
  }
  if (verb === 'worktree' && names[0] === 'remove' && rest.some((a) => /^(?:-f+|--force)$/.test(a)) && names[1] && !unread(names[1])) {
    const tree = path.resolve(dir, names[1]);
    const why = isTemp(tree) ? '' : unsaved(tree);
    return why ? `This deletes the worktree ${tree}, which ${why}.` : '';
  }
  if (isTemp(dir) || AGENT_TREE.test(`${dir}/`)) return '';
  const whole = names.some((a) => a === '.' || a === ':/' || a === '*');
  const wipes = (verb === 'reset' && rest.includes('--hard'))
    || (verb === 'checkout' && (whole || rest.some((a) => /^(?:-f|--force)$/.test(a))))
    || (verb === 'switch' && rest.some((a) => /^(?:-f|--force|--discard-changes)$/.test(a)))
    || (verb === 'restore' && whole && (!rest.some((a) => /^(?:-S|--staged)$/.test(a)) || rest.some((a) => /^(?:-W|--worktree)$/.test(a))));
  if (wipes) {
    const dirty = changes(dir, false);
    return dirty.length ? `This throws away uncommitted changes in ${dir}: ${some(dirty)}.` : '';
  }
  if (verb === 'clean' && rest.some((a) => /^-\w*f|^--force$/.test(a)) && !rest.some((a) => /^-\w*n|^--dry-run$/.test(a))) {
    const gone = lines(sh('git', ['-C', dir, 'clean', '-n', ...rest.filter((a) => !/^(?:-f+|--force|-q|--quiet)$/.test(a)).map((a) => (/^-[a-zA-Z]+$/.test(a) ? a.replace(/[fq]/g, '') : a)).filter((a) => a !== '-')]))
      .map((l) => l.replace(/^Would remove /, '')).filter((f) => !f.split('/').some((part) => REBUILT.test(part)));
    return gone.length ? `This deletes files git has never saved in ${dir}: ${some(gone)}.` : '';
  }
  return '';
}

function push(rest, dir) {
  const isMain = (ref) => /^(?:refs\/heads\/)?(?:main|master)$/.test(ref);
  if (rest.includes('--mirror')) return 'This overwrites every branch on the remote.';
  const force = rest.some((a) => /^--force(?:$|-with-lease|-if-includes)|^-\w*f\w*$/.test(a));
  const drop = rest.some((a) => a === '--delete' || a === '-d');
  const refs = operands(rest).slice(1);
  for (const ref of refs) {
    const to = ref.replace(/^\+/, '').split(':').pop();
    if (isMain(to) && (drop || ref.startsWith(':'))) return `This deletes the branch ${to} on the remote.`;
    if (isMain(to) && (force || ref.startsWith('+'))) return `This rewrites the history of ${to} on the remote.`;
  }
  if (force && !refs.length && dir && isMain((sh('git', ['-C', dir, 'branch', '--show-current']) || '').trim())) return 'This rewrites the history of the default branch on the remote.';
  return '';
}

function remove({ args, cwd }, { book }) {
  if (!args.some((a) => /^-\w*[rR]/.test(a) || a === '--recursive')) return '';
  for (const a of operands(args)) {
    if (unread(a) || (!cwd && !path.isAbsolute(a))) continue;
    // A glob is judged by the folder it empties.
    const p = path.resolve(cwd || '/', a.replace(/\/?[^/]*[*?[].*$/, '') || '.');
    if (isTemp(p) || !fs.existsSync(p)) continue;
    const parts = p.split(path.sep);
    if (parts.some((part) => /^(?:live|prod|production)$/i.test(part))) return `This deletes ${p}, which looks like a live site's folder.`;
    if (/[*?[]/.test(a) || REBUILT.test(parts[parts.length - 1]) || book.has(`dir:${p}`)) continue;
    const rel = path.relative(home(), p);
    const top = rel && !rel.startsWith('..') ? rel.split(path.sep) : [];
    if (/^\.(?:claude|codex|dami|t3|ssh|gnupg|config|vibe)$/.test(top[0] || '') && (top.length === 1 || /^(?:projects|sessions|skills|agents|hooks|plugins|userdata)$/.test(top[1])) && top.length < 4) return `This deletes ${p}: settings, keys or transcripts that exist nowhere else.`;
    const repos = [p, ...(top.length < 3 ? children(p) : [])].filter((d) => fs.existsSync(path.join(d, '.git')));
    for (const d of repos) { const why = unsaved(d); if (why) return `This deletes ${d}, which ${why}.`; }
    if (top.length === 1 && !top[0].startsWith('.') && !repos.length) return `This deletes ${p}, a top-level folder in your home that this session did not make.`;
  }
  return '';
}

// A find that deletes with no test to narrow it is an rm -r of where it starts.
function find({ args, cwd }, ctx) {
  const at = args.findIndex((a) => a.startsWith('-'));
  if (!args.includes('-delete') || args.some((a) => /^-(?:i?name|i?path|i?regex|[acm](?:min|time)|newer\w*|size|empty|user)$/.test(a))) return '';
  return remove({ args: ['-r', ...(at > 0 ? args.slice(0, at) : ['.'])], cwd }, ctx);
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

function service({ name, args }, { book }) {
  const list = operands(args);
  const [verb = '', ...units] = name === 'service' ? [list[1], list[0]] : list;
  const plain = units.filter(Boolean).map((u) => u.replace(/\.service$/, ''));
  if (/^(?:start|enable|reenable)$/.test(verb)) { for (const u of plain) book.add(`unit:${u}`); return ''; }
  if (/^(?:reboot|poweroff|halt|isolate|rescue|emergency)$/.test(verb)) return 'This takes the whole machine down.';
  const stops = /^(?:stop|disable|mask|kill)$/.test(verb);
  const other = plain.find((u) => (stops && !book.has(`unit:${u}`)) || (/restart$/.test(verb) && LINKS.test(u)));
  return other ? `This ${stops ? 'stops or disables' : 'restarts'} the service "${other}"${stops ? ', which this session did not start' : ', which you may be connected through'}.` : '';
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

// The first reason to ask, as { why, key }, or null.
function verdict(input) {
  if (process.env.DAMI_ASK === '0' || !input) return null;
  const wrap = (r) => (r ? { key: '', ...(typeof r === 'string' ? { why: r } : r) } : null);
  if (input.tool_name !== 'Bash') return wrap(mcp(String(input.tool_name || '')));
  const raw = String((input.tool_input || {}).command || '');
  const cwd = input.cwd || process.cwd();
  const vars = new Map();
  const ctx = { raw, session: input.session_id, book: ledger(input.session_id), seen: { vars, liveEnv: '', saved: new Set() } };
  for (const cmd of commands(raw, cwd, vars)) {
    const file = /^(?:\.|source)$/.test(cmd.name) ? cmd.args[0] : (/(?:--env-file[= ]|\b(?:dotenvx?|env-cmd)\s(?:.*?\s)?-[ef]\s*)(\S+)/.exec(cmd.text) || [])[1];
    if (file && LIVE.test(path.basename(file))) ctx.seen.liveEnv = path.basename(file);
    if (cmd.cwd && /^(?:mkdir|git)$/.test(cmd.name)) for (const a of operands(cmd.args)) if (!unread(a) && (cmd.name === 'mkdir' || /\b(?:clone|worktree add)\b/.test(cmd.text)) && !fs.existsSync(path.resolve(cmd.cwd, a))) ctx.book.add(`dir:${path.resolve(cmd.cwd, a)}`);
    const rule = Object.hasOwn(RULES, cmd.name) && (!cmd.remote || RULES[cmd.name] === service) ? RULES[cmd.name] : null;
    const found = wrap((rule && rule(cmd, ctx)) || deploy(cmd) || database(cmd, ctx) || host(cmd));
    if (found) return found;
  }
  return null;
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(raw);
      const found = verdict(input);
      if (!found) return;
      // The call ran, so the user said yes: don't ask about that session again.
      if (process.argv.includes('--ran')) { if (found.key) ledger(input.session_id).add(found.key); return; }
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `dami: ${found.why}${TAIL}` } }));
    } catch { /* a hook must never break a session */ }
  });
}

module.exports = { verdict, commands };
