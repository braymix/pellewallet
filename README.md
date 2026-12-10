# ☕ Pelle Wallet

Tessera fedeltà digitale per il bar ristorante **Al Pellegrino**: niente app da scaricare,
si apre dal telefono e si aggiunge alla schermata Home come un'app.

📖 **[Manuale d'uso](docs/MANUALE.md)** per clienti, staff e proprietari.

## Cosa fa

- **Iscrizione con QR**: un poster al bancone porta alla pagina di iscrizione
  (nome, e se si vuole compleanno ed email). **Il primo caffè è offerto** (valido 30 giorni).
- **Punti sulla spesa**: quando il cliente paga mostra il QR della tessera, chi è al bancone
  lo inquadra (`/staff`) e scrive l'importo dello scontrino. Ogni euro vale 1 punto, al bar
  e al ristorante. La tessera del cliente si aggiorna da sola.
- **Premi con i punti**: ☕ Caffè 30 · 🥐 Cappuccino e brioche 60 · 🍹 Aperitivo 90 ·
  🍰 Dolce 200 · 💶 10 € di sconto 400. Il cliente sceglie quando usarli; quando sblocca un
  premio riceve una notifica. Premi e regole si cambiano dal pannello.
- **Staff con PIN personale**: ogni operazione è firmata da chi l'ha fatta. Sopra i 50 € il bancone
  chiede conferma, oltre i 300 € blocca; un errore si annulla entro 10 minuti, poi solo i proprietari.
  Il PIN condiviso `STAFF_PIN` vale solo finché non c'è nessun PIN personale.
- **Scadenza**: i punti scadono dopo 12 mesi senza visite, con un avviso due settimane prima.
- **Privacy**: le tessere senza visite da 24 mesi vengono cancellate in automatico (`INACTIVE_DELETE_MONTHS`,
  0 = mai), come dice l'informativa. L'informativa (`/privacy`) è una bozza: vanno completati i campi tra [parentesi].
- **Compleanno**: la mattina del compleanno (dalle 9) arriva la notifica
  “Buon compleanno! Oggi il caffè te lo offriamo noi” e un caffè omaggio valido 7 giorni.
- **Novità**: dal pannello `/admin` i proprietari mandano una notifica (es. “Venerdì serata
  gnocco fritto”) solo a chi l'ha accettata. Sono vietati due invii in meno di 3 giorni, salvo conferma.
  Le novità restano visibili 30 giorni nella tessera anche per chi non ha le notifiche.
- **Prenotazioni dei tavoli**: i clienti vedono un calendario con i posti liberi (`/prenota`, anche dalla tessera)
  e chiedono un tavolo per pranzo o cena. La richiesta occupa subito i posti ma vale solo quando lo staff la conferma;
  chi ha la tessera riceve conferma o rifiuto come notifica. Dal **libro** (`/libro`) lo staff vede il giorno servizio per servizio,
  conferma, inserisce le prenotazioni prese al telefono, sposta, assegna i tavoli, segna arrivi e no-show; può andare oltre
  la capienza o in un giorno chiuso dopo un avviso. Ogni modifica è firmata con il PIN. Il libro si apre anche senza rete
  (con gli ultimi giorni scaricati) e si stampa. Dal pannello i proprietari decidono servizi, orari di arrivo, coperti (in tutto
  e per orario), chiusure e giorni speciali, tavoli e regole online (attivazione, massimo di persone, giorni avanti, anticipo minimo).
  Il telefono è sempre obbligatorio. Nel libro c'è la lista **"Da chiamare per conferma"**: le prenotazioni online
  dei prossimi 2 giorni (si cambia dal pannello, 0 = mai) con il numero da toccare. Si segna "Ha confermato", "Non risponde"
  (resta in lista con il numero di tentativi) o "Disdice"; l'elenco si può copiare.
  Chi prenota con la tessera riceve un **promemoria il giorno prima** (dalle 10, si cambia dal pannello; 0 = mai)
  e dalla tessera può disdire o aggiungere la prenotazione a **Google Calendar** o al **calendario di iPhone** (file .ics, con avviso 2 ore prima).
  Le prenotazioni si cancellano dopo 12 mesi.
  Dal libro ogni telefono dello staff può attivare le **notifiche delle nuove richieste** e delle disdette online:
  toccandole si apre il libro sul giorno giusto. Smettono da sole se la persona viene disattivata, cambia PIN o esce dal bancone.
  Su iPhone il libro va prima aggiunto alla schermata Home (si installa come app "Prenotazioni").
- **Menù e giornate speciali**: dal pannello (scheda Menù) i proprietari creano più menù, con piatti divisi in sezioni,
  prezzi, un eventuale prezzo fisso e le foto, e scelgono in quali giorni della settimana e per quale servizio si vedono.
  Le **giornate speciali** (serata gnocco fritto, pranzo di Natale...) hanno titolo, foto, un menù speciale che quel giorno
  sostituisce gli altri e, se serve, coperti propri (anche per aprire una sera di solito chiusa). Con "Annuncia" arrivano come
  novità a chi le ha accettate: toccando la notifica si apre la prenotazione di quel giorno. I clienti vedono tutto su `/menu`,
  nel calendario delle prenotazioni (★) e nella tessera. Le foto sono rimpicciolite dal pannello e stanno nel database, quindi
  finiscono nel backup notturno.
- **Rispetto per i clienti**: il compleanno senza anno, le novità facoltative e disattivabili, e un pulsante
  per cancellare la tessera e tutti i dati.

## Pagine

| Indirizzo   | Per chi        | A cosa serve                                                        |
|-------------|----------------|---------------------------------------------------------------------|
| `/`         | clienti        | iscrizione                                                          |
| `/card`     | clienti        | 5 schermate da scorrere: 🔔 notifiche e omaggi · ☕ carta e QR · 🎁 premi e movimenti · 📅 prenotazioni · ⚙️ impostazioni |
| `/staff`    | bancone (PIN)  | scanner QR, importo pagato, riscatto premi e omaggi, annulla        |
| `/admin`    | proprietari    | statistiche, regole e premi, prenotazioni, menù e giornate speciali, movimenti, staff, novità, clienti |
| `/prenota`  | clienti        | calendario dei posti liberi, richiesta e disdetta di una prenotazione |
| `/menu`     | tutti          | menù del giorno per servizio, foto e giornate speciali              |
| `/libro`    | staff (PIN)    | libro delle prenotazioni: giorno per giorno, conferme, inserimento e modifiche |
| `/poster`   | proprietari    | poster A5 da stampare con il QR di iscrizione                       |
| `/recover`  | clienti        | recupero della tessera con email e password                         |
| `/privacy`  | tutti          | informativa (**bozza da completare**)                               |

## Dai timbri ai punti

Al primo avvio della nuova versione ogni timbro diventa 3 punti (10 timbri = un caffè = 30 punti),
e gli omaggi "tessera completa" non ancora usati restano validi. Avviene una volta sola.

## Avvio in locale

Serve Node 22.13 o più recente (usa il database SQLite integrato in Node).

```bash
npm install
```

```bash
npm run dev
```

Apri http://localhost:3000. In sviluppo i PIN sono `1234` (staff) e `9999` (admin).

## Messa online (kingwin)

Notifiche e fotocamera funzionano **solo in HTTPS**, quindi serve un dominio o sottodominio
con un record A verso `185.91.127.214`.

**La prima volta**, dal Mac nella cartella del repo (usa la chiave `~/.ssh/vikiland_deploy`):

```bash
deploy/kingwin.sh caffe.tuodominio.it
```

Lo script controlla il DNS, copia il codice in `/srv/apps/pellewallet`, crea il `.env`
(generando e mostrando i PIN), fa la build e aspetta che il sito risponda in HTTPS.
Se la nuova versione non parte entro 2 minuti, torna da sola alla precedente.

**Autodeploy**: ogni push su `master` lancia `.github/workflows/deploy.yml`, che fa un
controllo e poi esegue lo stesso script. Nel repo GitHub (Settings → Secrets and variables → Actions) servono:

- secret `DEPLOY_SSH_KEY`: la chiave privata dell'utente `deploy` (la stessa di Viking Island);
- variable `APP_DOMAIN`: il dominio (es. `caffe.tuodominio.it`).

Finché `APP_DOMAIN` non c'è, il deploy viene saltato. Per rilanciarlo a mano: Actions → deploy → Run workflow.

Il database (con le chiavi delle notifiche e dei QR) sta nel volume Docker `pellewallet_data`. Ogni notte alle 3
`/srv/platform/bin/backup.sh` lancia `deploy/backup.sh` e salva una copia coerente in
`/srv/backups/pellewallet-AAAA-MM-GG-HHMM.dump.gz` (14 giorni). Per ripristinare:

```bash
cd /srv/apps/pellewallet && docker compose stop pellewallet
gzip -dc /srv/backups/pellewallet-….dump.gz > /tmp/restore.db
docker run --rm -v pellewallet_data:/data -v /tmp/restore.db:/r.db alpine \
  sh -c 'rm -f /data/pellewallet.db-wal /data/pellewallet.db-shm && cp /r.db /data/pellewallet.db && chown 1000:1000 /data/pellewallet.db'
docker compose start pellewallet && rm /tmp/restore.db
```

## Lingue

Tutte le pagine, i messaggi d'errore, le notifiche, il file del calendario e il manuale sono in italiano,
inglese, spagnolo, francese, tedesco, olandese, russo e serbo (alfabeto latino). La lingua si sceglie dal menu
con la bandierina; all'inizio si usa quella del telefono. Le notifiche arrivano nella lingua di ogni cliente
e di ogni telefono dello staff.

- Le frasi italiane del codice sono le chiavi: `t('Prenota un tavolo')`. I dizionari sono in `public/i18n/<lingua>.json`.
- Le frasi scritte nell'HTML si traducono da sole (`public/i18n-core.js`).
- Menù (titolo, descrizione, piatti, sezioni) e giornate speciali si traducono dal pannello con le bandierine
  «Testi in»: le traduzioni stanno nella colonna `translations` (JSON per lingua) e dove mancano vale l'italiano.
- Le novità restano come sono scritte. Si traducono da sole solo i nomi di partenza, se non li cambiate
  (Pranzo, Cena, i premi, le sezioni del menù).
- Il manuale tradotto è in `docs/MANUALE.<lingua>.md`.
- Dopo aver cambiato o aggiunto frasi, `node scripts/i18n.mjs` elenca cosa manca o non torna in ogni dizionario.
  Con `--prune` toglie le frasi che il codice non usa più.

## Note

- **Sicurezza**: il QR della tessera è firmato e vale 90 secondi (la pagina lo rinnova ogni 30), quindi uno
  screenshot passato a un amico non funziona più al bancone. Il codice scritto a mano funziona sempre, ma il
  bancone vede un avviso di controllare la persona. I PIN hanno un limite di 6 errori per IP ogni 15 minuti e di
  20 l'ora in totale; cambiare un PIN nel `.env` chiude tutte le sessioni aperte con quel ruolo e con l'altro.
- **Password facoltativa**: chi la imposta (all'iscrizione o dalla tessera) ritrova la tessera su `/recover`.
  Le password sono salvate con scrypt. Se la dimentica, il pannello admin copia il link della tessera come prima.

- **iPhone**: le notifiche web funzionano da iOS 16.4 in poi e solo se la tessera è stata
  aggiunta alla schermata Home. La pagina lo spiega al cliente.
- **Cambio telefono**: dal pannello admin si cerca il cliente e si copia il link della sua
  tessera da mandargli su WhatsApp.
- **Furbetti**: chiunque può iscriversi più volte per avere più caffè di benvenuto. Il barista vede
  “Cliente dal…” e il caffè di benvenuto, quindi se ne accorge facilmente.
- **Google/Apple Wallet**: un vero pass Wallet richiede un account issuer Google (gratuito, con
  approvazione) e uno sviluppatore Apple (99 $/anno). È un'aggiunta possibile in futuro sopra questa base.
