import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const GELDIG_SEC = 60;   // Helios.js weigert een verklaring die langer geldig is

// Inloggen bij Helios.js zonder wachtwoord (POST Login/Systeem): een verklaring (JWT, EdDSA) die met de privésleutel van
// deze koppeling ondertekend is. Helios.js kent alleen de publieke sleutel. Een verklaring is één minuut geldig en
// eenmalig, maak er dus voor iedere login een nieuwe. Het bestand wordt iedere keer gelezen: een nieuwe sleutel werkt
// zonder herstart. Tegenhanger in Helios.js: src/modules/login/systeem-sleutel.ts
export function maakVerklaring(inlognaam: string, sleutelBestand: string): string {
    const sleutel = createPrivateKey(readFileSync(sleutelBestand));
    if (sleutel.asymmetricKeyType !== 'ed25519') {
        throw new Error(`${sleutelBestand} is geen Ed25519 privésleutel`);
    }
    // kenmerk van de sleutel: sha256 van de publieke sleutel, daarmee vindt Helios.js de juiste publieke sleutel
    const kid = createHash('sha256').update(createPublicKey(sleutel).export({ type: 'spki', format: 'der' })).digest('hex');
    const nu = Math.floor(Date.now() / 1000);
    const deel = (inhoud: object) => Buffer.from(JSON.stringify(inhoud)).toString('base64url');
    const data = `${deel({ alg: 'EdDSA', typ: 'JWT', kid })}.${deel({
        iss: inlognaam, sub: inlognaam, aud: 'helios', iat: nu, exp: nu + GELDIG_SEC, jti: randomUUID(),
    })}`;
    return `${data}.${sign(null, Buffer.from(data), sleutel).toString('base64url')}`;
}
