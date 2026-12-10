// Lees .env in vóórdat de andere modules geladen worden. @Cron(...) in VerwerkScheduler leest CRON_TRIGGER en
// CRON_TIMEZONE uit process.env op het moment dat de module geladen wordt, dus vóórdat ConfigModule het .env bestand
// inleest. Echte environment variabelen (bijv. docker compose env_file) gaan voor: loadEnvFile overschrijft ze niet.
// Zonder .env bestand (in de container) gebeurt er niets.
import * as fs from 'node:fs';

const ENV_BESTAND = '.env';

if (fs.existsSync(ENV_BESTAND)) {
  process.loadEnvFile(ENV_BESTAND);
}
