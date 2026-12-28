#!/usr/bin/env node
// Plugin PreToolUse hook on Bash: refuse a call that would block for more than 4 minutes.
// A long blocking wait lets the prompt cache expire, so the next call rewrites the whole
// context; a chunked wait that re-checks keeps it warm. Exit 2 refuses the call and shows
// stderr to the agent. A hook must never break a session, so anything unexpected exits 0.
// Plugin PreToolUse hooks also fire inside Claude Code subagents [observed]: a subagent's
// unbounded poll loop was refused with this message when the plugin loaded via --plugin-dir.
const CHUNK_S = 240;
const MESSAGE = 'Split the wait: no call may block over 4 minutes. One result to wait for: the same command with run_in_background: true. A stream of events: the Monitor tool (load it first: ToolSearch select:Monitor), its command starting with ": monitor;" so this hook can tell it from Bash. Elsewhere timeout 200 sh -c "until ...; do sleep 15; done", then re-check.';
// In 21 days of traces 1,485 fixed sleeps of a minute or more held agents for about 60 hours,
// often long after the work was done. A loop on the signal returns when it is.
const BLIND_S = 60;
const BLIND = 'Don\'t sleep a fixed time: wait for the signal, so the call returns as soon as the work is done: timeout 235 sh -c "until <check>; do sleep 5; done"; <next step>. For a job of your own under 4 minutes, run it in the foreground instead. Nothing to check: run_in_background: true.';
// Claude Code runs Bash hooks for the Monitor tool too, and calls it "Bash" in the payload with
// no timeout_ms [observed, 2.1.357], so a Monitor command marks itself.
const MONITOR = /^\s*:\s+monitor\b/;
// A quoted string right after `sh -c` (bash, zsh, -lc...) is shell that runs; any other
// quoted string is data, such as a commit message or a `node -e` script.
const SHELL_C = /\b(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c\w*\s+$/;
// A heredoc fed to a shell runs (`bash <<EOF`, `cat <<EOF | sh`); any other heredoc body
// is data written somewhere, except the substitutions an unquoted delimiter still runs.
const SHELL_IN = /(?:^|[;&|(]\s*)(?:ba|z|da|k)?sh(?:\s+-\w+)*\s*$/;
const SHELL_PIPE = /\|\s*(?:(?:sudo|exec|env|command)\s+(?:-\S+\s+)*)*(?:\S*\/)?(?:ba|z|da|k)?sh\b/;

const UNIT_S = { '': 1, s: 1, m: 60, h: 3600, d: 86400 };

// Seconds in one duration operand such as 240, 4m or 1.5h; NaN when it isn't one.
function seconds(word) {
  if (word === 'infinity') return Infinity;
  const m = /^(\d+(?:\.\d+)?|\.\d+)([smhd]?)$/.exec(word || '');
  return m ? Number(m[1]) * UNIT_S[m[2]] : NaN;
}

// The index of the character that closes the $( or ` starting at i, or the last index.
function closeSub(s, i) {
  if (s[i] === '`') {
    let j = i + 1;
    while (j < s.length && s[j] !== '`') j += s[j] === '\\' ? 2 : 1;
    return Math.min(j, s.length - 1);
  }
  let depth = 0;
  let quote = '';
  for (let j = i + 1; j < s.length; j += 1) {
    const c = s[j];
    if (quote) { if (c === '\\' && quote === '"') j += 1; else if (c === quote) quote = ''; continue; }
    if (c === '\\') { j += 1; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(') depth += 1;
    else if (c === ')' && --depth === 0) return j;
  }
  return s.length - 1;
}

const opensSub = (s, i) => (s[i] === '$' && s[i + 1] === '(' && s[i + 2] !== '(') || s[i] === '`';

// The command substitutions in text, $(...) and `...`, outermost only. Quotes are not
// tracked: callers pass code whose data strings are already blanked, or heredoc text.
function substitutions(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') { i += 1; continue; }
    if (opensSub(text, i)) { const j = closeSub(text, i); out.push(text.slice(i, j + 1)); i = j; }
  }
  return out;
}

// Drops heredoc bodies that are data, keeping the line that starts each heredoc. A `<<`
// counts only in shell syntax, not inside quotes or after a backslash. A body fed to a
// shell stays; an unquoted body keeps its substitutions, one per line, since they run.
function dropHeredocs(command) {
  let out = '';
  const stack = ['code']; // code, ( for $( or a subshell, ` , " and '.
  let pending = [];
  let lineStart = 0;
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    const top = stack[stack.length - 1];
    if (top === "'") { out += c; if (c === "'") stack.pop(); continue; }
    if (c === '\\') { out += c + (command[i + 1] || ''); i += 1; continue; }
    if (top === '"') {
      if (c === '"') stack.pop();
      else if (c === '$' && command[i + 1] === '(') { stack.push('('); out += '$('; i += 1; continue; }
      else if (c === '`') stack.push('`');
      out += c;
      continue;
    }
    if (c === "'" || c === '"') { stack.push(c); out += c; continue; }
    if (c === '(') { stack.push('('); out += c; continue; }
    if (c === ')') { if (top === '(') stack.pop(); out += c; continue; }
    if (c === '`') { if (top === '`') stack.pop(); else stack.push('`'); out += c; continue; }
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(command[i - 1]))) {
      const nl = command.indexOf('\n', i);
      const stop = nl < 0 ? command.length : nl;
      out += command.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (c === '<' && command[i + 1] === '<') {
      if (command[i + 2] === '<') { out += '<<<'; i += 2; continue; }
      let j = i + 2;
      if (command[j] === '-' || command[j] === '~') j += 1;
      while (command[j] === ' ' || command[j] === '\t') j += 1;
      let delim = '';
      let quoted = false;
      while (j < command.length && !/[\s;&|<>()]/.test(command[j])) {
        const d = command[j];
        if (d === "'" || d === '"') {
          const k = command.indexOf(d, j + 1);
          if (k < 0) break;
          quoted = true;
          delim += command.slice(j + 1, k);
          j = k + 1;
        } else if (d === '\\') { quoted = true; delim += command[j + 1] || ''; j += 2; } else { delim += d; j += 1; }
      }
      if (!delim || /^\d+$/.test(delim)) { out += '<<'; i += 1; continue; }
      pending.push({ delim, quoted, at: i - lineStart, end: j - lineStart });
      out += command.slice(i, j);
      i = j - 1;
      continue;
    }
    out += c;
    if (c !== '\n') continue;
    const line = command.slice(lineStart, i);
    lineStart = i + 1;
    if (!pending.length) continue;
    const feeds = pending.some((h) => SHELL_IN.test(line.slice(0, h.at).trimEnd()) || SHELL_PIPE.test(line.slice(h.end)));
    if (!feeds) {
      let k = i + 1;
      for (const h of pending) {
        const body = [];
        while (k < command.length) {
          const nl = command.indexOf('\n', k);
          const stop = nl < 0 ? command.length : nl;
          const text = command.slice(k, stop);
          k = stop + 1;
          if (text.replace(/^\t+/, '') === h.delim) break;
          body.push(text);
        }
        if (!h.quoted) for (const sub of substitutions(body.join('\n'))) out += `${sub}\n`;
      }
      i = k - 1;
      lineStart = k;
    }
    pending = [];
  }
  return out;
}

// Empties every quoted string that is data, so its words are never judged as commands.
// A substitution inside double quotes still runs, so it stays.
function blankData(command) {
  let out = '';
  let quote = '';
  let keep = false;
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote) {
      if (c === '\\' && quote === '"') { if (keep) out += c + (command[i + 1] || ''); i += 1; continue; }
      if (c === quote) { quote = ''; out += c; continue; }
      if (quote === '"' && opensSub(command, i)) {
        const j = closeSub(command, i);
        out += c === '`' ? `\`${blankData(command.slice(i + 1, j))}\`` : `$(${blankData(command.slice(i + 2, j))})`;
        i = j;
        continue;
      }
      if (keep) out += c;
      continue;
    }
    if (c === '\\') { out += c + (command[i + 1] || ''); i += 1; continue; }
    if (c === '"' || c === "'") { quote = c; keep = SHELL_C.test(out); out += c; continue; }
    out += c;
  }
  return out;
}

// Splits at ; && || | & and newlines outside quotes and substitutions, so each piece is
// one command. Redirections such as 2>&1 and &> stay whole. Each entry is { text, sep },
// where sep is the separator that ended it: |& counts as |, and the last one has ''.
function split(command) {
  const out = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (c === '\\' && quote !== "'") { cur += c + (command[i + 1] || ''); i += 1; continue; }
    if (quote !== "'" && opensSub(command, i)) { const j = closeSub(command, i); cur += command.slice(i, j + 1); i = j; continue; }
    if (quote) { cur += c; if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    const background = c === '&' && command[i + 1] !== '&' && command[i + 1] !== '>' && !/[<>]/.test(command[i - 1] || '');
    if (c === ';' || c === '\n' || c === '|' || background || (c === '&' && command[i + 1] === '&')) {
      const twice = c !== ';' && c !== '\n' && command[i + 1] === c;
      out.push({ text: cur, sep: twice ? c + c : c });
      cur = '';
      if (twice || (c === '|' && command[i + 1] === '&')) i += 1;
      continue;
    }
    cur += c;
  }
  out.push({ text: cur, sep: '' });
  return out;
}

const pieces = (command) => split(command).map((piece) => piece.text);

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

// What may stand before the command that runs: shell keywords, assignments, and programs
// that run another one.
const LEAD = /^\s*(?:(?:do|then|else|elif|if|while|until|time|nohup|command|exec|eval)\s+|(?:env|sudo)\s+(?:-\S+\s+)*|[!{(]\s*|\w+=\S*\s+)/;
const TIMEOUT = /^\s*timeout\s+(?:(?:-[ks]|--kill-after|--signal)\s+\S+\s+|-\S+\s+)*(\S+)\s+/;
const SLEEP = /^\s*(?:\/\S*\/)?sleep(?:[ \t]+--)?((?:[ \t]+[\w.]+)+)/;

// One simple command without what stands before it, and the shortest timeout on it.
function unwrap(piece, cap = Infinity) {
  let rest = piece;
  let limit = cap;
  for (;;) {
    const timed = TIMEOUT.exec(rest);
    const lead = timed || LEAD.exec(rest);
    if (!lead) return { rest, limit };
    if (timed && !Number.isNaN(seconds(timed[1]))) limit = Math.min(limit, seconds(timed[1]));
    rest = rest.slice(lead[0].length);
  }
}

// How long each sleep that runs may last, in order; `sleep 1m 30s` is one sleep of 90, and
// a timeout around it, or around the `sh -c` it is in, caps it. Text that only names a
// sleep, as in `echo sleep 60`, has none.
function sleeps(text, cap) {
  return pieces(text).flatMap((piece) => {
    const { rest, limit } = unwrap(piece, cap);
    const inner = substitutions(rest).flatMap((s) => sleeps(s[0] === '`' ? s.slice(1, -1) : s.slice(2, -1), limit));
    const shell = /^\s*(?:\/\S*\/)?(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c\w*\s+(["'])([\s\S]*)\1/.exec(rest);
    if (shell) return [...inner, ...sleeps(shell[2], limit)];
    const hit = SLEEP.exec(rest);
    if (!hit) return inner;
    let total = 0;
    for (const word of hit[1].trim().split(/[ \t]+/)) {
      const s = seconds(word);
      if (Number.isNaN(s)) break;
      total += s;
    }
    return [...inner, Math.min(total, limit)];
  });
}

const onlySleeps = (body) => pieces(body).every((piece) => { const { rest } = unwrap(piece); return !rest.trim() || SLEEP.test(rest); });

// Drops the loops whose sleeps are a poll's step. A for loop that does nothing but sleep checks nothing.
const withoutPolls = (code) => code.replace(/(\bfor\s[^;\n]*[;\n]\s*)?\bdo\b([\s\S]*?)\bdone\b/g, (loop, isFor, body) => (
  isFor && onlySleeps(body) ? body : ' '));

// Returns a reason to refuse, or '' to allow. When the command is ambiguous, allow it.
function verdict(call) {
  // Bash only. Monitor is the approved long-wait tool on Claude Code: never judge it.
  if (!call || (call.tool_name && call.tool_name !== 'Bash')) return '';
  const input = call.tool_input || call;
  if (input.run_in_background === true || MONITOR.test(String(input.command || ''))) return '';
  // A generous timeout is only a ceiling: a quick command under timeout 600000 keeps the
  // cache warm, so the timeout alone is never a reason to refuse. Judge the command.
  const bare = dropHeredocs(String(input.command || '')).replace(/(?<=\s)(['"])([\d.]+[smhd]?)\1(?=[\s;&|)"']|$)/g, '$2');
  const code = blankData(bare);
  const text = pieces(code).map((piece) => {
    const [lead] = /^\s*(?:(?:do|then|else)\s+|[!{(]\s*)*/.exec(piece);
    return capped(piece.slice(lead.length)) ? `${lead}true` : piece;
  }).join('; ');
  const loops = [...text.matchAll(/\b(?:while|until)\s([\s\S]*?)\bdo\b(?=[\s\S]*\bdone\b)/g)];
  if (loops.some((m) => polls(m[1]))) return MESSAGE;
  if (sleeps(text).reduce((sum, s) => sum + s, 0) > CHUNK_S) return MESSAGE;
  // A sleep between do and done is a poll's step. A cap doesn't excuse a blind one.
  return sleeps(withoutPolls(code)).some((s) => s >= BLIND_S) ? BLIND : '';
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

module.exports = { verdict, blankData, dropHeredocs, pieces, split, substitutions };
