import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import * as Joi from 'joi';
import { VerwerkModule } from './verwerk/verwerk.module';
import { GoogleModule } from './google/google.module';
import { CronModule } from './cron/cron.module';
import { HeliosModule } from './helios/helios.module';
import { MqttModule } from './mqtt/mqtt.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        GOOGLE_CREDENTIALS_PATH: Joi.string().required(),
        GOOGLE_ADMIN_EMAIL: Joi.string().email({tlds: {allow: false}}).required(),
        GOOGLE_SHEETS_CONFIG: Joi.string().required(),
        GOOGLE_DOMEIN: Joi.string().allow('').optional(),
        HELIOS_URL: Joi.string().uri().required(),
        HELIOS_USERNAME: Joi.string().required(),
        HELIOS_SLEUTEL_PATH: Joi.string().required(),
        MQTT_BROKER_URL: Joi.string().allow('').optional(),
        MQTT_USERNAME: Joi.string().allow('').optional(),
        MQTT_PASSWORD: Joi.string().allow('').optional(),
        PORT: Joi.number().integer().min(0).allow('').optional()
      })
    }),
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    CronModule,                  // cron jobs met de hand starten: cron run <naam>
    MqttModule,                  // heartbeat op MQTT en GET /Health
    GoogleModule,
    HeliosModule,
    VerwerkModule
  ]
})
export class AppModule {}