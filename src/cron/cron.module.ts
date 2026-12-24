import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { CronService } from './cron.service';

@Module({
  imports: [DiscoveryModule],
  providers: [CronService]
})
export class CronModule {}
