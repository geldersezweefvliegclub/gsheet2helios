// Test van het ingelogd blijven bij Helios.js tegen een nep Helios.js api:
// inloggen → 401 → refresh → opnieuw proberen, refresh geweigerd → opnieuw inloggen, en verwerkingen die de sessie hergebruiken
import {test, before, after, beforeEach} from 'node:test';
import * as assert from 'node:assert/strict';
import {createServer, IncomingMessage, Server, ServerResponse} from 'node:http';
import {AddressInfo} from 'node:net';
import {Logger} from '@nestjs/common';
import {APIService} from '../src/helios/services/api.service';
import {LoginService} from '../src/helios/services/login.service';
import { gezondheidProbleem } from '../src/mqtt/gezondheid';

Logger.overrideLogger(false);

// toestand van de nep Helios.js api
const nep = {
    logins: 0,
    refreshes: 0,
    teller: 0,
    geldigeTokens: new Set<string>(),
    geldigeRefresh: new Set<string>(),
    weigerRefresh: false,
    verzoeken: [] as string[],
    loginQueries: [] as string[],
    bodies: [] as { contentType?: string; body: string }[],
};

function nieuweTokens(res: ServerResponse): void {
    nep.teller++;
    const access = `access-${nep.teller}`;
    const refresh = `refresh-${nep.teller}`;
    nep.geldigeTokens.add(access);
    nep.geldigeRefresh.add(refresh);
    res.setHeader('Set-Cookie', [`Refresh=${refresh}; Path=/; HttpOnly; SameSite=Strict`]);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({Authentication: {AccessToken: access, ExpiresInMs: 3600000}}));
}

async function behandel(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://x');
    const pad = url.pathname;
    nep.verzoeken.push(`${req.method} ${pad}`);
    const auth = req.headers.authorization ?? '';

    if (req.method === 'GET' && pad === '/api/Login/Login') {
        nep.loginQueries.push(url.search);
        const verwacht = `Basic ${Buffer.from('koppeling:geheim').toString('base64')}`;
        if (auth !== verwacht) { res.statusCode = 401; return void res.end(); }
        nep.logins++;
        return nieuweTokens(res);
    }
    if (req.method === 'POST' && pad === '/api/Login/refresh') {
        nep.refreshes++;
        const cookie = /(?:^|;\s*)Refresh=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
        if (nep.weigerRefresh || !cookie || !nep.geldigeRefresh.has(cookie)) { res.statusCode = 401; return void res.end(); }
        nep.geldigeRefresh.delete(cookie);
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

let server: Server;
let api: APIService;
let login: LoginService;

before(async () => {
    server = createServer((req, res) => void behandel(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    process.env.HELIOS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    process.env.HELIOS_USERNAME = 'koppeling';
    process.env.HELIOS_PASSWORD = 'geheim';
});

after(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
    Object.assign(nep, {logins: 0, refreshes: 0, weigerRefresh: false, verzoeken: [], loginQueries: [], bodies: []});
    nep.geldigeTokens.clear();
    nep.geldigeRefresh.clear();
    api = new APIService();
    login = new LoginService(api);
});

const haalLeden = async () => (await api.get('Leden/GetObjects', {MAX: 9999})).json() as Promise<{ dataset: unknown[] }>;

test('login gebruikt Authentication.AccessToken en stuurt geen token parameter', async () => {
    assert.equal(await login.login(), true);
    assert.equal(login.isIngelogd(), true);
    assert.deepEqual(nep.loginQueries, ['']);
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

test('401 → refresh → request opnieuw versturen', async () => {
    await login.login();
    nep.geldigeTokens.clear();   // access token verlopen
    const data = await haalLeden();
    assert.equal(data.dataset.length, 1);
    assert.equal(nep.refreshes, 1);
    assert.equal(nep.logins, 1);
    assert.deepEqual(nep.verzoeken.slice(-3), ['GET /api/Leden/GetObjects', 'POST /api/Login/refresh', 'GET /api/Leden/GetObjects']);
});

test('gelijktijdige 401s delen één refresh', async () => {
    await login.login();
    nep.geldigeTokens.clear();
    await Promise.all([haalLeden(), haalLeden(), haalLeden()]);
    assert.equal(nep.refreshes, 1);
    assert.equal(nep.logins, 1);
});

test('refresh geweigerd → opnieuw inloggen → request opnieuw versturen', async () => {
    await login.login();
    nep.geldigeTokens.clear();
    nep.weigerRefresh = true;
    const data = await haalLeden();
    assert.equal(data.dataset.length, 1);
    assert.equal(nep.refreshes, 1);
    assert.equal(nep.logins, 2);
});

test('vernieuwSessie vernieuwt met het refresh token, het nieuwe refresh token wordt bewaard', async () => {
    await login.login();
    assert.equal(await login.vernieuwSessie(), true);
    assert.equal(await login.vernieuwSessie(), true);   // het eerste refresh token is nu ongeldig
    assert.equal(nep.refreshes, 2);
    assert.equal(nep.logins, 1);
    await haalLeden();
});

test('vernieuwSessie logt opnieuw in als vernieuwen geweigerd wordt', async () => {
    await login.login();
    nep.weigerRefresh = true;
    assert.equal(await login.vernieuwSessie(), true);
    assert.equal(nep.logins, 2);
});

test('vernieuwSessie zonder sessie logt in (er is nog geen refresh token)', async () => {
    assert.equal(await login.vernieuwSessie(), true);
    assert.equal(nep.logins, 1);
    assert.equal(nep.refreshes, 0);
    assert.equal(login.isIngelogd(), true);
});

test('bewaakSessie logt in zonder sessie en doet niets met een sessie', async () => {
    await login.bewaakSessie();
    assert.equal(nep.logins, 1);
    await login.bewaakSessie();
    assert.equal(nep.logins, 1);
    assert.equal(nep.refreshes, 0);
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
    process.env.HELIOS_PASSWORD = 'fout';
    await assert.rejects(login.login());
    assert.equal(login.isIngelogd(), false);
    process.env.HELIOS_PASSWORD = 'geheim';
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
