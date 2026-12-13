import { Module } from '@nestjs/common';
import { MqttService } from './mqtt.service';
import { HeartbeatService } from './heartbeat.service';
import { HealthServer } from './health.server';

// MQTT alleen voor de heartbeat (gezc/heartbeat/<applicatie>/<INSTANCE>), met GET /Health op HEALTH_PORT
@Module({
  providers: [MqttService, HeartbeatService, HealthServer],
})
export class MqttModule {}
