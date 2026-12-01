#!/usr/bin/env node
// Plugin PreToolUse hook on Bash: refuse a call that would block for more than 4 minutes.
// A long blocking wait lets the prompt cache expire, so the next call rewrites the whole
// context; a chunked wait that re-checks keeps it warm. Exit 2 refuses the call and shows
// stderr to the agent. A hook must never break a session, so anything unexpected exits 0.
// Plugin PreToolUse hooks also fire inside Claude Code subagents [observed]: a subagent's
// unbounded poll loop was refused with this message when the plugin loaded via --plugin-dir.
const CHUNK_S = 240;
const MESSAGE = 'Split the wait: no call may block over 4 minutes. On Claude Code use the Monitor tool with an until-loop (load it first: ToolSearch select:Monitor; if absent, use run_in_background); elsewhere timeout 240 sh -c "until ...; do sleep 15; done", then re-check.';
// A quoted string right after `sh -c` (bash, zsh, -lc...) is shell that runs; any other
// quoted string is data, such as a commit message or a `node -e` script.
const SHELL_C = /\b(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c\w*\s+$/;
// A heredoc fed to a shell runs; any other heredoc body is data written somewhere.
const HEREDOC = /<<[-~]?\s*(['"]?)(\w+)\1/;
const SHELL_IN = /(?:^|[;&|(]\s*)(?:ba|z|da|k)?sh(?:\s+-\w+)*\s*$/;

const UNIT_S = { '': 1, s: 1, m: 60, h: 3600, d: 86400 };

// Seconds in one duration operand such as 240, 4m or 1.5h; NaN when it isn't one.
function seconds(word) {
  if (word === 'infinity') return Infinity;
  const m = /^(\d+(?:\.\d+)?|\.\d+)([smhd]?)$/.exec(word || '');
  return m ? Number(m[1]) * UNIT_S[m[2]] : NaN;
}

// Drops heredoc bodies that are data, keeping the line that starts each heredoc.
function dropHeredocs(command) {
  const out = [];
  const lines = command.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    out.push(lines[i]);
    const m = HEREDOC.exec(lines[i]);
    if (!m || SHELL_IN.test(lines[i].slice(0, m.index).trimEnd())) continue;
    while (i + 1 < lines.length && lines[i + 1].replace(/^\t+/, '') !== m[2]) i += 1;
    i += 1; // The terminator line.
  }
  return out.join('\n');
}

// Empties every quoted string that is data, so its words are never judged as commands.
function blankData(command) {
  let out = '';
  let quote = '';
  let keep = false;
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote) {
      if (c === '\\' && quote === '"') { if (keep) out += c + (command[i + 1] || ''); i += 1; continue; }
      if (c === quote) { quote = ''; out += c; continue; }
      if (keep) out += c;
      continue;
    }
    if (c === '\\') { out += c + (command[i + 1] || ''); i += 1; continue; }
    if (c === '"' || c === "'") { quote = c; keep = SHELL_C.test(out); out += c; continue; }
    out += c;
  }
  return out;
}

// Splits at ; && || | and newlines outside quotes, so each piece is one command.
function pieces(command) {
  const out = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (c === '\\' && quote !== "'") { cur += c + (command[i + 1] || ''); i += 1; continue; }
    if (quote) { cur += c; if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && command[i + 1] === '&')) {
      out.push(cur);
      cur = '';
      if (c !== ';' && c !== '\n' && command[i + 1] === c) i += 1;
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}

// True when the piece runs under `timeout <240s or less>`, which bounds that piece only.
function capped(rest) {
  const words = rest.trim().split(/\s+/);
  if (words[0] !== 'timeout') return false;
  for (let i = 1; i < words.length; i += 1) {
    if (['-k', '-s', '--kill-after', '--signal'].includes(words[i])) { i += 1; continue; }
    if (words[i].startsWith('-')) continue;
    if (words[i].startsWith('$')) return true; // Not a literal: ambiguous, so allow.
    return seconds(words[i]) <= CHUNK_S;
  }
  return false;
}

// A loop polls when its condition re-checks the outside world: a command, true, or a file
// test. Reading input, getopts, and counter or string tests end on their own, so they pass.
function polls(condition) {
  const cond = condition.replace(/^[\s!]+/, '').replace(/[\s;]+$/, '');
  if (/^(\[|test\b)/.test(cond)) return /\s-[edfsrwxL]\s/.test(cond);
  return !/^\(\(|\b(read|getopts)\b/.test(cond);
}

// Returns a reason to refuse, or '' to allow. When the command is ambiguous, allow it.
function verdict(call) {
  // Bash only. Monitor is the approved long-wait tool on Claude Code: never judge it, and
  // keep hooks.json matching Bash alone.
  if (!call || (call.tool_name && call.tool_name !== 'Bash')) return '';
  const input = call.tool_input || call;
  if (input.run_in_background === true) return '';
  // A generous timeout is only a ceiling: a quick command under timeout 600000 keeps the
  // cache warm, so the timeout alone is never a reason to refuse. Judge the command.
  const text = pieces(blankData(dropHeredocs(String(input.command || '')))).map((piece) => {
    const [lead] = /^\s*(?:(?:do|then|else)\s+|[!{(]\s*)*/.exec(piece);
    return capped(piece.slice(lead.length)) ? `${lead}true` : piece;
  }).join('; ');
  const loops = [...text.matchAll(/\b(?:while|until)\s([\s\S]*?)\bdo\b(?=[\s\S]*\bdone\b)/g)];
  if (loops.some((m) => polls(m[1]))) return MESSAGE;
  let total = 0;
  for (const m of text.matchAll(/\bsleep((?:\s+[\w.]+)+)/g)) {
    for (const word of m[1].trim().split(/\s+/)) {
      const s = seconds(word);
      if (Number.isNaN(s)) break;
      total += s;
    }
  }
  return total > CHUNK_S ? MESSAGE : '';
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

module.exports = { verdict, blankData, dropHeredocs, pieces };
