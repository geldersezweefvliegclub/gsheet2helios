// als eerste: .env inlezen voordat @Cron de environment leest (zie env.ts)
import './env';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { CRON_TIMEZONE, CRON_TRIGGER } from './verwerk/verwerk.scheduler';
import { WinstonModule } from 'nest-winston';
import * as winston from 'winston';
import {SeqTransport} from "@datalust/winston-seq";
import { HeartbeatTransport } from './mqtt/heartbeat.transport';
import { APPLICATIE } from './mqtt/heartbeat.bericht';
import { maakFileTransports, seqNiveau } from './common/file-log';
import { metCronLog } from './cron/cron.log';


/**
 * Create a logger for the application using Winston instead of the built-in nestjs logger.
 * Allows for logging to multiple transports, such as the console and Seq, or modifying the log format.
 */
const createLogger = () => WinstonModule.createLogger({
  level: process.env.LOGGER_LEVEL || 'info',
  format: winston.format.combine(   /* This is required to get errors to log with stack traces. See https://github.com/winstonjs/winston/issues/1498 */
     winston.format.errors({stack: true}),
     winston.format.json(),
  ),
  defaultMeta: {
    Application: APPLICATIE,
    Instance: process.env.INSTANCE || 'Local',
    Environment: process.env.NODE_ENV || 'Local',
  },
  transports: [
    new HeartbeatTransport(),          // iedere ERROR geeft een heartbeat (zie HeartbeatService)
    new winston.transports.Console({
      level: 'info',                   // verbose en debug gaan alleen naar het logbestand
      format: winston.format.combine(
         winston.format.colorize({
           all: true,
         }),
         winston.format.simple(),
      ),
    }),
    ...maakFileTransports('gsheet2helios.log'),   // alleen als LOGGER_FILE_DIR gezet is
    ...(process.env.LOGGER_SERVER_URL ? [new SeqTransport({
      level: seqNiveau(),
      serverUrl: process.env.LOGGER_SERVER_URL,
      apiKey: process.env.LOGGER_API_KEY,
      onError: ((e: Error) => {
        console.error(e);
      }),
      handleExceptions: true,
      handleRejections: true,
    })] : []),
  ],
});


async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: metCronLog(createLogger()),   // meldingen van "cron run" ook naar de opdrachtregel
  });
  const logger = new Logger('Application');

  logger.log('Application started as background worker');
  logger.log(`Verwerking van de sheets volgens CRON_TRIGGER "${CRON_TRIGGER}" (${CRON_TIMEZONE})`);

  // Keep the process alive
  process.on('SIGINT', () => {
    logger.log('Received SIGINT, shutting down gracefully...');
    app.close();
  });

  process.on('SIGTERM', () => {
    logger.log('Received SIGTERM, shutting down gracefully...');
    app.close();
  });
}

bootstrap().catch(err => {
  console.error('Failed to start application:', err);
  process.exit(1);
});
