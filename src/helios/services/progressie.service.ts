import {Injectable} from "@nestjs/common";
import {APIService, KeyValueArray} from "./api.service";

/** Een progressie record zoals Helios.js het teruggeeft (Progressie/GetObjects en Progressie/SaveObject) */
export interface Progressie {
    ID: number;
    GUID: string;
    LID_ID: number;
    COMPETENTIE_ID: number;
    INSTRUCTEUR_ID?: number;
}

/** Fout van de Helios.js api, zie APIService.handleError */
export interface HeliosFout {
    responseCode: number;
    beschrijving: string | null;
}

export function isHeliosFout(e: unknown): e is HeliosFout {
    return typeof e === 'object' && e !== null && typeof (e as HeliosFout).responseCode === 'number';
}

// Leesbare tekst van een fout, voor de log
export function foutTekst(e: unknown): string {
    if (isHeliosFout(e)) {
        return `Helios.js ${e.responseCode}${e.beschrijving ? ` ${e.beschrijving}` : ''}`;
    }
    return (e as Error)?.message ?? String(e);
}

@Injectable()
export class ProgressieService {
    constructor(private readonly apiService: APIService) {}

    // De (niet verwijderde) progressie van het lid voor deze competentie. Helios.js wijst het lid aan met de GUID
    // (LID_GUID, een LID_ID weigert Helios.js met 400); IN beperkt de lijst tot deze competentie. Zonder LID_GUID zou
    // Helios.js de progressie van het eigen account geven, daarom is de GUID verplicht.
    // Gooit een exception als het ophalen mislukt.
    async getLidProgressie(lidGuid: string, competentie: number): Promise<Progressie[]> {
        if (!lidGuid) {
            throw new Error('Lid heeft geen GUID');
        }
        const getParams: KeyValueArray = {
            LID_GUID: lidGuid,
            IN: competentie,
        };
        const response: Response = await this.apiService.get('Progressie/GetObjects', getParams);
        const data = await response.json() as { dataset?: Progressie[] };
        if (!Array.isArray(data?.dataset)) {
            throw new Error('Progressie/GetObjects gaf geen dataset');
        }
        return data.dataset;
    }

    // Voeg een progressie record toe (POST Progressie/SaveObject). De body bevat de integer foreign keys LID_ID en
    // COMPETENTIE_ID (CreateOperProgressieDto); INSTRUCTEUR_ID vult Helios.js met het ID van het account van deze
    // koppeling. Gooit een exception als het toevoegen mislukt, bijv. 409 als het lid de competentie al heeft.
    async setProgressie(lidId: number, competentie: number): Promise<Progressie> {
        const record = {LID_ID: lidId, COMPETENTIE_ID: competentie};
        const response: Response = await this.apiService.post('Progressie/SaveObject', JSON.stringify(record));
        return await response.json() as Progressie;
    }
}
