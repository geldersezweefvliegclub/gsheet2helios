import 'reflect-metadata';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, afterEach, beforeEach, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { bewaarMail, isProductie } from '../src/common/omgeving';
import { GoogleService } from '../src/google/google.service';

// buiten productie wordt er geen e-mail verstuurd, maar opgeslagen als HTML bestand in MAIL_LOG_DIR
const origineel = process.env.NODE_ENV;
const basis = mkdtempSync(join(tmpdir(), 'mail-log-'));
const map = join(basis, 'nieuw', 'mail-log');   // bestaat nog niet
const HTML = '<img src="data:image/png;base64,QUJD+/==" alt="Logo" /><p>één</p>';
after(() => rmSync(basis, { recursive: true, force: true }));
beforeEach(() => { process.env.MAIL_LOG_DIR = map; });
afterEach(() => {
  rmSync(map, { recursive: true, force: true });
  if (origineel === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = origineel;
});

test('isProductie: alleen production en productie', () => {
  for (const waarde of ['production', 'productie', 'Productie', ' production ']) {
    process.env.NODE_ENV = waarde;
    assert.equal(isProductie(), true, waarde);
  }
  for (const waarde of ['development', 'test', 'Local', '', 'prod']) {
    process.env.NODE_ENV = waarde;
    assert.equal(isProductie(), false, waarde);
  }
  delete process.env.NODE_ENV;
  assert.equal(isProductie(), false);
});

async function verstuur(t: any) {
  process.env.GOOGLE_ADMIN_EMAIL = 'helios@example.org';
  const log = t.mock.method(Logger.prototype, 'log', () => undefined);
  const google: any = new (GoogleService as any)();
  const verzonden: any[] = [];
  google.credentials = { client_email: 'sa@example.org', private_key: 'x' };
  google.getGmailApi = () => ({ users: { messages: { send: async (m: any) => { verzonden.push(m); return { data: {} }; } } } });
  await google.sendEmail({ to: 'lid@example.org', subject: 'Test', bodyText: HTML });
  return { verzonden, gelogd: log.mock.calls.map((c: any) => c.arguments[0]).filter((r: any) => typeof r === 'object') };
}

test('geen productie: niets versturen, de mail staat als HTML bestand in MAIL_LOG_DIR, ongeacht LOGGER_LEVEL', async (t) => {
  process.env.NODE_ENV = 'development';
  const { verzonden, gelogd } = await verstuur(t);
  assert.equal(verzonden.length, 0);
  assert.equal(gelogd.length, 1);
  // de inhoud staat niet in de log, wel de link naar het bestand
  const { message, mail } = JSON.parse(JSON.stringify(gelogd[0]));
  assert.deepEqual(mail, { from: 'helios@example.org', to: 'lid@example.org', subject: 'Test' });
  const bestand = fileURLToPath(message.match(/file:\/\/\S+\.html$/)[0]);
  assert.equal(dirname(bestand), map);
  assert.equal(readFileSync(bestand, 'utf8'), `\ufeff${HTML}`);
  assert.equal(readdirSync(map).length, 1);
});

test('productie: wel versturen, geen bestand', async (t) => {
  process.env.NODE_ENV = 'productie';
  const { verzonden, gelogd } = await verstuur(t);
  assert.equal(verzonden.length, 1);
  assert.equal(gelogd.length, 0);
  assert.equal(existsSync(map), false);
});

test('het bestand is voor iedereen alleen-lezen, ook met een strenge umask', () => {
  const umask = process.umask(0o077);
  try {
    const bestand = fileURLToPath(bewaarMail({ html: HTML }).message.match(/file:\/\/\S+\.html$/)![0]);
    assert.equal(statSync(bestand).mode & 0o777, 0o444);
    assert.equal(statSync(map).mode & 0o777, 0o755);
  } finally {
    process.umask(umask);
  }
});

test('map niet aan te maken: geen fout, wel een melding', () => {
  writeFileSync(join(basis, 'bestand'), '');
  process.env.MAIL_LOG_DIR = join(basis, 'bestand', 'mail-log');
  assert.match(bewaarMail({ html: HTML }).message, /niet opgeslagen: /);
});
