#!/bin/sh
# Restore a backup made by scripts/backup.sh. DESTRUCTIVE for what it restores. Stop the API
# and workers first. The work (registry first, databases created when missing, every part
# verified against the backup's row counts and checksums) is done by scripts/restore.js.
#
#   npm run restore -- backups/20261130T203000Z          # registry + every school in the backup
#   npm run restore -- backups/20261130T203000Z GVS      # one school only, the others untouched
#
# Then: npm run db:migrate, npm run mongo:sync-indexes, npm run directory:rebuild.
set -eu
umask 077
# Run from the folder whose .env should be read (npm run does that)
exec node "$(dirname "$0")/restore.js" "$@"
