import { HeartbeatBericht } from './mqtt.types';

// GET /Health geeft dezelfde status als de heartbeat: het laatst gemaakte heartbeat bericht (zie
// HeartbeatService.health()). HTTP 200 als STATUS_GOED, anders 503, zodat een Docker healthcheck of een andere
// monitor alleen naar de HTTP status hoeft te kijken
export function healthStatus(bericht: HeartbeatBericht): number {
  return bericht.STATUS_GOED ? 200 : 503;
}
