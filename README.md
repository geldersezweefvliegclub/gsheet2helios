# gsheet2helios

NestJS achtergronddienst die periodiek Google Sheets (formulierreacties) leest, per regel het lid opzoekt in
Helios.js, de competentie (vinkje) in de progressiekaart zet en het lid een e-mail stuurt.

Het lid wordt gevonden op het e-mailadres uit de sheet: dat moet gelijk zijn aan `EMAIL` of aan het Gmail adres
(`GMAIL` + `@` + `GOOGLE_DOMEIN`) van precies één lid. Hoofdletters tellen niet mee.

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
| `LOGGER_LEVEL`, `LOGGER_SERVER_URL`, `LOGGER_API_KEY` | logging (optioneel naar Seq) |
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

## Inloggen bij Helios.js

gsheet2helios logt bij Helios.js in met een privésleutel, niet met een wachtwoord: het ondertekent een verklaring van een minuut
en krijgt daarvoor een access token van 15 minuten (`Login/Systeem`). Iedere 10 minuten wordt opnieuw ingelogd. Krijgt een
aanroep toch een 401, dan wordt opnieuw ingelogd en de aanroep één keer herhaald.

De sleutel maak je op de server van Helios.js (handleiding 10.0): `docker exec helios sleutel maak <inlognaam> >
helios-sleutel.pem`. Zet de plek van het bestand in `HELIOS_SLEUTEL_PATH`; het hoort niet in git.

## Installatie

```bash
npm install
```

## Lokaal starten

```bash
npm run start:dev
```

## Bouwen, testen en starten

```bash
npm run build
npm test        # sessie-afhandeling en verwerking van een sheet tegen een nep Helios.js api en een nep Google
npm start
```

## Docker

Iedere push bouwt het image `<DOCKERHUB_USERNAME>/gsheet2helios:latest` (linux/amd64 en linux/arm64,
zie `.github/workflows/docker-publish.yml`). Tot december 2026 heette het image `vinkjeslijst`.

Het image bevat geen configuratie of geheimen (zie `.dockerignore`). Geef de environment variabelen mee
(bijv. `--env-file .env`) en koppel de Google sleutel en de sheets configuratie als volume op de paden van
`GOOGLE_CREDENTIALS_PATH` en `GOOGLE_SHEETS_CONFIG`.

## Cron jobs met de hand starten

```bash
docker exec gsheet2helios cron list                               # alle jobs
docker exec gsheet2helios cron run sheets
```

Lokaal, terwijl de applicatie draait: `npm run cron -- list`. Het gaat via een Unix socket in de container, zonder poort (`src/cron`). Een nieuwe job: gebruik `@Cronjob` in plaats van `@Cron` en zet hem in de handleiding (4.7).
