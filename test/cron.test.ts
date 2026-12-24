import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { INestApplicationContext, Injectable, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { leesArgumenten, vraag } from '../src/cron/cron.cli';
import { metCronLog } from '../src/cron/cron.log';
import { CronModule } from '../src/cron/cron.module';
import { bepaalDatum, vandaagYmd } from '../src/cron/cron.service';
import { cronSocket } from '../src/cron/cron.socket';
import { Cronjob } from '../src/cron/cronjob';

const TZ = 'Europe/Amsterdam';
const NOOIT = '0 0 1 1 *';
let aanroepen: string[] = [];
let wacht: Promise<void> | undefined;

@Injectable()
class NepScheduler {
  private readonly logger = new Logger('Nep');

  @Cronjob({ naam: 'met-datum', schema: NOOIT, omschrijving: 'Test met datum', datum: 'de vliegdag' }, TZ)
  async metDatum(datum = new Date(2000, 0, 1)): Promise<void> {
    aanroepen.push(`${datum.getFullYear()}-${datum.getMonth() + 1}-${datum.getDate()}`);
    await wacht;
    this.logger.log('na het wachten');
  }

  @Cronjob({ naam: 'zonder-datum', schema: NOOIT, omschrijving: 'Test zonder datum' }, TZ)
  async zonderDatum(datum?: Date): Promise<void> {
    aanroepen.push(`zonder ${datum}`);
  }

  // zoals de meeste jobs: vangt de fout zelf af en logt hem
  @Cronjob({ naam: 'logt-fout', schema: NOOIT, omschrijving: 'Test' }, TZ)
  async logtFout(): Promise<void> {
    await new Promise((klaar) => setTimeout(klaar, 1));
    this.logger.error('Helios weg');
  }

  @Cronjob({ naam: 'gooit-fout', schema: NOOIT, omschrijving: 'Test' }, TZ)
  async gooitFout(): Promise<void> {
    throw new Error('kapot');
  }
}

@Module({ imports: [ScheduleModule.forRoot(), CronModule], providers: [NepScheduler] })
class TestModule {}

const stil = () => metCronLog({ log: (m: any) => { gelogd.push(String(m)); }, warn: () => undefined, error: () => undefined } as any);
let gelogd: string[] = [];
let app: INestApplicationContext;
let map: string;
const tmp = process.env.TMPDIR;

before(async () => {
  map = mkdtempSync(join(tmpdir(), 'cron-'));
  process.env.TMPDIR = map;             // eigen socket, niet die van een draaiende applicatie
  writeFileSync(cronSocket(), '');      // achtergebleven na een crash
  app = await NestFactory.createApplicationContext(TestModule, { logger: stil() });
});
after(async () => {
  await app.close();
  await new Promise((klaar) => setTimeout(klaar, 20));
  assert.equal(existsSync(cronSocket()), false);
  if (tmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = tmp;
  rmSync(map, { recursive: true, force: true });
});
beforeEach(() => { aanroepen = []; });
afterEach(() => { wacht = undefined; });

async function cron(...args: string[]): Promise<{ code: number; uit: string }> {
  const regels: string[] = [];
  const code = await vraag(leesArgumenten(args)!, (tekst) => regels.push(tekst));
  return { code, uit: regels.join('\n') };
}
const kort = (ymd: string) => ymd.split('-').map(Number).join('-');

test('argumenten van de cli', () => {
  assert.deepEqual(leesArgumenten(['list']), { opdracht: 'list' });
  assert.deepEqual(leesArgumenten(['run', 'x']), { opdracht: 'run', naam: 'x' });
  assert.deepEqual(leesArgumenten(['run', 'x', '--datum', '2026-06-17']), { opdracht: 'run', naam: 'x', datum: '2026-06-17' });
  assert.deepEqual(leesArgumenten(['run', 'x', '--datum=2026-06-17']), { opdracht: 'run', naam: 'x', datum: '2026-06-17' });
  for (const fout of [[], ['run'], ['run', '--datum', '2026-06-17'], ['run', 'x', '2026-06-17'], ['run', 'x', '--datum'], ['stop']]) {
    assert.equal(leesArgumenten(fout), undefined, fout.join(' '));
  }
});

test('datum: standaard vandaag in Nederland, geen ongeldige datum en geen toekomst', () => {
  const nu = new Date('2026-06-17T22:30:00Z');   // 18 juni 00:30 in Nederland
  assert.equal(vandaagYmd(nu), '2026-06-18');
  assert.equal(bepaalDatum(undefined, nu).getDate(), 18);
  assert.equal(bepaalDatum('2026-06-01', nu).getDate(), 1);
  for (const fout of ['2026-02-30', '17-06-2026', '2026-6-1', 'gisteren', '']) {
    assert.throws(() => bepaalDatum(fout, nu), /Ongeldige datum/, fout);
  }
  assert.throws(() => bepaalDatum('2026-06-19', nu), /toekomst/);
});

test('socket alleen voor de eigen gebruiker, alle opdrachten in de log bij het starten', () => {
  assert.equal(statSync(cronSocket()).mode & 0o777, 0o600);
  const log = gelogd.join('\n');
  assert.match(log, /cron run met-datum \[--datum yyyy-MM-dd\]: Test met datum/);
  assert.match(log, /cron run zonder-datum: Test zonder datum/);
});

test('list: alle jobs met schema en volgende run', async () => {
  const { code, uit } = await cron('list');
  assert.equal(code, 0);
  for (const naam of ['met-datum', 'zonder-datum', 'logt-fout', 'gooit-fout']) {
    assert.match(uit, new RegExp(`cron run ${naam}`));
  }
  assert.match(uit, /schema: 0 0 1 1 \*, volgende: \d{4}-01-01 00:00/);
});

test('run: met en zonder datum, met de logregels van de job', async () => {
  const metDatum = await cron('run', 'met-datum', '--datum', '2026-06-17');
  assert.equal(metDatum.code, 0);
  assert.match(metDatum.uit, /na het wachten/);
  assert.match(metDatum.uit, /klaar, geen fouten/);
  await cron('run', 'met-datum');
  await cron('run', 'zonder-datum');
  assert.deepEqual(aanroepen, ['2026-6-17', kort(vandaagYmd()), 'zonder undefined']);
});

test('run: exit code 1 bij een gelogde of een gegooide fout', async () => {
  const gelogdeFout = await cron('run', 'logt-fout');
  assert.equal(gelogdeFout.code, 1);
  assert.match(gelogdeFout.uit, /FOUT: Helios weg/);
  const gegooid = await cron('run', 'gooit-fout');
  assert.equal(gegooid.code, 1);
  assert.match(gegooid.uit, /mislukt: kapot/);
});

test('run: onbekende job, datum bij een job zonder datum, datum in de toekomst', async () => {
  for (const [args, melding] of [
    [['run', 'bestaat-niet'], /Onbekende cron job/],
    [['run', 'zonder-datum', '--datum', '2026-06-17'], /kent geen datum/],
    [['run', 'met-datum', '--datum', '2999-01-01'], /toekomst/],
  ] as [string[], RegExp][]) {
    const { code, uit } = await cron(...args);
    assert.equal(code, 1);
    assert.match(uit, melding);
  }
  assert.deepEqual(aanroepen, []);
});

test('niet dubbel: een tweede run wordt geweigerd, het schema wacht op de run met de hand', async () => {
  let verder!: () => void;
  wacht = new Promise((klaar) => { verder = klaar; });
  const eerste = cron('run', 'met-datum', '--datum', '2026-06-17');
  while (aanroepen.length === 0) {
    await new Promise((klaar) => setTimeout(klaar, 2));
  }
  assert.match((await cron('run', 'met-datum')).uit, /al bezig/);

  const gepland = app.get(NepScheduler).metDatum();   // zoals @Cron hem aanroept
  await new Promise((klaar) => setTimeout(klaar, 10));
  assert.equal(aanroepen.length, 1);
  verder();
  assert.equal((await eerste).code, 0);
  await gepland;
  assert.deepEqual(aanroepen, ['2026-6-17', '2000-1-1']);
});
