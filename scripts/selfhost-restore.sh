#!/usr/bin/env bash
# Restore a backup made by selfhost-backup.sh into a Docker install of
# PACTORA, replacing its database and files. Run it from the repository
# folder, with the env file that holds the SAME BETTER_AUTH_SECRET as the
# install the backup came from.
#
#   scripts/selfhost-restore.sh backups/pactora-20261130T120000Z
#
# Works on a fresh server (nothing running yet) and on an existing install.
set -euo pipefail

backup="${1:?Usage: scripts/selfhost-restore.sh <backup-folder>}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.selfhost.yml}"
ENV_FILE="${ENV_FILE:-.env.selfhost}"
compose() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

echo "Checking the backup..."
(cd "$backup" && sha256sum --check --quiet SHA256SUMS)

echo "Stopping the app and starting the database..."
compose stop app scheduler >/dev/null 2>&1 || true
compose up -d --wait db

echo "Restoring the database..."
compose exec -T db psql -v ON_ERROR_STOP=1 -U pactora -d postgres -q \
  -c "drop database if exists pactora with (force)" \
  -c "create database pactora owner pactora"
compose exec -T db pg_restore -U pactora -d pactora --no-owner --exit-on-error \
  < "$backup/database.dump"

echo "Restoring the files volume..."
compose run --rm --no-deps -T app \
  sh -c 'rm -rf /data/storage && tar -C /data -xzf -' < "$backup/files.tar.gz"

echo "Starting PACTORA..."
compose up -d --wait
echo "Restored from $backup"
