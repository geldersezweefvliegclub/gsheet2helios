import { Injectable, Logger } from '@nestjs/common';
import { Cronjob } from '../cron/cronjob';
import { leesSheets, VerwerkDto } from './dto/verwerk.dto';
import { myResponse, VerwerkService } from './verwerk.service';
import fs from 'node:fs';
import { LedenService } from '../helios/services/leden.service';
import { LoginService } from '../helios/services/login.service';
import { foutTekst } from '../helios/services/progressie.service';

// standaard: iedere 15 minuten van 06:00 tot en met 23:45, januari tot en met oktober
export const CRON_TRIGGER_STANDAARD = '*/15 6-23 * 1-10 *';
export const CRON_TIMEZONE_STANDAARD = 'Europe/Amsterdam';

// @Cron leest process.env als deze module geladen wordt; .env is dan al ingelezen door src/env.ts (zie main.ts)
export const CRON_TRIGGER = process.env.CRON_TRIGGER || CRON_TRIGGER_STANDAARD;
export const CRON_TIMEZONE = process.env.CRON_TIMEZONE || CRON_TIMEZONE_STANDAARD;

@Injectable()
export class VerwerkScheduler {
  private readonly logger = new Logger(VerwerkScheduler.name);
  private sheets: VerwerkDto[] = [];
  private isInitialized = false;
  private bezig = false;   // een verwerking die langer duurt dan het cron interval niet dubbel starten

  constructor(
    private loginService: LoginService,
    private ledenService: LedenService,
    private readonly svc: VerwerkService,
  ) {
    this.initializeSheets();
  }

  private initializeSheets() {
    try {
      const fileContent = fs.readFileSync(process.env.GOOGLE_SHEETS_CONFIG!, 'utf-8');
      const {sheets, fouten} = leesSheets(JSON.parse(fileContent));
      fouten.forEach((fout) => this.logger.error(`Fout in ${process.env.GOOGLE_SHEETS_CONFIG}, sheet wordt overgeslagen: ${fout}`));
      this.sheets = sheets;
      this.isInitialized = true;
      this.logger.log(`Initialized with ${this.sheets.length} sheets`);
    } catch (error) {
      this.logger.error(`Failed to initialize sheets configuration: ${foutTekst(error)}`);
      this.isInitialized = false;
    }
  }

  @Cronjob({
    naam: 'sheets',
    schema: CRON_TRIGGER,
    omschrijving: 'Alle sheets verwerken'
  }, CRON_TIMEZONE)
  async processProgressie(): Promise<myResponse[]> {
    if (!this.isInitialized || this.sheets.length === 0) {
      this.logger.warn('Scheduler not ready or no sheets configured');
      return [];
    }
    if (this.bezig) {
      this.logger.warn('Vorige verwerking is nog bezig, deze wordt overgeslagen');
      return [];
    }

    this.bezig = true;
    const response: myResponse[] = [];
    try {
      this.logger.verbose('Starting scheduled process...');

      await this.loginService.login();
      const leden = await this.ledenService.getLeden();
      if (!leden) {
        this.logger.error('Geen ledenlijst beschikbaar, verwerking overgeslagen');
        return response;
      }

      // iedere sheet apart: een fout in de ene sheet stopt de volgende sheets niet
      for (const sheet of this.sheets) {
        this.logger.verbose(`Processing sheet ${sheet.naam} (${sheet.spreadsheetId})...`);
        try {
          const r = await this.svc.sheet2Vinkje(leden, sheet);
          r.naam = sheet.naam;
          response.push(r);
        } catch (error) {
          const msg = `Fout bij verwerken van sheet ${sheet.naam}: ${foutTekst(error)}`;
          this.logger.error(msg);
          response.push({naam: sheet.naam, code: '500', bericht: msg, details: []});
        }
      }

      this.logger.debug(`Scheduled process completed. Results: ${JSON.stringify(response)}`);
    } catch (error) {
      this.logger.error(`Error during scheduled process: ${foutTekst(error)}`);
    } finally {
      this.bezig = false;
    }
    return response;
  }
}
