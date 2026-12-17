// Controles die naast "geen fout sinds de vorige heartbeat" bepalen of de applicatie gezond is. Een controle geeft
// null als alles goed is, anders de reden, bijv. 'Geen sessie met Helios'. Is een controle niet goed, dan is de
// heartbeat STATUS_GOED onwaar (met de reden als LAATSTE_FOUT) en geeft GET /Health 503 (zie HeartbeatService).
// Een module registreert zijn controle zelf, zo hoeft de MqttModule die module niet te kennen.
export type GezondheidControle = () => string | null;

const controles = new Map<string, GezondheidControle>();

// registreer (of vervang) de controle met deze naam
export function registreerControle(naam: string, controle: GezondheidControle): void {
  controles.set(naam, controle);
}

export function verwijderControle(naam: string): void {
  controles.delete(naam);
}

// de reden van de eerste controle die niet goed is, null als alle controles goed zijn
export function gezondheidProbleem(): string | null {
  for (const controle of controles.values()) {
    const reden = controle();
    if (reden) {
      return reden;
    }
  }
  return null;
}
