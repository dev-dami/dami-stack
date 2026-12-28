// The session's own temp folder, <tmp>/dami-<uid>/<session_id>, POSIX only. session-context.js
// makes it and exports it as $TMPDIR; safe-ops-guard.js trusts it only through find().
const fs = require('fs');
const os = require('os');
const path = require('path');

const STALE_MS = 7 * 86400 * 1000;
const SWEEP_MS = 1000;
// The sticky bit on the folder means its export succeeded. On a folder only we can open it changes
// nothing else, needs no disk space, and stays when the session empties the folder.
const EXPORTED = 0o1000;
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

// A real directory of ours that nobody else can open. lstat, so a symlink never passes.
function isPrivate(dir) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  return Boolean(st) && st.isDirectory() && st.uid === process.getuid() && (st.mode & 0o777) === 0o700;
}

// Where the folder belongs, or '' when this host or id can't have one.
function locate(id) {
  if (!process.getuid || typeof id !== 'string' || !PLAIN_ID.test(id)) return '';
  return path.join(os.tmpdir(), `dami-${process.getuid()}`, id);
}

// The folder when it exists, is safe to trust and was exported to the session, else ''.
function find(id) {
  const dir = locate(id);
  return dir && isPrivate(path.dirname(dir)) && isPrivate(dir) && (fs.lstatSync(dir).mode & EXPORTED) ? dir : '';
}

// Makes or reuses the folder and exports it once. Returns it, or '' with nothing exported.
// Trust from an earlier start ends first, so any failure below leaves the folder untrusted.
function open(id, envFile) {
  const dir = locate(id);
  if (find(id)) fs.chmodSync(dir, 0o700);
  if (!envFile) return '';
  if (!/^\/[\w./+-]+$/.test(dir)) return ''; // The path goes into shell code.
  for (const d of [path.dirname(dir), dir]) {
    try { fs.mkdirSync(d, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!isPrivate(d)) return '';
  }
  const line = `export TMPDIR="\${TMPDIR:-${dir}}"`;
  try {
    const before = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
    if (!before.split('\n').includes(line)) fs.appendFileSync(envFile, `${before && !before.endsWith('\n') ? '\n' : ''}${line}\n`);
  } catch (e) {
    try { fs.rmdirSync(dir); } catch { /* it holds files: they stay, untrusted */ }
    throw e;
  }
  const now = new Date();
  fs.utimesSync(dir, now, now);
  fs.chmodSync(dir, 0o700 | EXPORTED);
  return dir;
}

// Removes sibling session folders of ours in which nothing changed for 7 days, for at most
// a second. Links are removed, never followed. A folder holding a mount is left alone, and so is
// every folder where there is no mount table to read: a bind mount can share the device number.
// Tests pass their own table.
function sweep(own, mounts) {
  const deadline = Date.now() + SWEEP_MS;
  const cutoff = Date.now() - STALE_MS;
  const parent = fs.realpathSync(path.dirname(own)); // The mount table holds real paths.
  // Lists a tree children first; false when any of it is recent, on another device or time is up.
  const list = (p, dev, out) => {
    const st = fs.lstatSync(p);
    if (Date.now() > deadline || st.dev !== dev || st.mtimeMs > cutoff) return false;
    if (st.isDirectory() && !fs.readdirSync(p).every((name) => list(path.join(p, name), dev, out))) return false;
    out.push([p, st.isDirectory()]);
    return true;
  };
  const { dev } = fs.lstatSync(parent);
  for (const name of fs.readdirSync(parent)) {
    if (Date.now() > deadline) return;
    const dir = path.join(parent, name);
    if (name === path.basename(own) || !PLAIN_ID.test(name) || !isPrivate(dir)) continue;
    try {
      if (fs.lstatSync(dir).mtimeMs > cutoff) continue;
      const { mountBlocks } = require('../mcp/cleanup'); // Loaded late: the guard runs on every Bash call.
      const out = [];
      // Asked again after the listing, for a mount made meanwhile.
      if (mountBlocks(dir, mounts) || !list(dir, dev, out) || mountBlocks(dir, mounts)) continue;
      for (const [p, isDir] of out) {
        if (Date.now() > deadline) return;
        if (isDir) fs.rmdirSync(p); else fs.unlinkSync(p);
      }
    } catch { /* leave this one */ }
  }
}

module.exports = { find, open, sweep };
