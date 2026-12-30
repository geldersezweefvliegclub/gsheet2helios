# gsheet2helios

Achtergronddienst (NestJS) die de antwoorden op Google Formulieren verwerkt in Helios.js. Slaagt een lid voor een toets, dan
staat het vinkje kort daarna op zijn progressiekaart.

De volledige beschrijving staat in de [handleiding van Helios.js, 10.6](https://geldersezweefvliegclub.github.io/Helios.js/570-gsheet.html).

## Wat doet gsheet2helios

Standaard iedere 15 minuten, per regel in de Google Sheet die nog geen status heeft:

1. Het lid opzoeken in Helios.js op het e-mailadres uit de sheet. Dat moet gelijk zijn aan `EMAIL` of aan het Gmail adres
   (`GMAIL` + `@` + `GOOGLE_DOMEIN`) van precies één lid. Hoofdletters tellen niet mee.
2. Is er een minimale score ingesteld, dan controleren of die gehaald is.
3. De competentie (het vinkje) op de progressiekaart zetten.
4. Het lid een e-mail sturen en de uitkomst in de statuskolom van de sheet schrijven.

## Beginnen: de ontwikkelomgeving

**Nodig:** Git, Node.js 24 en een werkende Helios.js op je eigen computer, met de database en de MQTT broker in Docker. Hoe je
die opzet staat in de handleiding: [ontwikkelomgeving (3)](https://geldersezweefvliegclub.github.io/Helios.js/030-ontwikkelen.html) en [Helios.js starten (5)](https://geldersezweefvliegclub.github.io/Helios.js/050-starten.html).

1. **Haal de code op en installeer:**

   ```bash
   git clone https://github.com/geldersezweefvliegclub/gsheet2helios.git
   cd gsheet2helios
   npm install
   ```
2. **Maak een account voor de koppeling** in je eigen Helios: een lid met de inlognaam `gsheet2helios` en het lidtype
   *Systeem account*. Een wachtwoord is niet nodig.
3. **Maak een sleutel.** Lokaal draait Helios.js niet in Docker, dus voer dit uit in de map van **Helios.js**:

   ```bash
   (umask 077; npm run -s sleutel -- maak gsheet2helios "mijn computer" > ../gsheet2helios/helios-sleutel.pem)
   ```

   De `-s` is nodig, anders komt er ook tekst van npm in het bestand. Gebruik op Windows Git Bash, want PowerShell kan het
   bestand in een andere tekencodering opslaan.
4. **Maak de instellingen.** Kopieer `.env.example` naar `.env` en pas minimaal dit aan:

   ```ini
   HELIOS_URL=http://localhost:3000/
   HELIOS_USERNAME=gsheet2helios
   HELIOS_SLEUTEL_PATH=./helios-sleutel.pem
   MQTT_BROKER_URL=mqtt://localhost:1883
   GOOGLE_ADMIN_EMAIL=admin@example.org
   GOOGLE_SHEETS_CONFIG=./sheets.json
   GOOGLE_CREDENTIALS_PATH=./google-sa.json
   PORT=3013
   ```

   Helios.js gebruikt zelf poort 3000. Geef de koppeling daarom een andere poort, hier 3013.
5. **Google service account** (voor het lezen en bijwerken van de sheets en het versturen van e-mail): zet de JSON sleutel op de plek van
   `GOOGLE_CREDENTIALS_PATH`. Die krijg je van de beheerder van Google Workspace.
6. Kopieer `sheets.json.example` naar `sheets.json` en vul de sheets in.
7. **Start de applicatie.** Die herstart vanzelf na een wijziging in de code:

   ```bash
   npm run start:dev
   ```
8. **Controleer.** In het logbestand staat `Ingelogd bij Helios` (met `LOGGER_FILE_DIR` en `LOGGER_FILE_LEVEL=verbose`), en
   [http://localhost:3013/Health](http://localhost:3013/Health) geeft HTTP 200. Lukt het inloggen niet, dan is dat 503 en staat de
   reden in de log van Helios.js.

> **Let op.** `NODE_ENV=development` houdt alleen de e-mail tegen. De statuskolom in de sheet wordt **wel** ingevuld, en een regel met een
> status wordt daarna overgeslagen. Gebruik bij het ontwikkelen dus een kopie van de sheet in `sheets.json`.

Testen en bouwen:

```bash
npm test
npm run build
```

## Inloggen met een sleutel

gsheet2helios logt bij Helios.js in met een **privésleutel**, niet met een wachtwoord (`private_key_jwt`, zie de
[handleiding, 10.0](https://geldersezweefvliegclub.github.io/Helios.js/345-koppelingen-sleutel.html)).

- **Hoe het werkt.** De koppeling ondertekent met zijn privésleutel een verklaring die een minuut geldig is. Helios.js
  controleert die met de publieke sleutel en geeft een access token van 15 minuten. Iedere 10 minuten, en na een 401, logt de
  koppeling opnieuw in.
- **Waarom.** De sleutel zelf gaat nooit over het netwerk en Helios.js bewaart alleen de publieke helft. Een gelekte sleutel
  trek je in zonder dat de andere koppelingen er last van hebben.
- **Eén sleutel per koppeling.** De sleutel hoort bij het account in `HELIOS_USERNAME`, met het lidtype *Systeem account*.
  Gebruik per omgeving (ontwikkeling, test, productie) een andere sleutel.

**Maken**, op de server van Helios.js. De container heet hier `helios`, in het compose voorbeeld van de handleiding `dev-helios`:

```bash
(umask 077; docker exec helios sleutel maak gsheet2helios "omschrijving" > helios-sleutel.pem)
```

Helios.js toont de privésleutel één keer en bewaart hem niet. Door `>` komt hij in een bestand op de server, niet in de
container. Zet de plek van dat bestand in `HELIOS_SLEUTEL_PATH`.

**Bekijken, vervangen en intrekken:**

```bash
docker exec helios sleutel lijst                       # eerst de ingetrokken, daarna de actieve sleutels
docker exec helios sleutel intrekken <kenmerk>         # werkt direct
docker exec helios sleutel opruimen                    # alle ingetrokken sleutels definitief verwijderen
```

Een account mag twee actieve sleutels hebben, zodat je kunt vervangen zonder onderbreking: maak een nieuwe, zet die op de plek
van de oude en trek daarna de oude in.

> Zet de privésleutel nooit in git, in een image, in een e-mail of in een chat. `*.pem` staat in `.gitignore` en `.dockerignore`.

## Docker

De image `gezc/gsheet2helios:latest` staat op Docker Hub en wordt bij iedere push gebouwd. Voorbeeld van een `docker-compose.yml`:

```yaml
services:
  gsheet2helios:
    image: gezc/gsheet2helios:latest
    container_name: gsheet2helios
    restart: unless-stopped
    env_file: .env                 # de overige instellingen, zie .env.example
    environment:
      HELIOS_URL: "http://helios:3000/"
      HELIOS_USERNAME: "gsheet2helios"
      HELIOS_SLEUTEL_PATH: "/data/helios-sleutel.pem"
      GOOGLE_CREDENTIALS_PATH: "/data/google-sa.json"
      GOOGLE_SHEETS_CONFIG: "/data/sheets.json"
      MQTT_BROKER_URL: "mqtt://mosquitto:1883"
      INSTANCE: "Productie"
      MAIL_LOG_DIR: "/data/mail-log"
    volumes:
      - ./helios-sleutel.pem:/data/helios-sleutel.pem:ro
      - ./google-sa.json:/data/google-sa.json:ro
      - ./sheets.json:/data/sheets.json:ro
      - ./mail-log:/data/mail-log
    networks: [backend]

networks:
  backend:                         # hierin draaien Helios.js en de MQTT broker
    external: true
```

- **Eerst de bestanden, dan starten.** Maak `helios-sleutel.pem`, `google-sa.json`, `sheets.json` en `.env` voordat je
  de container start. Bestaat een bestand niet, dan maakt Docker op die plek een lege map en werkt de koppeling niet. Hoe je dat
  herstelt staat in de [handleiding, 10.0.8](https://geldersezweefvliegclub.github.io/Helios.js/345-koppelingen-sleutel.html#overstappen).
- **Instellingen.** Begin op de server met een nieuwe kopie van `.env.example`, niet met de `.env` van je eigen computer.
- **E-mail.** In `.env.example` staat `NODE_ENV=development`: mail wordt dan niet verstuurd maar opgeslagen in `mail-log`. Zet voor
  productie `NODE_ENV=production`.
- **Namen.** `helios`, `mosquitto` en de netwerken zijn voorbeelden: gebruik de namen van je eigen installatie.
- **Controle.** `docker ps` toont `healthy` zodra de koppeling is ingelogd.

```bash
docker compose up -d
docker logs -f gsheet2helios
```

Een cron job met de hand starten:

```bash
docker exec gsheet2helios cron list
docker exec gsheet2helios cron run sheets
```

Een compleet voorbeeld met de database, Helios.js en alle koppelingen staat in de
[handleiding, 2.5](https://geldersezweefvliegclub.github.io/Helios.js/020-beginnen.html#compose). Zelf een image bouwen: `docker build -t gsheet2helios .`

## Vereisten

- Google Cloud project met de **Sheets API** en **Gmail API** ingeschakeld.
- Een **service account** met domain-wide delegation, dat namens `GOOGLE_ADMIN_EMAIL` werkt.
- Een lokaal account in Helios.js voor deze koppeling, met het lidtype **Systeem account** en geen extra rol: de
  controles op de gegevens in Helios.js beperken een systeem account niet. De endpoints (`Leden.GetObjects`,
  `Progressie.GetObjects`, `Progressie.AddObject`) staan in de permissietabel voor het lidtype Systeem account
  (Helios.js migratie `20261210120000_systeem_account`); een systeem account heeft de rol Iedereen niet. Helios.js zet het account als instructeur
  (`INSTRUCTEUR_ID`) op de progressie die de koppeling toevoegt.

## Configuratie

Alle instellingen staan in `.env` (zie `.env.example`); kopieer `.env.example` naar `.env` en vul de waarden in.

| Variabele | Betekenis |
|-----------|-----------|
| `HELIOS_URL` | url van de Helios.js api, bijv. `https://helios.example.org/api/` |
| `HELIOS_USERNAME` | inlognaam van het Helios.js account van deze koppeling |
| `HELIOS_SLEUTEL_PATH` | bestand met de privésleutel (PEM) van dat account |
| `GOOGLE_CREDENTIALS_PATH` | pad naar de JSON sleutel van het Google service account |
| `GOOGLE_ADMIN_EMAIL` | account waarnamens gelezen en gemaild wordt |
| `GOOGLE_DOMEIN` | domein van het Gmail adres van een lid, standaard het domein van `GOOGLE_ADMIN_EMAIL` |
| `GOOGLE_PROJECT_ID` | Google project |
| `GOOGLE_SHEETS_CONFIG` | pad naar de lijst met sheets (zie `sheets.json.example`) |
| `NODE_ENV` | alleen met `production` (of `productie`) wordt er e-mail verstuurd, de Docker image zet dit zelf; anders wordt de mail opgeslagen in `MAIL_LOG_DIR` |
| `MAIL_LOG_DIR` | map waarin een niet verstuurde mail als HTML bestand komt, standaard `./mail-log/`; wordt zo nodig aangemaakt |
| `CRON_TRIGGER`, `CRON_TIMEZONE` | wanneer de sheets verwerkt worden, standaard `*/15 6-23 * 1-10 *` en `Europe/Amsterdam` |
| `LOGGER_LEVEL`, `LOGGER_SERVER_URL`, `LOGGER_API_KEY` | logging (optioneel naar Seq); de console en Seq krijgen nooit meer dan `info`, `verbose` en `debug` gaan alleen naar het logbestand |
| `LOGGER_FILE_DIR` | map voor het logbestand `gsheet2helios.log` (maximaal 2 bestanden van 10 MB), wordt zo nodig aangemaakt; niet gezet = geen logbestand |
| `LOGGER_FILE_LEVEL` | niveau van het logbestand, standaard `LOGGER_LEVEL` |
| `INSTANCE` | naam van deze installatie, in de log en de heartbeat (standaard `Local`) |
| `MQTT_BROKER_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` | MQTT broker, alleen voor de heartbeat; zonder url geen heartbeat |
| `PORT` | poort van `GET /Health`, standaard `3000`; `0` = uit |

`helios.account.json` / `HELIOS_CREDENTIAL_FILE` wordt niet meer gebruikt.

## Heartbeat en health

Met `MQTT_BROKER_URL` verstuurt gsheet2helios een heartbeat op `gezc/heartbeat/gsheet2helios/<INSTANCE>` (retained, met
Last Will): na het opstarten, iedere minuut en bij iedere ERROR in de log (`src/mqtt`, Helios handleiding 7.6). Het
abonneert niet op berichten van Helios.js. `GET /Health` op `PORT` geeft het laatste heartbeat bericht: HTTP 200
als `STATUS_GOED`, anders 503, ook zonder MQTT (`health.server.ts`, handleiding 7.8). De Docker image gebruikt het als
`HEALTHCHECK`.

## Cron jobs met de hand starten

```bash
docker exec gsheet2helios cron list                               # alle jobs
docker exec gsheet2helios cron run sheets
```

Lokaal, terwijl de applicatie draait: `npm run cron -- list`. Het gaat via een Unix socket in de container, zonder poort (`src/cron`). Een nieuwe job: gebruik `@Cronjob` in plaats van `@Cron` en zet hem in de handleiding (4.7).

Tot december 2026 heette het image `vinkjeslijst`.
