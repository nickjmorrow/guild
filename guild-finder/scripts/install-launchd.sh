#!/bin/bash
# Install (or reinstall) the guild-finder login item. Safe to re-run.
# The plist in launchd/ is a template: this fills in node's path, this folder and your home directory.
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
node="$(command -v node)" || { echo "node isn't on PATH" >&2; exit 1; }
dest="$HOME/Library/LaunchAgents/com.nick.guild-finder.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
sed -e "s|__NODE__|$node|g" -e "s|__APP__|$here|g" -e "s|__HOME__|$HOME|g" "$here/launchd/com.nick.guild-finder.plist" > "$dest"
launchctl bootout "gui/$UID/com.nick.guild-finder" 2>/dev/null || true
# bootout is asynchronous: bootstrap can fail with error 5 until the old job is gone
for attempt in 1 2 3 4 5; do
  if launchctl bootstrap "gui/$UID" "$dest"; then break; fi
  [ "$attempt" = 5 ] && { echo "bootstrap failed" >&2; exit 1; }
  sleep 1
done
echo "installed $dest"
