#!/usr/bin/env bash
# Back up a Docker install of PACTORA: the database and the private files
# volume, with a SHA-256 manifest. Run it from the repository folder.
#
#   scripts/selfhost-backup.sh [backup-folder]      (default: ./backups)
#
# COMPOSE_FILE, ENV_FILE and COMPOSE_PROJECT_NAME select the install, as for
# docker compose. The backup does not contain BETTER_AUTH_SECRET: keep that
# (and EMAIL_CREDENTIALS_KEY, if set) somewhere safe with it, because it
# decrypts the seal key and saved mailbox credentials. A backup restored
# under another secret has documents and signatures, but cannot seal new ones.
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.selfhost.yml}"
ENV_FILE="${ENV_FILE:-.env.selfhost}"
compose() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

target="${1:-backups}/pactora-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$target"

echo "Backing up the database..."
compose exec -T db pg_dump -U pactora -d pactora --format=custom --no-owner \
  > "$target/database.dump"

echo "Backing up the files volume..."
compose exec -T app tar -C /data -czf - storage > "$target/files.tar.gz"

(cd "$target" && sha256sum database.dump files.tar.gz > SHA256SUMS)
echo "Backup written to $target"
echo "Keep BETTER_AUTH_SECRET with it: the backup cannot be fully used without it."
