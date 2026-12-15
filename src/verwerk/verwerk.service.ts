import {HttpStatus, Injectable, Logger} from '@nestjs/common';
import {GoogleService} from '../google/google.service';
import {VerwerkDto} from "./dto/verwerk.dto";
import {foutTekst, isHeliosFout, Progressie, ProgressieService} from "../helios/services/progressie.service";
import {Lid} from "../helios/services/leden.service";
import * as fs from "node:fs";

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

// de statussen die gsheet2helios in de statuskolom schrijft
export const STATUS = {
   geenEmail: 'Geen email',
   ongeldigEmail: 'Ongeldig email adres',
   geenLid: 'Geen lid gevonden',
   teveelLeden: 'Teveel leden gevonden',
   alGedaan: 'Lid heeft al progressie',
   geenScore: 'Geen score',
   ongeldigeScore: 'Ongeldige score',
   onvoldoende: 'Score onvoldoende',
};

export interface myResponse
{
   naam?: string;
   code: string;
   bericht: string;
   details: string[];
}

// uitkomst van één regel
type Uitkomst = 'gezet' | 'status' | 'overgeslagen';

// gegevens van de sheet die bij iedere regel nodig zijn
interface SheetContext
{
   input: VerwerkDto;
   tabTitle: string;
   leden: Lid[];
   base64img: string;
   response: myResponse;
}

// Het Google Workspace domein van de club, voor het GMAIL veld van een lid (alleen de gebruikersnaam).
// GOOGLE_DOMEIN, of anders het domein van GOOGLE_ADMIN_EMAIL.
function googleDomein(): string | undefined
{
   const domein = process.env.GOOGLE_DOMEIN?.trim() || process.env.GOOGLE_ADMIN_EMAIL?.split('@')[1]?.trim();
   return domein ? domein.toLowerCase() : undefined;
}

// De e-mailadressen waarop een lid gevonden kan worden: EMAIL en het Gmail adres (GMAIL@domein)
function adressenVanLid(lid: Lid, domein: string | undefined): string[]
{
   const adressen: string[] = [];
   const email = (lid.EMAIL ?? '').trim().toLowerCase();
   if (email) adressen.push(email);

   const gmail = (lid.GMAIL ?? '').trim().toLowerCase();
   if (gmail.includes('@')) adressen.push(gmail);
   else if (gmail && domein) adressen.push(`${gmail}@${domein}`);
   return adressen;
}

// "36 / 40" (Google formulier in toetsmodus) of alleen "36"
function leesScore(waarde: string): { score: number, max?: number } | undefined
{
   const m = /^(\d+)\s*(?:\/\s*(\d+))?$/.exec(waarde.trim());
   return m ? {score: parseInt(m[1], 10), max: m[2] !== undefined ? parseInt(m[2], 10) : undefined} : undefined;
}

@Injectable()
export class VerwerkService
{
   private readonly logger = new Logger(VerwerkService.name);

   // wachttijd na iedere regel met een lid-zoekactie, zodat Google en Helios niet overspoeld worden
   pauzeMs = 1000;

   // map met de templates van de e-mails
   templateMap = './templates';

   constructor(
      private readonly google: GoogleService,
      private progessieService: ProgressieService
   )
   {
   }

   private sleep(ms: number)
   {
      return new Promise((r) => setTimeout(r, ms));
   }

   // lees een template en vul de placeholders ({naam}, {id}, {score}, ...) in
   private maakMail(template: string, base64img: string, waarden: Record<string, string | number>): string
   {
      let html = fs.readFileSync(`${this.templateMap}/${template}`, 'utf8');
      const alles: Record<string, string> = {base64img};
      Object.entries(waarden).forEach(([k, v]) => alles[k] = String(v));
      for (const [placeholder, waarde] of Object.entries(alles))
         html = html.replaceAll(`{${placeholder}}`, () => waarde);
      return html;
   }

   // Bepaal het tabblad: tabName, of het eerste tabblad. Geeft een melding als het tabblad niet bestaat.
   private async zoekTabblad(input: VerwerkDto): Promise<{ title: string, rows: number } | string>
   {
      const tabs = await this.google.getTabs(input.spreadsheetId);
      if (tabs.length === 0)
         return `Sheet ${input.naam}: de spreadsheet heeft geen tabbladen`;

      if (!input.tabName)
         return tabs[0];

      const tab = tabs.find((t) => t.title === input.tabName);
      if (!tab)
         return `Sheet ${input.naam}: tabblad "${input.tabName}" bestaat niet (wel: ${tabs.map((t) => `"${t.title}"`).join(', ')})`;
      return tab;
   }

   async sheet2Vinkje(leden: Lid[], input: VerwerkDto): Promise<myResponse>
   {
      const tab = await this.zoekTabblad(input);
      if (typeof tab === 'string')
      {
         this.logger.warn(tab);
         return {
            code: HttpStatus.FAILED_DEPENDENCY.toString(),
            bericht: 'Tabblad is onbekend',
            details: [tab],
         }
      }
      const tabTitle = tab.title;
      const rows = tab.rows;

      if (rows <= 1)    // rij 1 = headers
      {
         return {
            code: HttpStatus.CONTINUE.toString(),
            bericht: 'Geen data te verwerken',
            details: ['rows <= 1'],
         }
      }

      const emailRange = `${input.emailKolom}2:${input.emailKolom}${rows}`;
      const emailArray = await this.google.getCells(input.spreadsheetId, tabTitle, emailRange);

      if (emailArray === undefined)
      {
         return {
            code: HttpStatus.CONTINUE.toString(),
            bericht: 'Geen data te verwerken',
            details: [`geen e-mailadressen, range=${emailRange}`]
         }
      }

      const statusRange = `${input.statusKolom}2:${input.statusKolom}${rows}`;
      const statusArray = await this.google.getCells(input.spreadsheetId, tabTitle, statusRange);

      const scoreRange = (input.scoreKolom === undefined) ? undefined : `${input.scoreKolom}2:${input.scoreKolom}${rows}`;
      const scoreArray = (scoreRange === undefined) ? undefined : await this.google.getCells(input.spreadsheetId, tabTitle, scoreRange);

      // logo tbv uitsturen email.
      const base64img = fs.readFileSync(`${this.templateMap}/gezc-logo.png`, {encoding: 'base64'});

      const response: myResponse = {
         code: HttpStatus.OK.toString(),
         bericht: "",
         details: []
      }
      const ctx: SheetContext = {input, tabTitle, leden, base64img, response};

      let gezet = 0;
      let metStatus = 0;
      let fouten = 0;
      for (let row = 0; row < emailArray.length; row++)
      {
         // de regel is al eerder verwerkt als de statuscel een waarde heeft
         const status = statusArray?.[row]?.[0];
         if (status)
            continue;

         const email = emailArray[row]?.[0] ?? '';
         const score = scoreArray?.[row]?.[0] ?? '';
         try
         {
            const uitkomst = await this.verwerkRegel(ctx, row + 2, email, score);
            if (uitkomst === 'gezet')
               gezet++;
            if (uitkomst !== 'overgeslagen')
               metStatus++;
         }
         catch (e)
         {
            // de regel krijgt geen status en wordt de volgende verwerking opnieuw geprobeerd
            fouten++;
            const msg = `Fout bij cel ${input.emailKolom}${row + 2} (${email}): ${foutTekst(e)}`;
            this.logger.error(`Sheet ${input.naam}: ${msg}`);
            response.details.push(msg);
         }
      }
      response.bericht = `${gezet} competenties gezet, ${metStatus} regels verwerkt, ${fouten} fouten`
      response.code = HttpStatus.OK.toString()

      return response;
   }

   // Verwerk één regel; regel is het echte regelnummer in de sheet (regel 1 = kolomkoppen). Gooit een exception als
   // het lid of de progressie niet opgehaald kan worden, of het schrijven van de status of de competentie mislukt.
   private async verwerkRegel(ctx: SheetContext, regel: number, email: string, scoreCel: string): Promise<Uitkomst>
   {
      const {input, tabTitle, leden, base64img, response} = ctx;
      const cel = `${input.emailKolom}${regel}`;
      this.logger.verbose(`cel: ${cel}  email=${email}`);

      const schrijfStatus = (waarde: string) =>
         this.google.setCell(input.spreadsheetId, tabTitle, input.statusKolom, regel, waarde);

      if (!email)
      {
         const msg = `Geen email op regel ${regel}`
         this.logger.warn(`Sheet ${input.naam}: ${msg}`);
         response.details.push(msg);
         await schrijfStatus(STATUS.geenEmail);
         return 'status';
      }

      if (!emailRegex.test(email))
      {
         const msg = `Onjuist email formaat, cel:${cel} :${email}`
         this.logger.warn(`Sheet ${input.naam}: ${msg}`);
         response.details.push(msg);
         await schrijfStatus(STATUS.ongeldigEmail);
         return 'status';
      }

      // zoek het lid op in de ledenlijst op EMAIL of GMAIL; een lid zonder adressen telt niet mee
      const gezocht = email.trim().toLowerCase();
      const domein = googleDomein();
      const lid = leden.filter((l) => adressenVanLid(l, domein).includes(gezocht));

      let fout: { log: string, status: string } | undefined = undefined;
      let html: string | undefined = undefined;
      let resultaat: Uitkomst = 'status';

      if (lid.length === 0)
      {
         fout = {log: `Geen lid gevonden, cel:${cel} :${email}`, status: STATUS.geenLid};
         html = this.maakMail('geen-lid.html', base64img, {naam: input.naam});
      }
      else if (lid.length > 1)
      {
         const ids = lid.map((l) => l.ID).join(",");
         fout = {log: `Teveel leden gevonden cel:${cel} :${email} ${ids}`, status: `${STATUS.teveelLeden} ${ids}`};
         html = this.maakMail('meerdere-leden.html', base64img, {naam: input.naam});
      }
      else
      {
         // precies één lid: dit is wat we willen
         const progressie = await this.progessieService.getLidProgressie(lid[0].GUID, input.competentie);
         const bestaand = progressie.find((c) => c.COMPETENTIE_ID === input.competentie);
         const scoreFout = bestaand ? undefined : this.controleerScore(input, cel, scoreCel, base64img);

         if (bestaand)
         {
            fout = {log: `Lid heeft al progressie cel:${cel} :${email} ${bestaand.ID}`, status: `${STATUS.alGedaan} ${bestaand.ID}`};
            html = this.maakMail('al-gedaan.html', base64img, {naam: input.naam, id: bestaand.ID});
         }
         else if (scoreFout)
         {
            fout = scoreFout;
            html = scoreFout.html;
         }
         else
         {
            // update helios
            let record: Progressie | undefined;
            try
            {
               record = await this.progessieService.setProgressie(lid[0].ID, input.competentie);
            }
            catch (e)
            {
               // 409: het lid heeft de competentie intussen al (Helios.js uniekeProgressie)
               if (!isHeliosFout(e) || e.responseCode !== 409)
                  throw e;
               const opnieuw = await this.progessieService.getLidProgressie(lid[0].GUID, input.competentie).catch(() => []);
               const id = opnieuw.find((c) => c.COMPETENTIE_ID === input.competentie)?.ID ?? '';
               fout = {log: `Lid heeft al progressie (409) cel:${cel} :${email} ${id}`, status: `${STATUS.alGedaan} ${id}`.trim()};
               html = this.maakMail('al-gedaan.html', base64img, {naam: input.naam, id});
            }

            if (record)
            {
               await schrijfStatus("ID=" + record.ID);
               resultaat = 'gezet';

               const i = `progressie gezet ${email} ${record.ID}`
               response.details.push(i);
               this.logger.log(`Sheet ${input.naam}: ${i}`);

               html = this.maakMail('success.html', base64img, {naam: input.naam, id: record.ID});
            }
         }
      }

      if (fout)
      {
         await schrijfStatus(fout.status);
         this.logger.error(`Sheet ${input.naam}: ${fout.log}`);
         response.details.push(fout.log);
      }

      // de status staat al in de sheet; een mislukte e-mail wordt gelogd en niet opnieuw geprobeerd
      if (html)
      {
         try
         {
            await this.google.sendEmail({to: email, subject: input.naam, bodyText: html})
         }
         catch (e)
         {
            const msg = `E-mail versturen mislukt, cel:${cel} :${email}: ${foutTekst(e)}`;
            this.logger.error(`Sheet ${input.naam}: ${msg}`);
            response.details.push(msg);
         }
      }
      await this.sleep(this.pauzeMs);
      return resultaat;
   }

   // Controleer de score als de sheet een minScore heeft. Geeft undefined als de score voldoende is, anders de status
   // en (alleen bij een onvoldoende) de e-mail. Een lege of onleesbare scorecel zet de competentie niet.
   private controleerScore(input: VerwerkDto, cel: string, scoreCel: string, base64img: string):
      { log: string, status: string, html?: string } | undefined
   {
      if (input.scoreKolom === undefined || input.minScore === undefined)
         return undefined;

      if (!scoreCel)
         return {log: `Geen score in ${input.scoreKolom}, cel:${cel}`, status: STATUS.geenScore};

      const score = leesScore(scoreCel);
      if (!score)
         return {log: `Ongeldige score in ${input.scoreKolom}, cel:${cel} : ${scoreCel}`, status: STATUS.ongeldigeScore};

      if (score.score >= input.minScore)
         return undefined;

      return {
         log: `Score onvoldoende cel:${cel} : ${scoreCel}`,
         status: STATUS.onvoldoende,
         html: this.maakMail('onvoldoende.html', base64img, {naam: input.naam, score: score.score, max: score.max ?? '?'}),
      };
   }
}
