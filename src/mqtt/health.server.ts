import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { createServer, Server } from 'http';
import { HeartbeatService } from './heartbeat.service';
import { healthStatus } from './health';

const STANDAARD_POORT = 3000;

// GET /Health voor een applicatie zonder eigen HTTP server (achtergrondproces): een kleine HTTP listener op
// HEALTH_PORT (standaard 3000, 0 = uit) die alleen GET /Health beantwoordt, met het heartbeat bericht (zie health.ts).
// Alle andere verzoeken krijgen 404
@Injectable()
export class HealthServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(HealthServer.name);
  private server: Server | undefined;

  constructor(private readonly heartbeatService: HeartbeatService) {}

  onApplicationBootstrap(): void {
    const poort = healthPoort();
    if (!poort) {
      this.logger.log('Health endpoint staat uit (HEALTH_PORT=0)');
      return;
    }

    this.server = createServer((req, res) => {
      const pad = (req.url ?? '').split('?')[0].toLowerCase();
      if ((req.method !== 'GET' && req.method !== 'HEAD') || pad !== '/health') {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
        return;
      }
      const bericht = this.heartbeatService.health();
      res.writeHead(healthStatus(bericht), { 'Content-Type': 'application/json' }).end(JSON.stringify(bericht));
    });
    this.server.on('error', (err: Error) => this.logger.error(`Health endpoint op poort ${poort} niet gestart: ${err.message}`));
    this.server.listen(poort, () => this.logger.log(`Health endpoint: GET http://localhost:${poort}/Health`));
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}

// de poort van het health endpoint: HEALTH_PORT, standaard 3000. 0 (of geen getal) zet het health endpoint uit
export function healthPoort(): number {
  const waarde = process.env.HEALTH_PORT;
  if (waarde === undefined || waarde.trim() === '') {
    return STANDAARD_POORT;
  }
  const poort = Number(waarde);
  return Number.isInteger(poort) && poort > 0 ? poort : 0;
}
