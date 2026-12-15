import {Injectable, Logger} from "@nestjs/common";
import {APIService, KeyValueArray} from "./api.service";
import {LoginService} from "./login.service";
import {foutTekst, isHeliosFout} from "./progressie.service";

/** De velden van een lid die gsheet2helios gebruikt (Leden/GetObjects) */
export interface Lid {
    ID: number;
    GUID: string;
    NAAM?: string;
    EMAIL: string | null;
    GMAIL?: string | null;      // Google gebruikersnaam (deel vóór de @) van het club domein
}

const REFRESH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

// De ledenlijst wordt alleen in het geheugen bewaard. Binnen het uur na de laatste volledige ophaalactie wordt de hash
// meegestuurd; is de lijst niet gewijzigd, dan geeft Helios.js 304 en blijft de bewaarde lijst in gebruik.
@Injectable()
export class LedenService {
    private readonly logger = new Logger(LedenService.name);
    private ledenCache: { dataset: Lid[]; hash?: string } | undefined = undefined;     // return waarde van API call
    private lastFullRefresh: number = 0;

    constructor(private readonly apiService: APIService,
                private readonly loginService: LoginService) {}

    // De ledenlijst. Lukt ophalen niet, dan de bewaarde lijst (undefined als er nog geen lijst is).
    async getLeden(): Promise<Lid[] | undefined> {
        // kunnen alleen data ophalen als we ingelogd zijn, anders de bewaarde lijst
        if (!this.loginService.isIngelogd()) {
            return this.ledenCache?.dataset;
        }

        const getParams: KeyValueArray = {};
        const now = Date.now();
        const includeHash = (now - this.lastFullRefresh) < REFRESH_INTERVAL_MS;

        // ieder uur altijd volledig ophalen, anders alleen als hash is veranderd
        if (includeHash && this.ledenCache?.hash !== undefined) {
            getParams['HASH'] = this.ledenCache.hash;
        }

        try {
            const response: Response = await this.apiService.get('Leden/GetObjects', getParams);
            const data = await response.json();
            if (!Array.isArray(data?.dataset)) {
                throw new Error('Leden/GetObjects gaf geen dataset');
            }
            this.ledenCache = data;
            if (!includeHash) this.lastFullRefresh = now;
        } catch (e: unknown) {
            if (!(isHeliosFout(e) && e.responseCode === 304)) { // 304: de lijst in Helios is gelijk aan de bewaarde lijst
                this.logger.error(`Leden ophalen mislukt: ${foutTekst(e)}`);
            }
        }
        return this.ledenCache?.dataset;
    }
}
