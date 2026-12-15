# 👑 SiegeVille — Clash Royale Stats Tracker

Web app per tracciare statistiche, mazzi, battaglie e clan di qualsiasi giocatore di **Clash Royale** tramite Player Tag, con login Discord, recensioni clienti e profili giocatore verificati.

Sito live: [siegeville.eu](https://siegeville.eu)

---

## ✨ Funzionalità

- 🔍 **Ricerca per Player Tag** (es. `#2PP`) con statistiche, mazzo attuale, collezione carte e ultime battaglie
- 🏰 **Pagina clan** con roster completo
- 🏆 **Classifiche globali** (Path of Legends e clan)
- 🃏 **Mazzi live** (`decks.js`): mazzi dei top 50 del Percorso delle Leggende e mazzi meta calcolati dalle loro battaglie reali, aggiornati ogni 30 minuti
- 📈 **Forma e storico del giocatore**: ultime 25 battaglie, win rate, mazzo più usato, carte che lo battono, grafico trofei (snapshot orari in `player_snapshots`)
- ⚔️ **Confronto** `/compare/TAG1/TAG2` condivisibile
- 📡 **Live scout** (`/live`): durante il caricamento della partita scrivi nome e clan dell'avversario; il sito cerca i clan con quel nome (l'API lo permette), trova il giocatore tra i membri e mostra il suo mazzo attuale, forma, cosa lo batte e, se hai impostato "Sono io", probabilità di vittoria e piano di gioco (`/api/scout`, `/api/scout/:tag`)
- 🖥️ **Modalità automatica da PC** (pagina Live): "Collega la finestra del gioco" usa la condivisione schermo del browser (Chrome/Edge) sulla finestra di Clash Royale; ogni 1,5 s il testo dell'angolo in alto a sinistra viene letto nel browser con Tesseract.js (`public/vendor/ocr`, nessuna immagine inviata) e il server abbina nome e clan anche con errori di lettura (`POST /api/scout/screen`)
- 🔎 **Ricerca per nome** (`insights.js`): l'API cerca solo per tag, quindi il sito salva nome → tag di ogni giocatore che incontra (ricerche, battle log, top player e i loro avversari, membri dei clan) in `player_names`
- 🎯 **La tua sfida**: con il tuo account salvato (★ o "Sono io"), sul profilo di un altro giocatore vedi la probabilità di vittoria, le sue carte migliori contro di te, le tue carte chiave, il piano di gioco e cosa lo batte ultimamente. I dati carta-contro-carta vengono da tutte le partite 1v1 che il sito vede (`card_pairs`, `card_stats`, `seen_battles`); ogni 30 minuti si leggono anche i battle log di 60 avversari dei top player
- ★ **Preferiti e ricerche recenti** salvati sul dispositivo
- 🌍 **Lingue**: inglese di default + italiano, russo e cinese dal selettore lingua (`public/i18n.js`, dizionari in `public/i18n/`); pagine `/it`, `/ru`, `/zh` con hreflang per Google
- 🔐 **Login con Discord** (OAuth2) con sessione in cookie HttpOnly
- ⭐ **Recensioni** pubblicabili solo da utenti con il ruolo cliente sul server Discord (testo facoltativo: bastano le stelle)
- 🛡️ **Pagina admin** (`/admin`) riservata agli ID Discord in `ADMIN_DISCORD_IDS`: utenti online, visite, IP e nazione, tempo sul sito, click, sezioni viste, ricerche, profili riscattati, gestione recensioni e profili
- 📊 **Analytics first-party** (`analytics.js`): partono solo se il visitatore accetta il banner cookie (c'è anche Rifiuta). Raccolgono IP, città/regione e provider, modello del telefono, sistema e browser con versioni, schermo, scheda grafica, RAM/core, fuso orario, lingue, impronta del dispositivo (riconosce lo stesso dispositivo su IP diversi), provenienza e campagne UTM, scroll, tempo di caricamento, pagina di uscita e utente Discord se loggato. Dati conservati 90 giorni, dichiarati in Privacy e Termini
- 🤖 **Verifica Cloudflare Turnstile** all'apertura del sito (attiva solo se sono impostate le chiavi)
- ✅ **Profili verificati**: il giocatore dimostra di possedere l'account (entrando nel clan ufficiale o equipaggiando una carta richiesta) e può aggiungere bio e social

### 🟨 Brawl Stars tracker (`/brawl`)

Sezione separata da Clash Royale: codice in `brawl/api.js` (backend, rotte `/api/brawl/*`) e `public/brawl/` (pagine), chiave propria `BRAWL_API_KEY`, cache e salvataggi locali separati (`sv_bs_*`).

- **Profilo giocatore** `/brawl/player/TAG`: trofei, record, vittorie 3v3/solo/duo, brawler con potenza, trofei, gadget/abilità stellari/accessori, ultime battaglie con squadre e MVP, forma recente
- **Club** `/brawl/club/TAG`: membri, ruoli, trofei, requisiti
- **Classifiche** `/brawl/rankings`: giocatori, club e per brawler, mondiali o per paese
- **Meta** `/brawl/meta`: percentuali di vittoria dei brawler dalle partite dei top 120 giocatori (aggiornate ogni 30 minuti), per modalità, con fasce S/A/B/C, e i brawler migliori sulle mappe in rotazione
- Immagini di brawler, icone, modalità e mappe da Brawlify (`/api/brawl/assets`)

### 🎯 Rainbow Six Siege tracker (`/r6`)

Sezione separata: `r6/api.js` (rotte `/api/r6/*`) e `public/r6/`. Ubisoft non ha un'API pubblica: il server accede con un **account Ubisoft dedicato** (`UBI_EMAIL`, `UBI_PASSWORD`, senza verifica in due passaggi) e legge gli stessi servizi del gioco (endpoint come la libreria open source *siegeapi*). La sessione viene riusata (un login ogni ~2,5 ore) e in caso di errore il login si ferma per 2 minuti per non far bloccare l'account.

- Ricerca per nome su PC, PlayStation o Xbox → `/r6/PIATTAFORMA/NOME`
- Livello, ore di gioco, rank classificata (punti, migliore della stagione, posizione), K/D, vittorie/sconfitte, abbandoni; Standard, Partita veloce, Evento
- Operatori della stagione (attaccanti/difensori): round, % vittorie, K/D, headshot
- **Relay Cloudflare** (`r6/cloudflare-worker.js`): gli IP condivisi di Render vengono limitati da Ubisoft (errore 429 code 1101), quindi con `UBI_PROXY_URL` + `UBI_PROXY_SECRET` tutte le chiamate Ubisoft passano da un Worker Cloudflare. Con il relay attivo `TRN_API_KEY` viene ignorata

---

## 🧱 Stack

- **Backend:** Node.js + Express (`server.js`)
- **Database:** MongoDB Atlas (recensioni, profili verificati, sessioni). Senza `MONGODB_URI` usa file JSON locali (solo per sviluppo)
- **Frontend:** HTML/CSS/JavaScript vanilla in `public/`
- **API:** [Supercell Clash Royale API](https://developer.clashroyale.com/)

---

## 💻 Avvio in locale

1. Installa le dipendenze:
   ```bash
   npm install
   ```
2. Copia `.env.example` in `.env` e compila i valori (almeno `CLASH_ROYALE_API_KEY`).
3. Avvia:
   ```bash
   npm start        # oppure: npm run dev (riavvio automatico)
   ```
4. Apri [http://localhost:3000](http://localhost:3000).

> La chiave Supercell è legata a un indirizzo IP: per lo sviluppo locale crea una chiave con il tuo IP pubblico.

---

## 🔑 Variabili d'ambiente

| Variabile | Obbligatoria | Descrizione |
|---|---|---|
| `CLASH_ROYALE_API_KEY` | Sì | Chiave dal Supercell Developer Portal |
| `UBI_EMAIL` / `UBI_PASSWORD` | Per /r6 | Account Ubisoft dedicato (mai il principale), senza 2FA |
| `BRAWL_API_KEY` | Per /brawl | Chiave da developer.brawlstars.com (stessi IP del server della chiave Clash Royale) |
| `MONGODB_URI` | No | Connection string MongoDB Atlas (default in `server.js`) |
| `DISCORD_CLIENT_SECRET` | Per il login | Secret dell'app Discord |
| `DISCORD_CLIENT_ID` | No | ID app Discord (ha un default) |
| `DISCORD_GUILD_ID` | No | Server Discord per il controllo del ruolo |
| `DISCORD_ROLE_IDS` | No | ID dei ruoli cliente, separati da virgola |
| `DISCORD_REDIRECT_URI` | No | URL di callback OAuth (default: produzione) |
| `TURNSTILE_SITE_KEY` | No | Site key Cloudflare Turnstile (vuota = verifica disattivata) |
| `TURNSTILE_SECRET_KEY` | No | Secret key Cloudflare Turnstile |
| `ADMIN_DISCORD_IDS` | No | ID Discord admin separati da virgola (default: quelli in `server.js`) |
| `PORT` | No | Porta del server (default `3000`) |

---

## 📝 Note

- `netlify/functions/player.js` è una versione ridotta (solo profilo giocatore) per hosting serverless: login, recensioni e verifica richiedono il server Express.
- Le API hanno un rate limit per IP per proteggere la chiave Supercell.

---

## 🗺️ MAPPA SIEGEVILLE (Regole e Guida di Sviluppo)

- **`server.js`**: server Express 5, rotte pagine + API Clash Royale. **No regex nelle rotte** (evitare sintassi tipo `:lang(it|ru)` per compatibilità con il router di Express 5).
- **`brawl/api.js` + `public/brawl/`**: tracker Brawl Stars (modulo separato, chiave `BRAWL_API_KEY`).
- **`r6/api.js` + `public/r6/`**: tracker Rainbow Six (login Ubisoft con `UBI_EMAIL`/`UBI_PASSWORD`; **non fare login ripetuti**, la sessione è riusata apposta per evitare blocchi Ubisoft).
- **`insights.js`**: ricerca per nome + "La tua sfida" (probabilità di vittoria e calcolo matchup).
- **`analytics.js` + `public/admin.html`**: statistiche visitatori first-party (attive solo dopo il consenso al banner cookie).
- **`public/live.html`**: Live scout, solo PC, modalità automatica solo con login Discord attivo.
- **Traduzioni**: `public/i18n/{it,ru,zh}.js`. La chiave del dizionario è il **testo inglese esatto**. Il sito si scrive sempre in inglese nel codice sorgente. Dopo modifiche ai dizionari, **alza sempre `VERSION` in `public/i18n.js`** e il parametro `?v=` negli HTML.
- **Cache-Busting**: Dopo ogni modifica a file CSS o JS, **alza sempre la query string `?v=`** nei tag `<link>` e `<script>` degli HTML interessati per bypassare la cache di Cloudflare e dei browser.
- **Sicurezza credenziali**: **Non committare mai password, token o chiavi segrete nel codice**. Tutte le credenziali devono risiedere esclusivamente nelle Environment Variables di Render.
