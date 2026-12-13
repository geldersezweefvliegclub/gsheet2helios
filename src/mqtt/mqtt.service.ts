import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as mqtt from 'mqtt';
import { lastWill } from './heartbeat.bericht';
import { MQTT_VERBONDEN } from './mqtt.events';

// wachttijd tussen pogingen om een verbroken verbinding met de broker te herstellen
const RECONNECT_PERIOD = 5000;

// De verbinding met de MQTT broker, alleen voor de heartbeat (zie HeartbeatService): deze applicatie abonneert zich
// niet op berichten van Helios.js
@Injectable()
export class MqttService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MqttService.name);
  private client: mqtt.MqttClient | undefined;

  constructor(
     private readonly configService: ConfigService,
     private readonly eventEmitter: EventEmitter2,
  ) {}

  onApplicationBootstrap(): void {
    const brokerUrl = this.configService.get<string>('MQTT_BROKER_URL');
    if (!brokerUrl) {
      this.logger.warn('MQTT_BROKER_URL niet gezet, MQTT staat uit (geen heartbeat)');
      return;
    }

    const username = this.configService.get<string>('MQTT_USERNAME') || undefined;
    const password = this.configService.get<string>('MQTT_PASSWORD') || undefined;

    // na een verbroken verbinding herstelt de mqtt-library hem zelf, iedere RECONNECT_PERIOD ms. Valt de verbinding
    // onverwacht weg, dan verstuurt de broker namens ons de Last Will: een heartbeat met STATUS_GOED = false
    this.client = mqtt.connect(brokerUrl, { username, password, reconnectPeriod: RECONNECT_PERIOD, will: lastWill() });

    this.client.on('connect', () => {
      this.logger.log(`Connected to MQTT broker: ${brokerUrl}`);
      this.eventEmitter.emit(MQTT_VERBONDEN);
    });

    this.client.on('error', (err) => {
      this.logger.error(`MQTT error: ${err.message}`);
    });

    this.client.on('offline', () => {
      this.logger.warn(`MQTT broker niet bereikbaar, opnieuw verbinden iedere ${RECONNECT_PERIOD / 1000} seconden`);
    });

    this.client.on('disconnect', () => {
      this.logger.warn('MQTT connection lost');
    });
  }

  // is er nu een verbinding met de broker?
  isVerbonden(): boolean {
    return this.client?.connected ?? false;
  }

  // verstuurt een bericht als JSON op een topic (de heartbeat), zonder verbinding een fout. Met retain bewaart de
  // broker het bericht als laatste van dit topic
  async publishRaw(topic: string, bericht: unknown, retain = false): Promise<void> {
    if (!this.client || !this.isVerbonden()) {
      throw new Error('Geen verbinding met de MQTT broker');
    }
    await this.client.publishAsync(topic, JSON.stringify(bericht), { qos: 0, retain });
  }

  onApplicationShutdown(): void {
    this.client?.end();
  }
}
