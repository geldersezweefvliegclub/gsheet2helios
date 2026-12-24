import { chmodSync, rmSync } from 'node:fs';
import { connect, createServer, Server, Socket } from 'node:net';
import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { metLogOntvanger } from './cron.log';
import { CronAntwoord, cronSocket, CronVerzoek } from './cron.socket';
import { CRONJOB, CronjobMethode, isBezig, voerHandmatigUit } from './cronjob';

const MAX_VERZOEK = 10_000;
const tijdzone = () => process.env.CRON_TIMEZONE || 'Europe/Amsterdam';

type Job = CronjobMethode & { instantie: unknown };

// vandaag in CRON_TIMEZONE, ook als de container in UTC draait
export const vandaagYmd = (nu = new Date()): string => new Intl.DateTimeFormat('sv-SE', { timeZone: tijdzone() }).format(nu);

/*
 De datum van een run met de hand, midden op de dag zodat het in iedere tijdzone dezelfde dag is. Een datum in de toekomst
 mag niet: de gegevens zijn er dan nog niet, en facturen zouden vóór het einde van de bezwaartermijn verstuurd worden.
*/
export function bepaalDatum(datum: string | undefined, nu = new Date()): Date {
  const ymd = datum ?? vandaagYmd(nu);
  const [jaar, maand, dag] = ymd.split('-').map(Number);
  const resultaat = new Date(jaar, maand - 1, dag, 12);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || resultaat.getMonth() !== maand - 1 || resultaat.getDate() !== dag) {
    throw new Error(`Ongeldige datum ${ymd}, verwacht yyyy-MM-dd`);
  }
  if (ymd > vandaagYmd(nu)) {
    throw new Error(`Datum ${ymd} ligt in de toekomst`);
  }
  return resultaat;
}

/*
 Cron jobs met de hand starten: docker exec <container> cron list | cron run <naam> [--datum yyyy-MM-dd]. De cli
 (cron.cli.ts) praat via een Unix socket met deze service, in de draaiende applicatie. Er is geen poort voor nodig.
*/
@Injectable()
export class CronService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CronService.name);
  private jobs = new Map<string, Job>();
  private server: Server | undefined;

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly registry: SchedulerRegistry,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.zoekJobs();
    await this.start();
  }

  private zoekJobs(): void {
    for (const { instance } of this.discovery.getProviders()) {
      if (!instance || typeof instance !== 'object') {
        continue;
      }
      const prototype = Object.getPrototypeOf(instance);
      for (const methode of prototype ? this.scanner.getAllMethodNames(prototype) : []) {
        const info: CronjobMethode | undefined = Reflect.getMetadata(CRONJOB, prototype[methode]);
        if (info) {
          this.jobs.set(info.naam, { ...info, instantie: instance });
        }
      }
    }
    this.jobs = new Map([...this.jobs].sort(([a], [b]) => a.localeCompare(b)));
  }

  private async start(): Promise<void> {
    const pad = cronSocket();
    // een socket van een vorige run (na een crash) blijft als bestand staan; alleen weghalen als er niemand luistert
    if (await luistertIemand(pad)) {
      this.logger.warn(`Cron jobs met de hand starten kan niet: een andere ${pad} is al in gebruik`);
      return;
    }

    const server = createServer((socket) => this.verbinding(socket));
    // de socket is vanaf het begin alleen voor de eigen gebruiker
    const masker = process.umask(0o177);
    try {
      rmSync(pad, { force: true });
      await new Promise<void>((klaar, mislukt) => {
        server.once('error', mislukt);
        server.listen(pad, klaar);
        process.umask(masker);
      });
      chmodSync(pad, 0o600);
    } catch (error: any) {
      this.logger.warn(`Cron jobs met de hand starten kan niet: ${error?.message ?? error}`);
      return;
    } finally {
      process.umask(masker);
    }
    server.on('error', (error) => this.logger.error(`Cron socket: ${error.message}`));
    this.server = server;

    this.logger.log(`Cron jobs met de hand starten: docker exec <container> cron run <naam> (${this.jobs.size} jobs)`);
    for (const job of this.jobs.values()) {
      this.logger.log(`${opdracht(job)}: ${job.omschrijving} (${job.schema})`);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server) {
      server.close();   // verwijdert ook het bestand; niet wachten op een cli die nog verbonden is
    }
  }

  private verbinding(socket: Socket): void {
    const stuur = (antwoord: CronAntwoord) => {
      if (socket.writable) {
        socket.write(`${JSON.stringify(antwoord)}\n`);
      }
    };
    let invoer = '';
    let ontvangen = false;
    socket.setEncoding('utf8');
    socket.on('error', () => undefined);   // cli gestopt (Ctrl-C): de job loopt gewoon door
    socket.on('data', (data: string) => {
      if (ontvangen) {
        return;
      }
      invoer += data;
      if (invoer.length > MAX_VERZOEK) {
        socket.destroy();
        return;
      }
      const einde = invoer.indexOf('\n');
      if (einde >= 0) {
        ontvangen = true;
        void this.behandel(invoer.slice(0, einde), (tekst) => stuur({ tekst }))
          .catch((error: any) => {
            stuur({ tekst: `${error?.message ?? error}` });
            return false;
          })
          .then((goed) => {
            stuur({ klaar: true, goed });
            socket.end();
          });
      }
    });
  }

  private async behandel(regel: string, tekst: (tekst: string) => void): Promise<boolean> {
    const verzoek: CronVerzoek = JSON.parse(regel);
    if (verzoek.opdracht === 'list') {
      tekst(this.lijst());
      return true;
    }
    if (verzoek.opdracht === 'run') {
      return this.voerUit(verzoek.naam ?? '', verzoek.datum, tekst);
    }
    throw new Error('Onbekende opdracht');
  }

  lijst(): string {
    return [...this.jobs.values()].map((job) => [
      opdracht(job),
      `    ${job.omschrijving}`,
      ...(job.datum ? [`    --datum: ${job.datum}`] : []),
      `    schema: ${job.schema}, volgende: ${this.volgende(job.naam)}`,
    ].join('\n')).join('\n');
  }

  private volgende(naam: string): string {
    try {
      const moment = this.registry.getCronJob(naam).nextDate().toJSDate();
      return new Intl.DateTimeFormat('sv-SE', { timeZone: tijdzone(), dateStyle: 'short', timeStyle: 'short' }).format(moment);
    } catch {
      return 'onbekend';
    }
  }

  // Start een job en wacht erop. Geeft true als er geen fout gelogd is: de meeste jobs vangen hun fouten zelf af
  async voerUit(naam: string, datum: string | undefined, tekst: (tekst: string) => void): Promise<boolean> {
    const job = this.jobs.get(naam);
    if (!job) {
      throw new Error(`Onbekende cron job "${naam}". Mogelijk: ${[...this.jobs.keys()].join(', ')}`);
    }
    if (datum !== undefined && !job.datum) {
      throw new Error(`${naam} kent geen datum, de job werkt altijd met de gegevens van nu`);
    }
    const voorDatum = job.datum ? bepaalDatum(datum) : undefined;
    if (isBezig(naam)) {
      throw new Error(`${naam} is al bezig, probeer het later opnieuw`);
    }

    let fouten = 0;
    await voerHandmatigUit(naam, () => metLogOntvanger((niveau, melding) => {
      const fout = niveau === 'error' || niveau === 'fatal';
      fouten += fout ? 1 : 0;
      tekst(`${fout ? 'FOUT: ' : niveau === 'warn' ? 'LET OP: ' : ''}${melding}`);
    }, async () => {
      this.logger.log(`Cron job ${naam} met de hand gestart${voorDatum ? `, datum ${datum ?? vandaagYmd()}` : ''}`);
      try {
        await job.uitvoeren.call(job.instantie, voorDatum);
      } catch (error: any) {
        this.logger.error(`Cron job ${naam} mislukt: ${error?.message ?? error}`, error?.stack);
      }
      this.logger.log(`Cron job ${naam} klaar, ${fouten === 0 ? 'geen fouten' : `${fouten} fout(en)`}`);
    }));
    return fouten === 0;
  }
}

const opdracht = (job: Job): string => `cron run ${job.naam}${job.datum ? ' [--datum yyyy-MM-dd]' : ''}`;

function luistertIemand(pad: string): Promise<boolean> {
  return new Promise((klaar) => {
    const socket = connect(pad);
    socket.once('connect', () => { socket.destroy(); klaar(true); });
    socket.once('error', () => klaar(false));
  });
}
