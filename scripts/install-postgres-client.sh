#!/bin/sh
# Install PostgreSQL client tools (pg_dump, pg_restore, psql) of one major version from the
# PostgreSQL project's apt repository, on Debian/Ubuntu (GitHub-hosted runners, the backup
# workflows). pg_dump must be at least the server's major version (Neon: 18).
#
#   sh scripts/install-postgres-client.sh 18           # client tools only
#   sh scripts/install-postgres-client.sh 18 server    # also initdb/pg_ctl/postgres (backup drill)
#
# Binaries land in /usr/lib/postgresql/<major>/bin. No cluster is created or started.
set -eu
major=${1:?usage: install-postgres-client.sh <major> [server]}
package=postgresql-client-$major
[ "${2:-}" = server ] && package=postgresql-$major
sudo=""
[ "$(id -u)" -eq 0 ] || sudo=sudo

$sudo apt-get update -qq
$sudo apt-get install -y -qq --no-install-recommends ca-certificates curl lsb-release postgresql-common >/dev/null
$sudo install -d /usr/share/postgresql-common/pgdg
$sudo curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
# One definition of the repository (an image may ship its own with another key path)
$sudo rm -f /etc/apt/sources.list.d/pgdg*.list /etc/apt/sources.list.d/pgdg*.sources
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main" |
  $sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
# The server package would otherwise create and start a "main" cluster
$sudo sed -i '/^#\{0,1\}[[:space:]]*create_main_cluster/d' /etc/postgresql-common/createcluster.conf
echo "create_main_cluster = false" | $sudo tee -a /etc/postgresql-common/createcluster.conf >/dev/null
$sudo apt-get update -qq
$sudo apt-get install -y -qq --no-install-recommends "$package" >/dev/null
"/usr/lib/postgresql/$major/bin/pg_dump" --version
