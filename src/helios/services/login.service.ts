import {Base64} from 'js-base64';
import {Injectable, Logger} from "@nestjs/common";
import {Cron, CronExpression} from "@nestjs/schedule";
import {APIService} from "./api.service";

/** Response van Helios.js Login/Login en Login/refresh; het refresh token komt als cookie mee (zie APIService) */
interface LoginResponse {
    Authentication: { AccessToken: string; ExpiresInMs: number };
}

// gsheet2helios blijft ingelogd bij Helios.js, net als de andere koppelingen:
//  - de eerste verwerking logt in met inlognaam en wachtwoord (Basic authentication, Login/Login)
//  - volgende verwerkingen hergebruiken die sessie (login() logt niet opnieuw in als er al een sessie is)
//  - iedere 10 minuten wordt het access token vernieuwd met het refresh token (Login/refresh, zie vernieuwSessie)
//  - krijgt een aanroep toch een 401, dan vernieuwt de APIService het token en probeert het opnieuw
//  - alleen als vernieuwen niet lukt (bv. refresh token verlopen of Helios.js herstart) opnieuw inloggen
@Injectable()
export class LoginService {
    private readonly logger = new Logger(LoginService.name);
    private isLoggedIn = false;
    private loginBezig: Promise<boolean> | null = null;   // gelijktijdige login-aanroepen delen één poging

    constructor(private readonly apiService: APIService) {
        // na een 401 die niet met het refresh token op te lossen is, logt de APIService via ons opnieuw in
        this.apiService.setHerlogin(() => this.forceerLogin().catch(() => false));
    }

    // Zorg voor een sessie bij Helios. Is er al een sessie, dan wordt die hergebruikt (een verlopen token wordt bij
    // de eerstvolgende aanroep door de APIService hersteld), anders inloggen. Gooit een exception als inloggen mislukt.
    async login(): Promise<boolean> {
        if (this.isLoggedIn) {
            return true;
        }
        return this.forceerLogin();
    }

    // Altijd volledig inloggen met inlognaam en wachtwoord. Gooit een exception als inloggen mislukt.
    forceerLogin(): Promise<boolean> {
        if (!this.loginBezig) {
            this.loginBezig = this.doeLogin().finally(() => this.loginBezig = null);
        }
        return this.loginBezig;
    }

    private async doeLogin(): Promise<boolean> {
        // account van deze koppeling, HELIOS_USERNAME en HELIOS_PASSWORD in .env
        const username = process.env.HELIOS_USERNAME;
        const password = process.env.HELIOS_PASSWORD;
        if (!username || !password) {
            throw new Error('HELIOS_USERNAME of HELIOS_PASSWORD niet gezet');
        }

        const headers = new Headers({
            Authorization: `Basic ${Base64.encode(`${username}:${password}`)}`
        });

        try {
            const response = await this.apiService.get('Login/Login', undefined, headers);
            const login = await response.json() as LoginResponse;
            if (!login?.Authentication?.AccessToken) {
                throw new Error('Helios Login/Login gaf geen access token, is HELIOS_URL een Helios.js api?');
            }
            await this.apiService.setBearerToken(login.Authentication.AccessToken);
            this.isLoggedIn = true;
            this.logger.log('Ingelogd bij Helios');
            return true;
        } catch (error: any) {
            await this.apiService.setBearerToken();
            this.isLoggedIn = false;
            const melding = error?.message ?? (error?.responseCode ? `status ${error.responseCode} ${error.beschrijving ?? ''}` : error);
            this.logger.error(`Inloggen bij Helios mislukt: ${melding}`);
            throw error;
        }
    }

    // Houd de sessie in leven: iedere 10 minuten het access token vernieuwen met het refresh token, zodat de sessie
    // ook geldig blijft als er uren geen verwerking draait. Lukt vernieuwen niet, dan opnieuw inloggen. Alleen als er
    // ingelogd is; mislukt ook opnieuw inloggen, dan logt de eerstvolgende verwerking weer in.
    @Cron(CronExpression.EVERY_10_MINUTES)
    async vernieuwSessie(): Promise<boolean> {
        if (!this.isLoggedIn) {
            return false;
        }
        if (await this.apiService.vernieuwToken()) {
            return true;
        }
        this.logger.warn('Token vernieuwen mislukt, opnieuw inloggen');
        try {
            return await this.forceerLogin();
        } catch {
            return false;   // al gelogd in doeLogin, isLoggedIn is nu false
        }
    }

    isIngelogd(): boolean {
        return this.isLoggedIn;
    }
}
