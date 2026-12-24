import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APPLICATIE } from '../mqtt/heartbeat.bericht';

// Unix socket: een bestand in de container, dus niet via het netwerk te bereiken. Alleen voor de eigen gebruiker (0600)
export const cronSocket = (): string => join(tmpdir(), `${APPLICATIE}-cron.sock`);

// één regel JSON van de cli naar de applicatie
export interface CronVerzoek {
  opdracht: 'list' | 'run';
  naam?: string;
  datum?: string;   // yyyy-MM-dd
}

// regels JSON terug: nul of meer keer tekst, en als laatste klaar
export interface CronAntwoord {
  tekst?: string;
  klaar?: boolean;
  goed?: boolean;
}
