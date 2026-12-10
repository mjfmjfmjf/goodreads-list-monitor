#!/bin/bash
# Publish the static site locally, then upload it to HostPapa.
# Scheduled by launchd agent com.goodreads.publishsite (every 6 hours at :25 —
# 02/08/14/20 — see ~/Library/LaunchAgents/com.goodreads.publishsite.plist).
#
# Output goes to ~/goodreadsZeitgeist, the same directory
# uploadHostpapa.py uses by default. The upload does NOT delete remote files;
# removed local reports stay on the server until explicitly cleaned up.
set -euo pipefail
cd "$(dirname "$0")"

# Single-flight guard: a full run takes ~4-4.75h, so a late/slow run can still
# be going when the next calendar fire arrives. Never let two runs write the
# same output dir concurrently. Uses an atomic mkdir; a run that loses the race
# exits successfully (exit 0) so launchd does not treat it as a failure/retry.
lockdir="$HOME/.goodreads-publish.lock"
if ! mkdir "$lockdir" 2>/dev/null; then
  if [ -f "$lockdir/pid" ] && kill -0 "$(cat "$lockdir/pid" 2>/dev/null)" 2>/dev/null; then
    echo "==> another publish run is active (pid $(cat "$lockdir/pid")); skipping at $(date)"
    exit 0
  fi
  echo "==> removing stale lock (owner pid not running): $lockdir"
  rm -rf "$lockdir"
  mkdir "$lockdir"
fi
echo "$$" > "$lockdir/pid"
cleanup_lock() { rm -rf "$lockdir"; }
trap cleanup_lock EXIT INT TERM

export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
nvm use 22 > /dev/null

out="$HOME/goodreadsZeitgeist"
envfile="$HOME/.hostpapa-ftp.env"

echo "==> publishAndUpload.sh starting"
date
echo "==> [1/2] publish site"
time ./publishSite.sh --out "$out" "$@"
echo "==> [2/2] upload"
time bash ./uploadHostpapa.sh "$envfile" "$out"
echo "==> publishAndUpload.sh done"
date
