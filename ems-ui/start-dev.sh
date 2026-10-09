#!/usr/bin/env bash
# =============================================================================
# Local dev launcher (run in Git Bash):  bash start-dev.sh
#
# Starts two things and keeps them up:
#   1. An auto-reconnecting SSH tunnel to the EMS Postgres (localhost:5432).
#   2. The Next dev server on :3400 with a larger Node heap.
#
# Why the heap flag: the default heap OOMs the Next dev *render worker* on the
# heavier pages (/data/[meter], /chart/[metric]) — it shows up as
# "Jest worker encountered child process exceptions, exceeding retry limit".
# --max-old-space-size=4096 gives the worker room and stops the crash.
#
# Leave this window open; Ctrl-C (or closing it) stops the dev server and tunnel.
# =============================================================================
set -u
cd "$(dirname "$0")"

echo "Starting DB tunnel (localhost:5432 -> EMS Postgres)..."
(
  while true; do
    ssh -i ~/.ssh/ems_tunnel \
      -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes \
      -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -o TCPKeepAlive=yes \
      -N -L 5432:172.20.0.4:5432 root@192.168.100.30
    sleep 2
  done
) &
TUNNEL_PID=$!
trap 'kill "$TUNNEL_PID" 2>/dev/null' EXIT

echo "Starting Next dev server on http://localhost:3400 (4 GB heap)..."
NODE_OPTIONS=--max-old-space-size=4096 npx next dev -p 3400
