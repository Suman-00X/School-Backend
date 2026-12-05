#!/bin/sh
# Off-site copies of complete backups in S3-compatible storage, encrypted on this machine
# with age (https://age-encryption.org) before they leave it (AUD-002). Used by
# .github/workflows/backup.yml and restore-drill.yml; works on any host with sh, tar, age
# and the AWS CLI.
#
#   BACKUP_UPLOAD_COMMAND='sh scripts/backup-offsite.sh upload' npm run backup
#       (backup.js runs it with BACKUP_PATH and BACKUP_NAME set; a failure fails the backup)
#   sh scripts/backup-offsite.sh prune                  # delete copies past retention
#   sh scripts/backup-offsite.sh fetch-latest <dir>     # newest copy, checked and decrypted
#   sh scripts/backup-offsite.sh list
#
# Settings (environment):
#   BACKUP_S3_BUCKET          bucket (required)
#   BACKUP_S3_PREFIX          key prefix, default "school-backups"
#   BACKUP_S3_ENDPOINT        S3-compatible endpoint (R2, MinIO, Wasabi…); empty for AWS S3
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION   credentials (put-only + list for
#                             the backup job is enough when the bucket's lifecycle rule prunes)
#   BACKUP_AGE_RECIPIENTS     age public keys (age1…), separated by spaces or new lines: the
#                             owner's offline key and, for the monthly drill, the drill's key
#   BACKUP_AGE_IDENTITY       fetch-latest: the private key (AGE-SECRET-KEY-1…) of one recipient
#   BACKUP_RETENTION_DAYS     prune: copies older than this go (default 35)
#   BACKUP_KEEP_MIN           prune: the newest N always stay (default 7)
#   BACKUP_MAX_AGE_HOURS      fetch-latest: fail when the newest copy is older (default 48)
# Object names: <prefix>/<UTC stamp>.tar.age and <prefix>/<UTC stamp>.tar.age.sha256
set -eu

die() {
  echo "backup-offsite: $*" >&2
  exit 1
}
: "${BACKUP_S3_BUCKET:?set BACKUP_S3_BUCKET}"
prefix=${BACKUP_S3_PREFIX:-school-backups}
prefix=${prefix%/}
base="s3://$BACKUP_S3_BUCKET/$prefix"

s3() {
  if [ -n "${BACKUP_S3_ENDPOINT:-}" ]; then aws --endpoint-url "$BACKUP_S3_ENDPOINT" "$@"; else aws "$@"; fi
}
need() {
  for tool in "$@"; do command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed"; done
}
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
# Stamps of the copies in the bucket, oldest first
stamps() {
  s3 s3 ls "$base/" | awk '{print $NF}' | sed -n 's/^\([0-9]\{8\}T[0-9]\{6\}Z\)\.tar\.age$/\1/p' | sort
}
# 20261205T203000Z -> seconds since the epoch (GNU date, then BSD date)
epoch_of() {
  iso=$(printf '%s' "$1" | sed 's/^\(....\)\(..\)\(..\)T\(..\)\(..\)\(..\)Z$/\1-\2-\3 \4:\5:\6/')
  date -u -d "$iso" +%s 2>/dev/null || date -u -j -f "%Y-%m-%d %H:%M:%S" "$iso" +%s
}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT INT TERM

case ${1:-} in
  upload)
    need tar age aws
    : "${BACKUP_PATH:?run by backup.js (BACKUP_PATH)}"
    : "${BACKUP_NAME:?run by backup.js (BACKUP_NAME)}"
    [ -n "${BACKUP_AGE_RECIPIENTS:-}" ] || die "set BACKUP_AGE_RECIPIENTS: backups never leave unencrypted"
    printf '%s\n' $BACKUP_AGE_RECIPIENTS >"$work/recipients"
    file="$work/$BACKUP_NAME.tar.age"
    tar -C "$(dirname "$BACKUP_PATH")" -cf - "$BACKUP_NAME" | age -R "$work/recipients" -o "$file"
    sum=$(sha256 "$file")
    size=$(wc -c <"$file" | tr -d ' ')
    printf '%s  %s.tar.age\n' "$sum" "$BACKUP_NAME" >"$file.sha256"
    s3 s3 cp --only-show-errors "$file" "$base/$BACKUP_NAME.tar.age"
    s3 s3 cp --only-show-errors "$file.sha256" "$base/$BACKUP_NAME.tar.age.sha256"
    # Read back what the bucket holds: the size must match
    stored=$(s3 s3api head-object --bucket "$BACKUP_S3_BUCKET" --key "$prefix/$BACKUP_NAME.tar.age" --query ContentLength --output text)
    [ "$stored" = "$size" ] || die "the bucket holds $stored bytes of $BACKUP_NAME.tar.age, $size were sent"
    echo "Uploaded $BACKUP_NAME.tar.age ($size bytes, sha256 $sum) to $base/"
    ;;

  prune)
    need aws
    days=${BACKUP_RETENTION_DAYS:-35}
    keep=${BACKUP_KEEP_MIN:-7}
    now=$(date -u +%s)
    all=$(stamps)
    total=$(printf '%s\n' "$all" | grep -c . || true)
    removable=$((total - keep))
    deleted=0
    failed=0
    for stamp in $all; do
      [ "$removable" -gt 0 ] || break
      age_days=$(((now - $(epoch_of "$stamp")) / 86400))
      [ "$age_days" -gt "$days" ] || break
      if s3 s3 rm --only-show-errors "$base/$stamp.tar.age" && s3 s3 rm --only-show-errors "$base/$stamp.tar.age.sha256"; then
        deleted=$((deleted + 1))
      else
        failed=$((failed + 1)) # object lock still holds it: the lifecycle rule takes it later
      fi
      removable=$((removable - 1))
    done
    note=""
    [ "$failed" -eq 0 ] || note=", $failed not deletable yet (object lock)"
    echo "Off-site copies: $total, deleted $deleted older than $days days (the newest $keep always stay)$note"
    ;;

  fetch-latest)
    need tar age aws
    dest=${2:?usage: backup-offsite.sh fetch-latest <dir>}
    [ -n "${BACKUP_AGE_IDENTITY:-}" ] || die "set BACKUP_AGE_IDENTITY (the drill's private age key)"
    latest=$(stamps | tail -n 1)
    [ -n "$latest" ] || die "no backup in $base/"
    hours=$((($(date -u +%s) - $(epoch_of "$latest")) / 3600))
    max=${BACKUP_MAX_AGE_HOURS:-48}
    [ "$hours" -le "$max" ] || die "the newest backup, $latest, is $hours hours old (more than $max): is the scheduled backup running?"
    s3 s3 cp --only-show-errors "$base/$latest.tar.age" "$work/$latest.tar.age"
    s3 s3 cp --only-show-errors "$base/$latest.tar.age.sha256" "$work/$latest.tar.age.sha256"
    [ "$(sha256 "$work/$latest.tar.age")" = "$(cut -d' ' -f1 "$work/$latest.tar.age.sha256")" ] ||
      die "$latest.tar.age does not match its checksum"
    printf '%s\n' "$BACKUP_AGE_IDENTITY" >"$work/identity"
    chmod 600 "$work/identity"
    mkdir -p "$dest"
    age -d -i "$work/identity" "$work/$latest.tar.age" | tar -C "$dest" -xf -
    [ -f "$dest/$latest/MANIFEST.json" ] || die "$latest.tar.age holds no $latest/MANIFEST.json"
    echo "$dest/$latest"
    echo "Fetched $latest ($hours hours old) into $dest/$latest" >&2
    ;;

  list)
    need aws
    stamps
    ;;

  *)
    sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
