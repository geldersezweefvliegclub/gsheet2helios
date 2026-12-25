// Test van de verwerking van een sheet tegen een nep Helios.js api die parameters en body velden weigert zoals de echte
// Helios.js dat doet (ValidationPipe met whitelist + forbidNonWhitelisted), en een nep Google (sheets en Gmail).
import {test, before, after, beforeEach} from 'node:test';
import * as assert from 'node:assert/strict';
import {createServer, IncomingMessage, Server, ServerResponse} from 'node:http';
import {AddressInfo} from 'node:net';
import {randomUUID} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {Logger} from '@nestjs/common';
import {APIService} from '../src/helios/services/api.service';
import {LoginService} from '../src/helios/services/login.service';
import {maakTestSleutel} from './nep-sleutel';
import {LedenService} from '../src/helios/services/leden.service';
import {ProgressieService} from '../src/helios/services/progressie.service';
import {GoogleService, Tabblad, codeerHeader} from '../src/google/google.service';
import {VerwerkService, STATUS} from '../src/verwerk/verwerk.service';
import {VerwerkScheduler} from '../src/verwerk/verwerk.scheduler';
import {leesSheets, VerwerkDto} from '../src/verwerk/dto/verwerk.dto';

Logger.overrideLogger(false);

// ------------------------------------------------------------------ nep Helios.js

const ACCOUNT_ID = 999;    // ID van het account van de koppeling
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// query parameters van GetObjectsRequest (src/core/DTO/IHeliosFilter.ts)
const GET_OBJECTS = ['GUID', 'GUIDs', 'VERWIJDERD', 'HASH', 'SORT', 'MAX', 'START', 'VELDEN'];
// GetObjectsRefLedenRequest en GetObjectsOperProgressieRequest
const LEDEN_PARAMS = [...GET_OBJECTS, 'TYPES', 'CLUBLEDEN', 'INSTRUCTEURS', 'LIERISTEN', 'LIO', 'STARTLEIDERS', 'DDWV_CREW', 'BEHEERDERS', 'BRANDSTOF_PAS'];
const PROGRESSIE_PARAMS = [...GET_OBJECTS, 'LID_GUID', 'INSTRUCTEUR_GUID', 'IN'];
// CreateOperProgressieDto: veld → type
const PROGRESSIE_BODY: Record<string, 'int' | 'string' | 'boolean' | 'date'> = {
    ID: 'int', GUID: 'string', LID_ID: 'int', COMPETENTIE_ID: 'int', INSTRUCTEUR_ID: 'int', OPMERKINGEN: 'string',
    INGEVOERD: 'date', LINK_ID: 'int', GELDIG_TOT: 'date', SCORE: 'int', VERWIJDERD: 'boolean', LAATSTE_AANPASSING: 'date',
};

interface NepLid { ID: number; GUID: string; NAAM: string; EMAIL: string | null; GMAIL?: string | null }
interface NepProgressie { ID: number; GUID: string; LID_ID: number; COMPETENTIE_ID: number; INSTRUCTEUR_ID: number }

const nep = {
    leden: [] as NepLid[],
    progressie: [] as NepProgressie[],
    volgendId: 5000,
    fouteLidGuids: new Set<string>(),          // Progressie/GetObjects geeft 500 voor deze leden
    verzoeken: [] as { method: string; pad: string; query: Record<string, string>; body?: unknown }[],
    ledenHash: 'hash-1',
};

function weiger(res: ServerResponse, status: number, melding: string): void {
    res.statusCode = status;
    res.setHeader('X-Error-Message', melding);
    res.end();
}

function json(res: ServerResponse, data: unknown, status = 200): void {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(data));
}

// ValidationPipe met forbidNonWhitelisted: een onbekende parameter geeft 400
function onbekend(query: Record<string, string>, toegestaan: string[]): string | undefined {
    return Object.keys(query).find((k) => !toegestaan.includes(k));
}

async function behandel(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://x');
    const pad = url.pathname;
    const query = Object.fromEntries(url.searchParams.entries());
    let body: unknown;
    if (req.method === 'POST') {
        let tekst = '';
        for await (const chunk of req) tekst += chunk;
        body = tekst ? JSON.parse(tekst) : undefined;
    }
    nep.verzoeken.push({method: req.method!, pad, query, body});
    const auth = req.headers.authorization ?? '';

    if (req.method === 'POST' && pad === '/api/Login/Systeem') {
        if (!sleutel.geldig(JSON.stringify(body))) return weiger(res, 401, 'Verklaring ongeldig');
        return json(res, {Authentication: {AccessToken: 'access-1', ExpiresInMs: 3600000}});
    }
    if (auth !== 'Bearer access-1') return weiger(res, 401, 'Geen toegang');

    if (req.method === 'GET' && pad === '/api/Leden/GetObjects') {
        const fout = onbekend(query, LEDEN_PARAMS);
        if (fout) return weiger(res, 400, `property ${fout} should not exist`);
        if (query.HASH === nep.ledenHash) return weiger(res, 304, 'Data is ongewijzigd');
        return json(res, {totaal: nep.leden.length, hash: nep.ledenHash, dataset: nep.leden});
    }

    if (req.method === 'GET' && pad === '/api/Progressie/GetObjects') {
        const fout = onbekend(query, PROGRESSIE_PARAMS);
        if (fout) return weiger(res, 400, `property ${fout} should not exist`);
        if (query.LID_GUID !== undefined && !UUID.test(query.LID_GUID)) return weiger(res, 400, 'LID_GUID must be a UUID');
        const inLijst = query.IN?.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
        if (inLijst?.some((n) => !Number.isInteger(n))) return weiger(res, 400, 'each value in IN must be an integer number');
        if (query.LID_GUID && nep.fouteLidGuids.has(query.LID_GUID)) return weiger(res, 500, 'Database fout');

        // zonder LID_GUID geeft Helios.js de progressie van het ingelogde account
        const lidId = query.LID_GUID ? nep.leden.find((l) => l.GUID === query.LID_GUID)?.ID : ACCOUNT_ID;
        if (lidId === undefined) return weiger(res, 404, 'Lid niet gevonden');
        const dataset = nep.progressie.filter((p) => p.LID_ID === lidId && (!inLijst || inLijst.includes(p.COMPETENTIE_ID)));
        return json(res, {totaal: dataset.length, hash: 'x', dataset});
    }

    if (req.method === 'POST' && pad === '/api/Progressie/SaveObject') {
        if (req.headers['content-type'] !== 'application/json') return weiger(res, 400, 'geen JSON');
        const data = (body ?? {}) as Record<string, unknown>;
        for (const [veld, waarde] of Object.entries(data)) {
            const type = PROGRESSIE_BODY[veld];
            if (!type) return weiger(res, 400, `property ${veld} should not exist`);
            if (waarde === null) continue;
            if (type === 'int' && !Number.isInteger(waarde)) return weiger(res, 400, `${veld} must be an integer number`);
            if (type === 'string' && typeof waarde !== 'string') return weiger(res, 400, `${veld} must be a string`);
            if (type === 'boolean' && typeof waarde !== 'boolean') return weiger(res, 400, `${veld} must be a boolean value`);
        }
        if (data.LID_ID == null) return weiger(res, 400, 'LID_ID is verplicht');
        if (data.COMPETENTIE_ID == null) return weiger(res, 400, 'COMPETENTIE_ID is verplicht');
        if (data.LID_ID === ACCOUNT_ID) return weiger(res, 403, 'Mag geen eigen progressie toevoegen');
        if (nep.progressie.some((p) => p.LID_ID === data.LID_ID && p.COMPETENTIE_ID === data.COMPETENTIE_ID))
            return weiger(res, 409, `Lid ${data.LID_ID} heeft al een progressie record voor competentie ${data.COMPETENTIE_ID}`);
        const record: NepProgressie = {
            ID: nep.volgendId++, GUID: randomUUID(), LID_ID: data.LID_ID as number,
            COMPETENTIE_ID: data.COMPETENTIE_ID as number, INSTRUCTEUR_ID: ACCOUNT_ID,
        };
        nep.progressie.push(record);
        return json(res, record, 201);
    }

    weiger(res, 404, 'onbekend endpoint');
}

// ------------------------------------------------------------------ nep Google

class NepGoogle {
    tabs: Tabblad[] = [{title: 'Formulierreacties 1', rows: 100}];
    // per kolom de waarden vanaf regel 2
    kolommen: Record<string, string[]> = {};
    gezet: { kolom: string; regel: number; waarde: string }[] = [];
    mails: { to: string; subject: string; bodyText: string }[] = [];
    getCellsAanroepen = 0;
    fouteStatusRegels = new Set<number>();
    getTabsFout = false;

    async getTabs(): Promise<Tabblad[]> {
        if (this.getTabsFout) throw new Error('Google API fout');
        return this.tabs;
    }

    async getCells(_id: string, tab: string, range: string): Promise<string[][] | undefined> {
        this.getCellsAanroepen++;
        assert.ok(this.tabs.some((t) => t.title === tab), `onbekend tabblad ${tab}`);
        const kolom = /^([A-Z]+)2:/.exec(range)![1];
        const waarden = [...(this.kolommen[kolom] ?? [])];
        while (waarden.length && !waarden[waarden.length - 1]) waarden.pop();   // Google: tot de laatste gevulde cel
        return waarden.length ? waarden.map((w) => (w ? [w.trim()] : [])) : undefined;
    }

    async setCell(_id: string, _tab: string, kolom: string, regel: number, waarde: string): Promise<void> {
        if (this.fouteStatusRegels.has(regel)) throw new Error('Sheets API: geen schrijfrechten');
        this.gezet.push({kolom, regel, waarde});
        const lijst = (this.kolommen[kolom] ??= []);
        lijst[regel - 2] = waarde;
    }

    async sendEmail(mail: { to: string; subject: string; bodyText: string }): Promise<void> {
        this.mails.push(mail);
    }

    status(regel: number): string | undefined {
        return this.gezet.find((g) => g.kolom === 'P' && g.regel === regel)?.waarde;
    }
}

// ------------------------------------------------------------------ opzet

let server: Server;
let api: APIService;
let login: LoginService;
let leden: LedenService;
let progressie: ProgressieService;
let google: NepGoogle;
let verwerk: VerwerkService;

const SHEET: VerwerkDto = {
    naam: 'Theorietoets Arcus', spreadsheetId: 'sheet-1', tabName: 'Formulierreacties 1',
    emailKolom: 'B', statusKolom: 'P', competentie: 416,
};

const lid = (ID: number, EMAIL: string | null): NepLid => ({ID, GUID: randomUUID(), NAAM: `Lid ${ID}`, EMAIL});

const sleutel = maakTestSleutel();
after(() => sleutel.opruimen());

before(async () => {
    server = createServer((req, res) => void behandel(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    process.env.HELIOS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    process.env.HELIOS_USERNAME = 'koppeling';
    process.env.HELIOS_SLEUTEL_PATH = sleutel.pad;
});

after(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(async () => {
    nep.leden = [lid(1, 'piet@example.org'), lid(2, null), lid(3, 'Kees@Example.org'), lid(4, 'dubbel@example.org'), lid(5, 'dubbel@example.org')];
    nep.progressie = [];
    nep.fouteLidGuids.clear();
    nep.verzoeken = [];
    api = new APIService();
    login = new LoginService(api);
    leden = new LedenService(api, login);
    progressie = new ProgressieService(api);
    google = new NepGoogle();
    verwerk = new VerwerkService(google as unknown as GoogleService, progressie);
    verwerk.pauzeMs = 0;
    await login.login();
});

const progressieVerzoeken = () => nep.verzoeken.filter((v) => v.pad.startsWith('/api/Progressie/'));

async function verwerkSheet(sheet: VerwerkDto = SHEET) {
    return verwerk.sheet2Vinkje((await leden.getLeden())!, sheet);
}

// ------------------------------------------------------------------ tests

test('progressie ophalen met LID_GUID en IN, opslaan met LID_ID en COMPETENTIE_ID', async () => {
    google.kolommen.B = ['piet@example.org'];
    const r = await verwerkSheet();

    const [get, post] = progressieVerzoeken();
    assert.equal(get.method, 'GET');
    assert.deepEqual(get.query, {LID_GUID: nep.leden[0].GUID, IN: '416'});
    assert.equal(post.method, 'POST');
    assert.equal(post.pad, '/api/Progressie/SaveObject');
    assert.deepEqual(post.body, {LID_ID: 1, COMPETENTIE_ID: 416});

    assert.equal(nep.progressie.length, 1);
    const id = nep.progressie[0].ID;
    assert.deepEqual(google.gezet, [{kolom: 'P', regel: 2, waarde: `ID=${id}`}]);   // regel 2: eerste regel na de kolomkoppen
    assert.equal(google.mails.length, 1);
    assert.equal(google.mails[0].to, 'piet@example.org');
    assert.equal(google.mails[0].subject, 'Theorietoets Arcus');
    assert.ok(google.mails[0].bodyText.includes(String(id)));
    assert.doesNotMatch(google.mails[0].bodyText, /\{(naam|id|base64img)\}/);
    assert.match(r.bericht, /^1 competenties gezet, 1 regels verwerkt, 0 fouten$/);
});

test('competentie als string in sheets.json wordt een getal en een bestaande competentie wordt herkend', async () => {
    const {sheets, fouten} = leesSheets([{...SHEET, competentie: '416'}]);
    assert.deepEqual(fouten, []);
    assert.equal(sheets[0].competentie, 416);

    nep.progressie.push({ID: 77, GUID: randomUUID(), LID_ID: 1, COMPETENTIE_ID: 416, INSTRUCTEUR_ID: 8});
    google.kolommen.B = ['piet@example.org'];
    await verwerkSheet(sheets[0]);

    assert.equal(google.status(2), `${STATUS.alGedaan} 77`);
    assert.equal(progressieVerzoeken().filter((v) => v.method === 'POST').length, 0);
    assert.ok(google.mails[0].bodyText.includes('77'));
});

test('sheets.json met fouten: de foute sheet wordt overgeslagen met een duidelijke melding', () => {
    const {sheets, fouten} = leesSheets([
        {...SHEET, competentie: 'abc'},
        {...SHEET, naam: 'Goed', competentie: 415, scoreKolom: 'C', minScore: '36'},
        {...SHEET, naam: 'Zonder kolom', statusKolom: ''},
    ]);
    assert.equal(sheets.length, 1);
    assert.equal(sheets[0].naam, 'Goed');
    assert.equal(sheets[0].minScore, 36);
    assert.equal(fouten.length, 2);
    assert.match(fouten[0], /sheet 1 \(Theorietoets Arcus\): competentie moet het ID/);
    assert.match(fouten[1], /statusKolom/);
    assert.deepEqual(leesSheets({}).fouten, ['sheets.json moet een lijst (JSON array) met sheets zijn']);
});

test('een lid zonder e-mailadres in de ledenlijst laat de verwerking niet crashen', async () => {
    google.kolommen.B = ['kees@example.org'];    // hoofdletters in Helios, kleine letters in de sheet
    await verwerkSheet();
    assert.match(google.status(2)!, /^ID=\d+$/);
    assert.deepEqual(progressieVerzoeken()[1].body, {LID_ID: 3, COMPETENTIE_ID: 416});
});

test('een fout in één regel stopt de rest niet, de foute regel krijgt geen status', async () => {
    nep.fouteLidGuids.add(nep.leden[0].GUID);   // progressie van piet opvragen geeft 500
    google.fouteStatusRegels.add(3);             // status van regel 3 schrijven mislukt
    google.kolommen.B = ['piet@example.org', 'onbekend@example.org', 'kees@example.org'];
    const r = await verwerkSheet();

    assert.equal(google.status(2), undefined);
    assert.equal(google.status(3), undefined);
    assert.match(google.status(4)!, /^ID=\d+$/);
    assert.equal(google.mails.length, 1);        // alleen kees; regel 3 heeft geen status, dus ook geen mail
    assert.match(r.bericht, /^1 competenties gezet, 1 regels verwerkt, 2 fouten$/);
    assert.ok(r.details.some((d) => d.includes('B2') && d.includes('Helios.js 500')));
});

test('onvoldoende score: template met score en max ingevuld, geen competentie', async () => {
    google.kolommen.B = ['piet@example.org'];
    google.kolommen.C = ['30 / 40'];
    await verwerkSheet({...SHEET, scoreKolom: 'C', minScore: 36});

    assert.equal(google.status(2), STATUS.onvoldoende);
    assert.equal(nep.progressie.length, 0);
    const html = google.mails[0].bodyText;
    assert.match(html, /van de 40 vragen er 30 goed/);
    assert.doesNotMatch(html, /\{(score|max|goed|naam|base64img)\}/);
});

test('voldoende score zet de competentie', async () => {
    google.kolommen.B = ['piet@example.org'];
    google.kolommen.C = ['38 / 40'];
    await verwerkSheet({...SHEET, scoreKolom: 'C', minScore: 36});
    assert.match(google.status(2)!, /^ID=\d+$/);
});

test('lege of onleesbare scorecel: status, geen competentie en geen e-mail', async () => {
    google.kolommen.B = ['piet@example.org', 'kees@example.org'];
    google.kolommen.C = ['', 'niet ingevuld'];
    await verwerkSheet({...SHEET, scoreKolom: 'C', minScore: 36});
    assert.equal(google.status(2), STATUS.geenScore);
    assert.equal(google.status(3), STATUS.ongeldigeScore);
    assert.equal(nep.progressie.length, 0);
    assert.equal(google.mails.length, 0);
});

test('ongeldig of ontbrekend e-mailadres krijgt een status, zonder e-mail', async () => {
    google.kolommen.B = ['geen-adres', '', 'piet@example.org'];
    await verwerkSheet();
    assert.equal(google.status(2), STATUS.ongeldigEmail);
    assert.equal(google.status(3), STATUS.geenEmail);
    assert.match(google.status(4)!, /^ID=\d+$/);
    assert.equal(google.mails.length, 1);
});

test('geen lid en meer dan één lid', async () => {
    google.kolommen.B = ['onbekend@example.org', 'dubbel@example.org'];
    await verwerkSheet();
    assert.equal(google.status(2), STATUS.geenLid);
    assert.equal(google.status(3), `${STATUS.teveelLeden} 4,5`);
    assert.equal(google.mails.length, 2);
});

test('lid gevonden op het Gmail adres (GMAIL is de gebruikersnaam, domein van GOOGLE_DOMEIN)', async () => {
    process.env.GOOGLE_DOMEIN = 'club.example';
    try {
        nep.leden.push({...lid(6, 'prive@example.org'), GMAIL: 'jan.jansen'}, {...lid(7, null), GMAIL: 'Kees'});
        google.kolommen.B = ['Jan.Jansen@club.example', 'kees@club.example', 'jan.jansen@ander.example'];
        await verwerkSheet();
        assert.match(google.status(2)!, /^ID=\d+$/);
        assert.deepEqual(progressieVerzoeken()[1].body, {LID_ID: 6, COMPETENTIE_ID: 416});
        assert.match(google.status(3)!, /^ID=\d+$/);
        assert.equal(google.status(4), STATUS.geenLid);
    } finally {
        delete process.env.GOOGLE_DOMEIN;
    }
});

test('EMAIL van het ene lid en GMAIL van een ander lid: teveel leden', async () => {
    process.env.GOOGLE_DOMEIN = 'club.example';
    try {
        nep.leden.push(lid(6, 'piet@club.example'), {...lid(7, null), GMAIL: 'piet'});
        google.kolommen.B = ['piet@club.example'];
        await verwerkSheet();
        assert.equal(google.status(2), `${STATUS.teveelLeden} 6,7`);
    } finally {
        delete process.env.GOOGLE_DOMEIN;
    }
});

test('al verwerkte regels worden overgeslagen', async () => {
    google.kolommen.B = ['piet@example.org', 'kees@example.org'];
    google.kolommen.P = ['handmatig'];
    await verwerkSheet();
    assert.equal(google.gezet.length, 1);
    assert.equal(google.gezet[0].regel, 3);
});

test('409 bij opslaan (lid heeft de competentie intussen al) geeft de status al gedaan', async () => {
    google.kolommen.B = ['piet@example.org'];
    // de eerste opvraging ziet nog niets, daarna bestaat het record (bijv. net door een instructeur gezet)
    const echt = progressie.getLidProgressie.bind(progressie);
    let keer = 0;
    progressie.getLidProgressie = async (guid, comp) => {
        if (keer++ === 0) {
            nep.progressie.push({ID: 88, GUID: randomUUID(), LID_ID: 1, COMPETENTIE_ID: 416, INSTRUCTEUR_ID: 8});
            return [];
        }
        return echt(guid, comp);
    };
    await verwerkSheet();
    assert.equal(google.status(2), `${STATUS.alGedaan} 88`);
    assert.equal(google.mails.length, 1);
});

test('onbekend tabblad: melding, er wordt niets gelezen', async () => {
    const r = await verwerkSheet({...SHEET, tabName: 'Bestaat niet'});
    assert.equal(r.bericht, 'Tabblad is onbekend');
    assert.match(r.details[0], /tabblad "Bestaat niet" bestaat niet \(wel: "Formulierreacties 1"\)/);
    assert.equal(google.getCellsAanroepen, 0);
});

test('zonder tabName het eerste tabblad; spreadsheet zonder tabbladen geeft een melding', async () => {
    google.kolommen.B = ['piet@example.org'];
    await verwerkSheet({...SHEET, tabName: undefined});
    assert.match(google.status(2)!, /^ID=\d+$/);

    google.tabs = [];
    const r = await verwerkSheet({...SHEET, tabName: undefined});
    assert.equal(r.bericht, 'Tabblad is onbekend');
});

test('ledenlijst: tweede keer met HASH, 304 houdt de bewaarde lijst', async () => {
    const eerste = await leden.getLeden();
    const tweede = await leden.getLeden();
    assert.equal(tweede, eerste);
    const verzoeken = nep.verzoeken.filter((v) => v.pad === '/api/Leden/GetObjects');
    assert.deepEqual(verzoeken.map((v) => v.query), [{}, {HASH: 'hash-1'}]);
});

test('scheduler: een fout in één sheet stopt de volgende sheets niet', async () => {
    const map = fs.mkdtempSync(path.join(os.tmpdir(), 'gsheet2helios-'));
    const bestand = path.join(map, 'sheets.json');
    fs.writeFileSync(bestand, JSON.stringify([
        {...SHEET, naam: 'Kapot', spreadsheetId: 'kapot'},
        {...SHEET, naam: 'Fout in config', competentie: 'abc'},
        {...SHEET, naam: 'Goed', competentie: '416'},
    ]));
    process.env.GOOGLE_SHEETS_CONFIG = bestand;
    try {
        google.kolommen.B = ['piet@example.org'];
        const echt = google.getTabs.bind(google);
        google.getTabs = async (id?: string) => {
            if (id === 'kapot') throw new Error('Google API fout');
            return echt();
        };
        const scheduler = new VerwerkScheduler(login, leden, verwerk);
        const r = await scheduler.processProgressie();
        assert.deepEqual(r.map((s) => s.naam), ['Kapot', 'Goed']);
        assert.match(r[0].bericht, /Google API fout/);
        assert.match(google.status(2)!, /^ID=\d+$/);
    } finally {
        fs.rmSync(map, {recursive: true, force: true});
    }
});

test('onderwerp met niet-ASCII tekens wordt RFC 2047 gecodeerd', () => {
    assert.equal(codeerHeader('Theorietoets Arcus'), 'Theorietoets Arcus');

    const onderwerp = 'Verklaring één – DDWV';
    const gecodeerd = codeerHeader(onderwerp);
    assert.match(gecodeerd, /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    const decodeer = (s: string) => s.split('\r\n ').map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
    assert.equal(decodeer(gecodeerd), onderwerp);

    const lang = 'Ééééé '.repeat(20);
    const woorden = codeerHeader(lang).split('\r\n ');
    assert.ok(woorden.length > 1);
    assert.ok(woorden.every((w) => w.length <= 75));
    assert.equal(decodeer(codeerHeader(lang)), lang);
});

test('het bericht naar Gmail heeft een lege regel tussen headers en HTML', () => {
    const g = Object.create(GoogleService.prototype) as GoogleService;
    const bericht = g.maakBericht('piet@example.org', 'Vinkje é', '<html></html>');
    const [headers, html] = bericht.split('\r\n\r\n');
    assert.match(headers, /^Subject: =\?UTF-8\?B\?/m);
    assert.match(headers, /Content-Type: text\/html; charset=UTF-8/);
    assert.equal(html, '<html></html>');
});
