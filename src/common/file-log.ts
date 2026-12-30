import * as fs from 'fs';
import * as winston from 'winston';

// Lokale tijd van de dag met milliseconden, geen datum - bijv. "14:23:05.123"
function lokaleTijdMetMs(): string {
  const nu = new Date();
  const pad = (n: number, lengte = 2) => String(n).padStart(lengte, '0');
  return `${pad(nu.getHours())}:${pad(nu.getMinutes())}:${pad(nu.getSeconds())}.${pad(nu.getMilliseconds(), 3)}`;
}

// Loggen naar een bestand is opt-in, gelijk aan Helios.js. Geeft een lege lijst terug als LOGGER_FILE_DIR niet gezet is
// of de directory niet te gebruiken is; de applicatie start dan gewoon zonder logbestand.
//
// Environment variabelen:
//   LOGGER_FILE_DIR     directory voor het logbestand, wordt zo nodig aangemaakt; zonder waarde geen logbestand
//   LOGGER_FILE_LEVEL   niveau van het logbestand (default LOGGER_LEVEL, anders info)
export function maakFileTransports(bestandsnaam: string): winston.transport[] {
  const dir = process.env.LOGGER_FILE_DIR;
  if (!dir) {
    const niveau = process.env.LOGGER_FILE_LEVEL ?? '';
    if (['verbose', 'debug'].includes(niveau)) {
      console.warn(`LOGGER_FILE_LEVEL is ${niveau}, maar LOGGER_FILE_DIR is niet gezet: er is geen logbestand en ${niveau} meldingen gaan verloren`);
    }
    return [];
  }

  try {
    fs.mkdirSync(dir, { recursive: true });
    return [new winston.transports.File({
      level: process.env.LOGGER_FILE_LEVEL || process.env.LOGGER_LEVEL || 'info',
      dirname: dir,
      filename: bestandsnaam,
      // alleen "<lokale tijd met ms>;<message>", zonder het niveau en de metadata
      format: winston.format.printf((info) => `${lokaleTijdMetMs()};${info.message}`),
      maxsize: 10 * 1024 * 1024,   // 10 MB per bestand
      maxFiles: 2,                 // actief bestand + 1 vorige, nooit meer dan 2 bestanden
      tailable: true,              // het actieve bestand houdt altijd dezelfde naam, het vorige krijgt een 1 achter de naam
    })];
  } catch (err) {
    console.error(`Kon logdirectory ${dir} niet gebruiken, er wordt niet naar een bestand gelogd: ${(err as Error).message}`);
    return [];
  }
}

// Niveau voor Seq: LOGGER_LEVEL, maar nooit meer dan info. Verbose en debug gaan alleen naar het logbestand
export function seqNiveau(): string {
  const niveau = process.env.LOGGER_LEVEL || 'info';
  return ['error', 'warn'].includes(niveau) ? niveau : 'info';
}
