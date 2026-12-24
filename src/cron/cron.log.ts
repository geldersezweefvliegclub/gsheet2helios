import { AsyncLocalStorage } from 'node:async_hooks';
import { LoggerService } from '@nestjs/common';

export type LogOntvanger = (niveau: string, tekst: string) => void;

const context = new AsyncLocalStorage<LogOntvanger>();

// alles wat tijdens functie gelogd wordt (ook na een await) gaat ook naar ontvanger
export const metLogOntvanger = <T>(ontvanger: LogOntvanger, functie: () => T): T => context.run(ontvanger, functie);

function alsTekst(bericht: any): string {
  if (bericht instanceof Error) {
    return bericht.message;
  }
  if (bericht && typeof bericht === 'object') {
    return typeof bericht.message === 'string' ? bericht.message : JSON.stringify(bericht);
  }
  return String(bericht);
}

// Laat de logger meldingen van een job die met de hand gestart is ook naar "cron run" sturen
export function metCronLog<T extends LoggerService>(logger: T): T {
  for (const niveau of ['log', 'warn', 'error', 'fatal'] as const) {
    const origineel = (logger as any)[niveau]?.bind(logger);
    if (origineel) {
      (logger as any)[niveau] = (bericht: any, ...rest: any[]) => {
        context.getStore()?.(niveau, alsTekst(bericht));
        return origineel(bericht, ...rest);
      };
    }
  }
  return logger;
}
