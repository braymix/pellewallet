#!/usr/bin/env bash
# Mette online (o aggiorna) Pelle Wallet su kingwin. Da lanciare dal Mac, nella cartella del repo:
#   deploy/kingwin.sh caffe.tuodominio.it
set -euo pipefail

DOMAIN="${1:?Uso: deploy/kingwin.sh caffe.tuodominio.it}"
SERVER_IP=185.91.127.214
KEY="${SSH_KEY:-$HOME/.ssh/vikiland_deploy}"
HOST="deploy@$SERVER_IP"
DIR=/srv/apps/pellewallet
ssh_() { ssh -i "$KEY" -o StrictHostKeyChecking=accept-new "$HOST" "$@"; }

cd "$(dirname "$0")/.."

echo "1/5 Controllo che $DOMAIN punti al server…"
resolved=$(dig +short "$DOMAIN" A | tail -n1)
if [ "$resolved" != "$SERVER_IP" ]; then
  echo "   ✗ $DOMAIN risulta '${resolved:-nessun indirizzo}', non $SERVER_IP."
  echo "     Crea un record A $DOMAIN -> $SERVER_IP dal pannello del dominio e riprova tra qualche minuto."
  exit 1
fi

echo "2/5 Controllo risorse del server…"
ssh_ "df -h / | tail -1; free -h | sed -n 2p"

echo "3/5 Copio il codice in $DIR/app…"
ssh_ "mkdir -p $DIR/app"
rsync -az --delete --exclude node_modules --exclude data --exclude .git --exclude .env \
  -e "ssh -i $KEY" ./ "$HOST:$DIR/app/"
ssh_ "cp $DIR/app/deploy/docker-compose.kingwin.yml $DIR/docker-compose.yml && install -m 755 $DIR/app/deploy/backup.sh $DIR/backup.sh"

echo "4/5 Configurazione (.env)…"
ssh_ DOMAIN="$DOMAIN" DIR="$DIR" CI="${CI:-}" bash -s <<'REMOTE'
set -euo pipefail
cd "$DIR"
docker network inspect edge >/dev/null 2>&1 || { echo "   ✗ rete Docker 'edge' non trovata: controlla /srv/platform"; exit 1; }

# Nomi di entrypoint e certresolver presi dal modello della piattaforma.
tpl=/srv/apps/_template/docker-compose.yml
# Il template usa la forma "chiave: valore", ma accettiamo anche "chiave=valore".
ep=$(grep -oE 'entrypoints(=|: *)[A-Za-z0-9_-]+' "$tpl" 2>/dev/null | head -n1 | sed -E 's/.*(=|: *)//' || true)
cr=$(grep -oE 'certresolver(=|: *)[A-Za-z0-9_-]+' "$tpl" 2>/dev/null | head -n1 | sed -E 's/.*(=|: *)//' || true)

if [ ! -f .env ]; then
  staff=$(shuf -i 100000-999999 -n1)
  admin=$(shuf -i 100000-999999 -n1)
  cat > .env <<ENV
DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
BUSINESS_NAME=Al Pellegrino
STAFF_PIN=$staff
ADMIN_PIN=$admin
STAMPS_FOR_REWARD=10
WELCOME_REWARD_DAYS=30
BIRTHDAY_REWARD_DAYS=7
BIRTHDAY_HOUR=9
TIME_ZONE=Europe/Rome
ANNOUNCE_MIN_DAYS=3
VAPID_SUBJECT=https://$DOMAIN
TRAEFIK_ENTRYPOINT=${ep:-websecure}
TRAEFIK_CERTRESOLVER=${cr:-letsencrypt}
ENV
  chmod 600 .env
  if [ -z "$CI" ]; then
    echo "   ✓ .env creato. PIN bancone: $staff — PIN proprietari: $admin (segnateli!)"
  else
    echo "   ✓ .env creato. Leggi i PIN con: ssh deploy@185.91.127.214 \"grep PIN $DIR/.env\""
  fi
else
  sed -i "s|^DOMAIN=.*|DOMAIN=$DOMAIN|; s|^PUBLIC_URL=.*|PUBLIC_URL=https://$DOMAIN|" .env
  echo "   ✓ .env esistente mantenuto (PIN invariati)"
fi
echo "   Traefik: entrypoint=$(grep ^TRAEFIK_ENTRYPOINT .env | cut -d= -f2) certresolver=$(grep ^TRAEFIK_CERTRESOLVER .env | cut -d= -f2)"

echo "5/5 Build e avvio…"
# Teniamo l'immagine attuale come "previous" per tornare indietro se la nuova non parte.
had_previous=0
if docker image inspect pellewallet:local >/dev/null 2>&1; then
  docker tag pellewallet:local pellewallet:previous
  had_previous=1
fi
docker compose build
docker compose up -d

status=starting
for i in $(seq 1 24); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q pellewallet)" 2>/dev/null || echo missing)
  [ "$status" = healthy ] && break
  sleep 5
done
if [ "$status" != healthy ]; then
  echo "   ✗ Il container non è sano dopo 2 minuti ($status)."
  docker compose logs --tail 40 pellewallet
  if [ "$had_previous" = 1 ]; then
    echo "   ↩︎ Torno alla versione precedente."
    docker tag pellewallet:previous pellewallet:local
    docker compose up -d --no-build --force-recreate
  fi
  exit 1
fi
echo "   ✓ Container sano"
docker image prune -f >/dev/null
REMOTE

echo "Attendo che https://$DOMAIN risponda (certificato incluso)…"
for i in $(seq 1 30); do
  if curl -fsS "https://$DOMAIN/api/config" >/dev/null 2>&1; then
    echo "✅ Online: https://$DOMAIN"
    echo "   Bancone:      https://$DOMAIN/staff"
    echo "   Proprietari:  https://$DOMAIN/admin"
    echo "   Poster:       https://$DOMAIN/poster"
    exit 0
  fi
  sleep 4
done
echo "✗ Non risponde ancora. Log:"
ssh_ "cd $DIR && docker compose logs --tail 40 pellewallet"
exit 1
