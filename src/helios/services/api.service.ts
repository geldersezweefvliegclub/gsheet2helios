import {Injectable, Logger} from "@nestjs/common";

export interface KeyValueArray {
   [key: string]: string | number | boolean
}

const TOKEN_MARGE_MS = 30_000;   // token 30 seconden voor het verlopen al als verlopen beschouwen

// Verloopmoment (ms) uit de exp claim van een JWT, null als het token geen leesbare exp heeft
function leesVerloopmoment(token: string): number | null {
    try {
        const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp;
        return typeof exp === 'number' ? exp * 1000 : null;
    } catch {
        return null;
    }
}

@Injectable()
export class APIService {
    private readonly logger = new Logger(APIService.name);
    private readonly URL: string;
    private BearerToken: string | undefined = undefined;
    private tokenVerlooptOp: number | null = null;   // verloopmoment van het access token (ms), uit de JWT

    // inloggen (LoginService.forceerLogin), wordt door de LoginService geregistreerd
    private herlogin?: () => Promise<boolean>;

    // lopend herstel van de sessie, gedeeld door gelijktijdige aanroepen die allemaal een 401 kregen
    private herstel: Promise<boolean> | null = null;

    constructor() {
        // url van de Helios.js api (HELIOS_URL in .env)
        const url = process.env.HELIOS_URL;
        if (!url) {
            throw new Error('HELIOS_URL niet gezet');
        }
        this.URL = url.endsWith('/') ? url : `${url}/`;
        this.logger.log(`HELIOS_URL: ${this.URL}`);
    }

    // opslaan van het token dat we met inloggen hebben verkregen, zonder token het token vergeten
    async setBearerToken(token?: string): Promise<void> {
        this.zetToken(token);
    }

    // Hebben we een access token dat nog niet verlopen is? Een verlopen token wordt hier vergeten.
    hasBearerToken(): boolean {
        this.tokenVerlopen();
        return !!this.BearerToken;
    }

    // Is het token verlopen (of verloopt het binnen TOKEN_MARGE_MS)? Dan het token vergeten en true teruggeven.
    private tokenVerlopen(): boolean {
        if (!this.BearerToken || this.tokenVerlooptOp === null || Date.now() < this.tokenVerlooptOp - TOKEN_MARGE_MS) {
            return false;
        }
        this.BearerToken = undefined;
        this.tokenVerlooptOp = null;
        this.logger.verbose('Access token verlopen');
        return true;
    }

    // Token opslaan, met het verloopmoment uit de exp claim van de JWT (Helios.js tekent hem, wij lezen hem alleen)
    private zetToken(token?: string): void {
        this.BearerToken = token || undefined;
        this.tokenVerlooptOp = token ? leesVerloopmoment(token) : null;
    }

    setHerlogin(herlogin: () => Promise<boolean>): void {
        this.herlogin = herlogin;
    }

    // Het access token is verlopen of ongeldig (401): opnieuw inloggen. Gelijktijdige aanroepen delen één poging.
    private herstelSessie(): Promise<boolean> {
        if (!this.herstel) {
            this.herstel = (async () => {
                this.logger.warn('Helios-sessie verlopen, opnieuw inloggen...');
                return this.herlogin ? await this.herlogin() : false;
            })().finally(() => this.herstel = null);
        }
        return this.herstel;
    }

    async get(url: string, params?: KeyValueArray, headers?: Headers): Promise<Response> {
        return this.request('GET', url, undefined, params, headers);
    }

    // Aanroepen post request om het aanmaken van nieuw record
    // Dit is een string voor JSON, of FormData voor foto's
    async post(url: string, body: string | FormData, headers?: Headers): Promise<Response> {
        return this.request('POST', url, body, undefined, this.jsonHeaders(body, headers));
    }

    // Aanroepen put request om record te wijzigen
    async put(url: string, body: string, headers?: Headers): Promise<Response> {
        return this.request('PUT', url, body, undefined, this.jsonHeaders(body, headers));
    }

    // Aanroepen delete request om record te verwijderen
    async delete(url: string, params: KeyValueArray): Promise<void> {
        await this.request('DELETE', url, undefined, params);
    }

    // Aanroepen patch request om verwijderen record ongedaan te maken
    async patch(url: string, params: KeyValueArray): Promise<void> {
        await this.request('PATCH', url, undefined, params);
    }

    // Een string body is JSON; zonder Content-Type leest Helios.js (NestJS) de body niet
    private jsonHeaders(body: string | FormData, headers?: Headers): Headers {
        const apiHeaders = headers ?? new Headers();
        if (typeof body === 'string' && !apiHeaders.has('Content-Type')) {
            apiHeaders.set('Content-Type', 'application/json');
        }
        return apiHeaders;
    }

    // Verstuur het request met het bearer token. Krijgen we een 401 terwijl we ons eigen token meestuurden, dan de
    // sessie herstellen (opnieuw inloggen) en het request één keer opnieuw versturen. Niet voor de
    // Login/ endpoints zelf: daar hoort geen token bij.
    // Iedere 2xx status is goed (Helios.js geeft 201 bij POST SaveObject, 204 bij DELETE, 202 bij PATCH).
    private async request(method: string, endpoint: string, body?: string | FormData,
                          params?: KeyValueArray, headers?: Headers): Promise<Response> {
        const apiHeaders = headers ?? new Headers();
        const loginEndpoint = endpoint.toLowerCase().startsWith('login/');
        // verlopen token (of herstel al bezig): eerst de sessie herstellen (opnieuw inloggen), scheelt een 401
        if (!apiHeaders.has('Authorization') && !loginEndpoint && (this.tokenVerlopen() || this.herstel)) {
            await this.herstelSessie();
        }
        const eigenBearer = !loginEndpoint && !apiHeaders.has('Authorization') && !!this.BearerToken;
        const verstuurdToken = this.BearerToken;
        if (eigenBearer) {
            apiHeaders.set('Authorization', `Bearer ${this.BearerToken}`);
        }

        const url = new URL(endpoint, this.URL);
        Object.entries(params ?? {}).forEach(([key, value]) => {
            if (value !== undefined) {
                url.searchParams.set(key, String(value));
            }
        });

        this.logger.debug(`${method} ${url.toString()}`);

        let response = await this.verstuur(method, url, apiHeaders, body);

        // is het token intussen al vernieuwd (door een gelijktijdige aanroep), dan direct opnieuw proberen
        if (response.status === 401 && eigenBearer && !loginEndpoint &&
            (this.BearerToken !== verstuurdToken || await this.herstelSessie())) {
            this.logger.verbose(`Opnieuw: ${method} ${url.toString()}`);
            apiHeaders.set('Authorization', `Bearer ${this.BearerToken}`);
            response = await this.verstuur(method, url, apiHeaders, body);
        }

        if (!response.ok) {
            this.handleError(response);
        }
        return response;
    }

    private verstuur(method: string, url: URL, headers: Headers, body?: string | FormData): Promise<Response> {
        return fetch(url, {
            method,
            headers,
            body,
            credentials: 'include'
        });
    }

    // Vul custom error met http status code en de beschrijving uit X-Error-Message
    private handleError(response: Response): never {
        const beschrijving = response.headers.get('X-Error-Message')      // Helios implementatie foutmelding

        const error: any = {
            responseCode: response.status,
            beschrijving: beschrijving
        }

        const errorMsg = `API call failed with status ${response.status} ${response.statusText} ${beschrijving}`;
        if (response.status !== 304) {
            this.logger.error(errorMsg);
        }
        throw error;
    }
}
