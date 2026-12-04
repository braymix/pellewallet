#!/usr/bin/env bash
# Backup del database SQLite di Pelle Wallet: scrive su stdout una copia coerente del file .db.
# Lo lancia ogni notte /srv/platform/bin/backup.sh (copiato in /srv/apps/pellewallet da deploy/kingwin.sh).
# Ripristino: gunzip il file, poi copialo nel volume come /data/pellewallet.db con il container fermo.
set -euo pipefail
cd "$(dirname "$0")"

# VACUUM INTO fa una copia consistente anche mentre l'app scrive (WAL incluso).
docker compose exec -T pellewallet sh -c '
  rm -f /tmp/backup.db
  node --disable-warning=ExperimentalWarning -e "
    const { DatabaseSync } = require(\"node:sqlite\");
    new DatabaseSync(\"/data/pellewallet.db\").exec(\"VACUUM INTO \x27/tmp/backup.db\x27\");
  "
  cat /tmp/backup.db
  rm -f /tmp/backup.db
'
