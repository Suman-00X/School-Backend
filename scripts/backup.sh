#!/bin/sh
# Back up the platform registry and every school (PostgreSQL, MongoDB, uploaded files) with
# a manifest, checksums and row counts. The work is done by scripts/backup.js; this wrapper
# exists for cron/systemd units and `npm run backup`. Exits non-zero on ANY failure (the old
# `list | while read` pipeline hid a failing registry read and reported success).
#
#   npm run backup                                   # reads .env when present
#   sh scripts/backup.sh --verify backups/<stamp>    # check a backup offline
#
# Settings and layout: see the header of scripts/backup.js and docs/OPERATIONS.md.
set -eu
umask 077
# Run from the folder whose .env should be read (npm run does that); BACKUP_DIR is relative to it
exec node "$(dirname "$0")/backup.js" "$@"
