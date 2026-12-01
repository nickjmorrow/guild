#!/bin/zsh
# Nightly snapshot of the repo, including the gitignored job-search state git doesn't version (sweeps, config.local.json,
# specs, docs, data/guild.db), to another machine over ssh at ~/backups/guild/<date>. Unchanged files are hard-linked to
# the previous snapshot; 30 are kept. Skips node_modules, build output and the browser profile (sign-in cookies don't
# belong in backups). GUILD_BACKUP_HOST (or the gitignored ops/backup-host) names the ssh host (see ops/guild-backup.plist for a launchd template).
set -euo pipefail
src="${0:A:h}/.."
host="${GUILD_BACKUP_HOST:-$(cat "${0:A:h}/backup-host" 2>/dev/null || true)}"   # env, else the gitignored ops/backup-host
[ -n "$host" ] || { echo "set GUILD_BACKUP_HOST or write the ssh host to ops/backup-host" >&2; exit 1; }
root="backups/guild"
today="$(date +%Y-%m-%d)"
db="$src/guild-finder/data/guild.db"
snap="$(mktemp -d)"
trap 'rm -rf "$snap"' EXIT
/usr/bin/sqlite3 "$db" ".backup '$snap/guild.db'"   # consistent copy even while the app has it open
ssh "$host" "mkdir -p $root"
prev="$(ssh "$host" "ls -1 $root | grep -v '^$today\$' | tail -1" || true)"
rsync -a --delete --exclude node_modules --exclude '*.noindex' --exclude .upload-tmp \
  --exclude guild-finder/data/browser-profile --exclude 'guild-finder/data/guild.db*' \
  ${prev:+--link-dest="../$prev"} "$src/" "$host:$root/$today/"
rsync -a "$snap/guild.db" "$host:$root/$today/guild-finder/data/guild.db"
ssh "$host" "cd $root && ls -1r | tail -n +31 | xargs -r rm -rf"
echo "$(date '+%Y-%m-%d %H:%M') backed up guild to $host:$root/$today"
