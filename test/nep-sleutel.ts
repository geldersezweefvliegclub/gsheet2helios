import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

// Sleutel voor de tests, met de controle van de verklaring zoals Helios.js die bij Login/Systeem doet
export function maakTestSleutel(inlognaam = 'koppeling') {
  const map = mkdtempSync(path.join(tmpdir(), 'helios-sleutel-'));
  const schrijf = (naam: string) => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pad = path.join(map, naam);
    writeFileSync(pad, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    return { pad, publicKey };
  };
  const { pad, publicKey } = schrijf('goed.pem');
  const kid = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
  const gebruikt = new Set<string>();

  return {
    pad,                                // HELIOS_SLEUTEL_PATH
    anderPad: schrijf('anders.pem').pad,   // een sleutel die Helios.js niet kent
    // is dit de body van een geldige, nog niet gebruikte verklaring?
    geldig(body: string): boolean {
      const [kop, inhoud, handtekening] = String(JSON.parse(body).Verklaring).split('.');
      const lees = (deel: string) => JSON.parse(Buffer.from(deel, 'base64url').toString());
      const { alg, kid: ontvangenKid } = lees(kop);
      const { iss, sub, aud, iat, exp, jti } = lees(inhoud);
      const goed = alg === 'EdDSA' && ontvangenKid === kid && iss === inlognaam && sub === inlognaam && aud === 'helios' &&
        Math.abs(iat - Date.now() / 1000) < 5 && exp - iat <= 60 && !!jti && !gebruikt.has(jti) &&
        verify(null, Buffer.from(`${kop}.${inhoud}`), publicKey, Buffer.from(handtekening, 'base64url'));
      gebruikt.add(jti);
      return goed;
    },
    opruimen: () => rmSync(map, { recursive: true, force: true }),
  };
}
