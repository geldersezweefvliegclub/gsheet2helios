import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

// Alleen in productie (NODE_ENV=production of productie) wordt er e-mail verstuurd. In iedere andere omgeving, ook als
// NODE_ENV ontbreekt, wordt de mail opgeslagen als HTML bestand in MAIL_LOG_DIR
export function isProductie(): boolean {
  return ['production', 'productie'].includes((process.env.NODE_ENV ?? '').trim().toLowerCase());
}

const mailMap = () => path.resolve(process.env.MAIL_LOG_DIR || './mail-log/');

// regel voor de log bij het opstarten, zodat een vergeten NODE_ENV in productie opvalt
export function omgevingMelding(): string {
  return `NODE_ENV=${process.env.NODE_ENV ?? ''}: e-mail wordt ${isProductie() ? 'verstuurd' : `NIET verstuurd, maar opgeslagen in ${mailMap()}`}`;
}

/*
 Slaat een mail die niet verstuurd wordt op als HTML bestand, om hem in de browser te bekijken. De map wordt zo nodig
 aangemaakt. Het bestand is voor iedereen alleen-lezen. Geeft de logregel: de file:// url (in de console van WebStorm een link) en de mail zonder de inhoud.
*/
export function bewaarMail<T extends { html: string }>({ html, ...mail }: T): { message: string; mail: Omit<T, 'html'> } {
  let message: string;
  try {
    const map = mailMap();
    // chmod omdat de umask rechten kan weghalen; een map die al bestond laten we zoals hij is
    if (fs.mkdirSync(map, { recursive: true })) fs.chmodSync(map, 0o755);
    const tijd = new Date().toISOString().replace(/[:.]/g, '-');
    const bestand = path.join(map, `${tijd}-${randomUUID().slice(0, 8)}.html`);
    // de BOM laat de browser het bestand als UTF-8 lezen, ook als de template geen charset heeft
    fs.writeFileSync(bestand, `\ufeff${html}`, { mode: 0o444 });
    fs.chmodSync(bestand, 0o444);
    message = `E-mail niet verstuurd (geen productie), opgeslagen als ${pathToFileURL(bestand).href}`;
  } catch (error: any) {
    message = `E-mail niet verstuurd (geen productie) en niet opgeslagen: ${error?.message ?? error}`;
  }
  return { message, mail };
}
