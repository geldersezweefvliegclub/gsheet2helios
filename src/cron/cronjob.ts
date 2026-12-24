import { Cron } from '@nestjs/schedule';

export const CRONJOB = 'cronjob';

export interface CronjobInfo {
  naam: string;           // cron run <naam>
  schema: string;         // cron expressie
  omschrijving: string;
  datum?: string;         // waar --datum voor staat; zonder: de job werkt altijd met de gegevens van nu
}

export interface CronjobMethode extends CronjobInfo {
  uitvoeren: (this: any, datum?: Date) => Promise<unknown>;   // de methode zelf, zonder te wachten op een handmatige run
}

// jobs die nu bezig zijn, per naam: volgens het schema (aantal) en met de hand (belofte, faalt nooit)
const gepland = new Map<string, number>();
const handmatig = new Map<string, Promise<void>>();

export const isBezig = (naam: string): boolean => handmatig.has(naam) || (gepland.get(naam) ?? 0) > 0;

// Een run met de hand. De aanroeper controleert eerst isBezig
export async function voerHandmatigUit<T>(naam: string, functie: () => Promise<T>): Promise<T> {
  const run = Promise.resolve().then(functie);
  handmatig.set(naam, run.then(() => undefined, () => undefined));
  try {
    return await run;
  } finally {
    handmatig.delete(naam);
  }
}

// Een run volgens het schema wacht op een lopende run met de hand en vervalt dus niet
async function voerGeplandUit<T>(naam: string, functie: () => Promise<T>): Promise<T> {
  while (handmatig.has(naam)) {
    await handmatig.get(naam);
  }
  gepland.set(naam, (gepland.get(naam) ?? 0) + 1);
  try {
    return await functie();
  } finally {
    gepland.set(naam, gepland.get(naam)! - 1);
  }
}

/*
 @Cron voor een job die ook met de hand gestart kan worden: docker exec <container> cron run <naam> (zie CronService).
 De methode krijgt bij een run met de hand de datum mee, als de job een datum kent.
*/
export function Cronjob(info: CronjobInfo, timeZone: string): MethodDecorator {
  return (target: object, sleutel: string | symbol, descriptor: PropertyDescriptor) => {
    const uitvoeren = descriptor.value;
    descriptor.value = function (this: unknown, ...args: unknown[]) {
      return voerGeplandUit(info.naam, () => uitvoeren.apply(this, args.filter((arg) => arg instanceof Date)));
    };
    Reflect.defineMetadata(CRONJOB, { ...info, uitvoeren } satisfies CronjobMethode, descriptor.value);
    Cron(info.schema, { name: info.naam, timeZone })(target, sleutel, descriptor);
  };
}
