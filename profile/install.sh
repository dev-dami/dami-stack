#!/usr/bin/env bash
# Install the personal rule files from this folder on this machine.
# Claude Code reads ~/.claude/CLAUDE.md; Codex reads ~/.codex/AGENTS.md; OpenCode, Pi and others read ~/AGENTS.md.
# Existing files that differ are kept as <file>.bak-<date> first. Re-run after a pull to update.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
put() { src="$1" dst="$2"; mkdir -p "$(dirname "$dst")"
  if [ -f "$dst" ] && ! cmp -s "$src" "$dst"; then cp "$dst" "$dst.bak-$(date +%Y%m%d%H%M%S)"; fi
  cp "$src" "$dst"; echo "installed $dst"; }
put "$here/CLAUDE.md" "$HOME/.claude/CLAUDE.md"
put "$here/AGENTS.md" "$HOME/AGENTS.md"
[ -d "$HOME/.codex" ] && put "$here/AGENTS.md" "$HOME/.codex/AGENTS.md"
true
