// Test van het ingelogd blijven bij Helios.js tegen een nep Helios.js api:
// inloggen met de sleutel (Login/Systeem), 401 → opnieuw inloggen → opnieuw proberen, en verwerkingen die de sessie hergebruiken
import {test, before, after, beforeEach} from 'node:test';
import * as assert from 'node:assert/strict';
import {createServer, IncomingMessage, Server, ServerResponse} from 'node:http';
import {AddressInfo} from 'node:net';
import {Logger} from '@nestjs/common';
import {APIService} from '../src/helios/services/api.service';
import {LoginService} from '../src/helios/services/login.service';
import { gezondheidProbleem } from '../src/mqtt/gezondheid';
import { maakTestSleutel } from './nep-sleutel';

Logger.overrideLogger(false);

// toestand van de nep Helios.js api
const nep = {
    logins: 0,
    teller: 0,
    geldigeTokens: new Set<string>(),
    verzoeken: [] as string[],
    bodies: [] as { contentType?: string; body: string }[],
};

function nieuweTokens(res: ServerResponse): void {
    nep.teller++;
    const access = `access-${nep.teller}`;
    nep.geldigeTokens.add(access);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({Authentication: {AccessToken: access, ExpiresInMs: 3600000}}));
}

async function behandel(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://x');
    const pad = url.pathname;
    nep.verzoeken.push(`${req.method} ${pad}`);
    const auth = req.headers.authorization ?? '';

    if (req.method === 'POST' && pad === '/api/Login/Systeem') {
        let body = '';
        for await (const deel of req) body += deel;
        if (auth || !sleutel.geldig(body)) { res.statusCode = 401; return void res.end(); }
        nep.logins++;
        return nieuweTokens(res);
    }
    // overige endpoints vereisen een geldig bearer token
    const token = auth.startsWith('Bearer ') ? auth.substring(7) : '';
    if (!nep.geldigeTokens.has(token)) { res.statusCode = 401; return void res.end(); }

    if (req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        nep.bodies.push({contentType: req.headers['content-type'], body});
        res.statusCode = 201;   // Helios.js POST SaveObject
        res.setHeader('Content-Type', 'application/json');
        return void res.end(body);
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({dataset: [{ID: 1}]}));
}

const sleutel = maakTestSleutel();
let server: Server;
let api: APIService;
let login: LoginService;

before(async () => {
    server = createServer((req, res) => void behandel(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    process.env.HELIOS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    process.env.HELIOS_USERNAME = 'koppeling';
    process.env.HELIOS_SLEUTEL_PATH = sleutel.pad;
});

after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    sleutel.opruimen();
});

beforeEach(() => {
    Object.assign(nep, {logins: 0, verzoeken: [], bodies: []});
    nep.geldigeTokens.clear();
    api = new APIService();
    login = new LoginService(api);
});

const haalLeden = async () => (await api.get('Leden/GetObjects', {MAX: 9999})).json() as Promise<{ dataset: unknown[] }>;

test('login met een verklaring, gebruikt Authentication.AccessToken', async () => {
    assert.equal(await login.login(), true);
    assert.equal(login.isIngelogd(), true);
    const data = await haalLeden();   // werkt alleen met het access token uit Authentication.AccessToken
    assert.equal(data.dataset.length, 1);
});

test('verwerking met bestaande sessie logt niet opnieuw in', async () => {
    await login.login();
    await haalLeden();
    await login.login();
    await haalLeden();
    assert.equal(nep.logins, 1);
    assert.equal(login.isIngelogd(), true);
});

test('gelijktijdige aanroepen delen één login', async () => {
    await Promise.all([login.login(), login.login(), login.login()]);
    assert.equal(nep.logins, 1);
});

test('401 → opnieuw inloggen → request opnieuw versturen', async () => {
    await login.login();
    nep.geldigeTokens.clear();   // access token verlopen
    const data = await haalLeden();
    assert.equal(data.dataset.length, 1);
    assert.equal(nep.logins, 2);
    assert.deepEqual(nep.verzoeken.slice(-3), ['GET /api/Leden/GetObjects', 'POST /api/Login/Systeem', 'GET /api/Leden/GetObjects']);
});

test('gelijktijdige 401s delen één login', async () => {
    await login.login();
    nep.geldigeTokens.clear();
    await Promise.all([haalLeden(), haalLeden(), haalLeden()]);
    assert.equal(nep.logins, 2);
});

test('vernieuwSessie haalt iedere keer een nieuw access token op', async () => {
    await login.login();
    assert.equal(await login.vernieuwSessie(), true);
    assert.equal(await login.vernieuwSessie(), true);
    assert.equal(nep.logins, 3);
    await haalLeden();
});

test('vernieuwSessie zonder sessie logt in', async () => {
    assert.equal(await login.vernieuwSessie(), true);
    assert.equal(nep.logins, 1);
    assert.equal(login.isIngelogd(), true);
});

test('bewaakSessie logt in zonder sessie en doet niets met een sessie', async () => {
    await login.bewaakSessie();
    assert.equal(nep.logins, 1);
    await login.bewaakSessie();
    assert.equal(nep.logins, 1);
});

test('opstarten logt in; zonder sessie is de applicatie niet gezond', async () => {
    login.onApplicationBootstrap();
    try {
        assert.equal(gezondheidProbleem(), 'Geen sessie met Helios');   // inloggen loopt nog
        await login.bewaakSessie();                                        // deelt de lopende login
        assert.equal(nep.logins, 1);
        assert.equal(gezondheidProbleem(), null);
    } finally {
        login.onApplicationShutdown();
    }
    assert.equal(gezondheidProbleem(), null);   // controle na afsluiten verwijderd
});

test('mislukte login gooit een fout, de volgende verwerking probeert opnieuw', async () => {
    process.env.HELIOS_SLEUTEL_PATH = sleutel.anderPad;
    await assert.rejects(login.login());
    assert.equal(login.isIngelogd(), false);
    process.env.HELIOS_SLEUTEL_PATH = sleutel.pad;
    await login.login();
    assert.equal(nep.logins, 1);
    assert.equal(login.isIngelogd(), true);
});

test('post stuurt JSON met Content-Type en accepteert 201', async () => {
    await login.login();
    const response = await api.post('Progressie/SaveObject', JSON.stringify({LID_ID: 1, COMPETENTIE_ID: 2}));
    assert.deepEqual(await response.json(), {LID_ID: 1, COMPETENTIE_ID: 2});
    assert.equal(nep.bodies[0].contentType, 'application/json');
});
