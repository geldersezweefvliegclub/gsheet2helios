import {Injectable, Logger} from '@nestjs/common';
import { google, sheets_v4, gmail_v1 } from 'googleapis';
import { JWT } from 'google-auth-library';
import * as fs from 'node:fs';

/** Een tabblad van een spreadsheet: de titel en het aantal regels (inclusief de kopregel) */
export interface Tabblad {
  title: string;
  rows: number;
}

/**
 * Codeer een header waarde (zoals het onderwerp) volgens RFC 2047 als UTF-8 "encoded words", zodat niet-ASCII tekens
 * (é, ë, –, ...) goed aankomen. Alleen-ASCII tekst blijft ongewijzigd. Ieder encoded word is maximaal 75 tekens; een
 * teken wordt nooit over twee woorden verdeeld.
 */
export function codeerHeader(waarde: string): string {
  if (/^[\x20-\x7e]*$/.test(waarde)) {
    return waarde;
  }
  const MAX_BYTES = 45;   // 45 bytes = 60 base64 tekens, met "=?UTF-8?B?" en "?=" 72 tekens
  const woorden: string[] = [];
  let huidig = '';
  for (const teken of waarde) {   // per code point, niet per UTF-16 eenheid
    if (huidig && Buffer.byteLength(huidig + teken, 'utf8') > MAX_BYTES) {
      woorden.push(huidig);
      huidig = '';
    }
    huidig += teken;
  }
  woorden.push(huidig);
  return woorden.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

@Injectable()
export class GoogleService {
  private readonly logger = new Logger(GoogleService.name);
  private credentials: { client_email: string; private_key: string } | undefined;

  constructor() {
    this.logger.log(`GOOGLE_PROJECT_ID: ${process.env.GOOGLE_PROJECT_ID}`);
    this.logger.log(`GOOGLE_ADMIN_EMAIL: ${process.env.GOOGLE_ADMIN_EMAIL}`);
    this.logger.log(`GOOGLE_CREDENTIALS_PATH: ${process.env.GOOGLE_CREDENTIALS_PATH}`);
    this.logger.log(`GOOGLE_SHEETS_CONFIG: ${process.env.GOOGLE_SHEETS_CONFIG}`);
    this.logger.log(`VERZENDEN_EMAIL: ${this.verzendenEmail()}`);

    const pad = process.env.GOOGLE_CREDENTIALS_PATH;
    if (pad && fs.existsSync(pad)) {
      this.credentials = JSON.parse(fs.readFileSync(pad, {encoding: 'utf8'}));
    } else {
      this.logger.error(`Google sleutel niet gevonden (GOOGLE_CREDENTIALS_PATH=${pad}), de sheets kunnen niet gelezen worden`);
    }
  }

  // VERZENDEN_EMAIL=false zet het versturen uit, iedere andere waarde (of geen waarde) = versturen
  private verzendenEmail(): boolean {
    return process.env.VERZENDEN_EMAIL !== 'false';
  }

  private maakJwt(scope: string): JWT {
    if (!this.credentials) {
      throw new Error(`Google sleutel niet gevonden (GOOGLE_CREDENTIALS_PATH=${process.env.GOOGLE_CREDENTIALS_PATH})`);
    }
    return new JWT({
      email: this.credentials.client_email,
      key: this.credentials.private_key,
      scopes: [scope],
      subject: process.env.GOOGLE_ADMIN_EMAIL, // Impersonate this user
    });
  }

  private async getSheetsApi(): Promise<sheets_v4.Sheets> {
    return google.sheets({ version: 'v4', auth: this.maakJwt('https://www.googleapis.com/auth/spreadsheets') });
  }

  private async getGmailApi(): Promise<gmail_v1.Gmail> {
    return google.gmail({ version: 'v1', auth: this.maakJwt('https://www.googleapis.com/auth/gmail.send') });
  }

  /** De tabbladen van de spreadsheet, in de volgorde van de spreadsheet (leeg als er geen tabbladen zijn) */
  async getTabs(spreadsheetId: string): Promise<Tabblad[]> {
    const sheets = await this.getSheetsApi();
    const meta = await sheets.spreadsheets.get({ spreadsheetId, includeGridData: false });
    return (meta.data.sheets ?? [])
      .filter((s) => !!s.properties?.title)
      .map((s) => ({
        title: s.properties!.title!,
        rows: s.properties?.gridProperties?.rowCount ?? 0,
      }));
  }

  async getCells(
    spreadsheetId: string,
    tabTitle: string,
    cellen: string,
  ): Promise<string[][] | undefined> {
    const sheets = await this.getSheetsApi();
    const range = `${tabTitle}!${cellen}`;
    const { data } = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range,
    });

    return data.values
      ? data.values!.map((rowFields) => rowFields.map((item) => String(item ?? '').trim()))
      : undefined;
  }

  async setCell(
    spreadsheetId: string,
    tabTitle: string,
    col: string,
    row: number,
    value: string,
  ): Promise<void> {
    const sheets = await this.getSheetsApi();
    const range = `${tabTitle}!${col}${row}:${col}${row}`;
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range,
      valueInputOption: 'RAW', // of "USER_ENTERED" als je formules wilt laten berekenen
      requestBody: {
        values: [[value]],
      },
    });
  }

  base64UrlEncode(str: string) {
    return Buffer.from(str)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  /** Het volledige bericht (RFC 5322) zoals het naar de Gmail API gaat */
  maakBericht(to: string, subject: string, bodyText: string): string {
    return [
      `From: ${process.env.GOOGLE_ADMIN_EMAIL}`,
      `To: ${to}`,
      `Subject: ${codeerHeader(subject)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=UTF-8',
      '',   // lege regel tussen de headers en het bericht
      bodyText,
    ].join('\r\n');
  }

  /**
   * To be able to send an email, the service account needs to have domain-wide delegation.
   * 1. Go to the Google Cloud Console -> IAM & Admin -> Service Accounts
   * 2. Select the service account
   * 3. Go to "Advanced settings"
   * 4. Under "Domain-wide Delegation", click "MANAGE DOMAIN-WIDE DELEGATION"
   * 5. Add the following scope: https://www.googleapis.com/auth/gmail.send
   * 6. Go to the Google Workspace Admin Console -> Security -> API Controls -> Domain-wide Delegation
   * 7. Add a new API client
   * 8. Enter the "Client ID" of the service account
   * 9. Add the following OAuth scope: https://www.googleapis.com/auth/gmail.send
   * 10. The "subject" in the JWT auth needs to be the email address of the user you want to impersonate.
   */
  async sendEmail({
    to,
    subject,
    bodyText,
  }: {
    to: string;
    subject: string;
    bodyText: string;
  }) {
    if (!this.verzendenEmail()) {
      this.logger.debug(`Verzenden email staat UIT, to: ${to}`);
      return;
    }
    if (this.credentials === undefined) {
      this.logger.warn('Google credentials not found, skipping email.');
      return;
    }

    const gmail = await this.getGmailApi();
    await gmail.users.messages.send({
      userId: 'me',
      requestBody: {
        raw: this.base64UrlEncode(this.maakBericht(to, subject, bodyText)),
      },
    });
  }
}
