// Eén sheet uit sheets.json (GOOGLE_SHEETS_CONFIG), na controle door leesSheets()
export interface VerwerkDto
{
   naam: string;
   spreadsheetId: string;
   tabName?: string;          // leeg of weggelaten = het eerste tabblad
   emailKolom: string;
   statusKolom: string;
   competentie: number;       // ID van de competentie; in sheets.json mag het ook een string met een getal zijn ("416")
   scoreKolom?: string;
   minScore?: number;
}

export interface SheetsResultaat
{
   sheets: VerwerkDto[];
   fouten: string[];          // per afgekeurde sheet een melding
}

const KOLOM = /^[A-Z]{1,3}$/i;

// een geheel getal, als getal of als string ("416"); anders undefined
function geheelGetal(waarde: unknown): number | undefined
{
   if (typeof waarde === 'number' && Number.isInteger(waarde))
      return waarde;
   if (typeof waarde === 'string' && /^\s*\d+\s*$/.test(waarde))
      return parseInt(waarde, 10);
   return undefined;
}

// Controleer één sheet uit sheets.json. Geeft de sheet (met competentie en minScore als getal) of een foutmelding.
export function controleerSheet(ruw: unknown, index: number): VerwerkDto | string
{
   if (ruw === null || typeof ruw !== 'object' || Array.isArray(ruw))
      return `sheet ${index + 1}: geen object`;

   const s = ruw as Record<string, unknown>;
   const naam = typeof s.naam === 'string' && s.naam.trim() ? s.naam.trim() : undefined;
   const wie = `sheet ${index + 1}${naam ? ` (${naam})` : ''}`;
   const fouten: string[] = [];

   if (!naam)
      fouten.push('naam ontbreekt');
   if (typeof s.spreadsheetId !== 'string' || !s.spreadsheetId.trim())
      fouten.push('spreadsheetId ontbreekt');
   if (s.tabName !== undefined && s.tabName !== null && typeof s.tabName !== 'string')
      fouten.push('tabName moet tekst zijn');
   if (typeof s.emailKolom !== 'string' || !KOLOM.test(s.emailKolom))
      fouten.push(`emailKolom moet een kolomletter zijn (${JSON.stringify(s.emailKolom)})`);
   if (typeof s.statusKolom !== 'string' || !KOLOM.test(s.statusKolom))
      fouten.push(`statusKolom moet een kolomletter zijn (${JSON.stringify(s.statusKolom)})`);

   const competentie = geheelGetal(s.competentie);
   if (competentie === undefined || competentie <= 0)
      fouten.push(`competentie moet het ID (getal) van een competentie zijn (${JSON.stringify(s.competentie)})`);

   const heeftScoreKolom = s.scoreKolom !== undefined && s.scoreKolom !== null && s.scoreKolom !== '';
   if (heeftScoreKolom && (typeof s.scoreKolom !== 'string' || !KOLOM.test(s.scoreKolom)))
      fouten.push(`scoreKolom moet een kolomletter zijn (${JSON.stringify(s.scoreKolom)})`);

   let minScore: number | undefined;
   if (s.minScore !== undefined && s.minScore !== null && s.minScore !== '')
   {
      minScore = geheelGetal(s.minScore);
      if (minScore === undefined)
         fouten.push(`minScore moet een geheel getal zijn (${JSON.stringify(s.minScore)})`);
      else if (!heeftScoreKolom)
         fouten.push('minScore zonder scoreKolom');
   }

   if (fouten.length > 0)
      return `${wie}: ${fouten.join(', ')}`;

   return {
      naam: naam!,
      spreadsheetId: (s.spreadsheetId as string).trim(),
      tabName: typeof s.tabName === 'string' && s.tabName.trim() ? s.tabName : undefined,
      emailKolom: (s.emailKolom as string).toUpperCase(),
      statusKolom: (s.statusKolom as string).toUpperCase(),
      competentie: competentie!,
      scoreKolom: heeftScoreKolom ? (s.scoreKolom as string).toUpperCase() : undefined,
      minScore,
   };
}

// Controleer de inhoud van sheets.json (al geparsed). Goede sheets worden verwerkt, foute sheets overgeslagen.
export function leesSheets(inhoud: unknown): SheetsResultaat
{
   if (!Array.isArray(inhoud))
      return {sheets: [], fouten: ['sheets.json moet een lijst (JSON array) met sheets zijn']};

   const resultaat: SheetsResultaat = {sheets: [], fouten: []};
   inhoud.forEach((ruw, index) =>
   {
      const sheet = controleerSheet(ruw, index);
      if (typeof sheet === 'string')
         resultaat.fouten.push(sheet);
      else
         resultaat.sheets.push(sheet);
   });
   return resultaat;
}
