import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import * as Joi from 'joi';
import { VerwerkModule } from './verwerk/verwerk.module';
import { GoogleModule } from './google/google.module';
import { HeliosModule } from './helios/helios.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        GOOGLE_CREDENTIALS_PATH: Joi.string().required(),
        GOOGLE_ADMIN_EMAIL: Joi.string().email({tlds: {allow: false}}).required(),
        GOOGLE_SHEETS_CONFIG: Joi.string().required(),
        HELIOS_URL: Joi.string().uri().required(),
        HELIOS_USERNAME: Joi.string().required(),
        HELIOS_PASSWORD: Joi.string().required()
      })
    }),
    ScheduleModule.forRoot(),
    GoogleModule,
    HeliosModule,
    VerwerkModule
  ]
})
export class AppModule {}