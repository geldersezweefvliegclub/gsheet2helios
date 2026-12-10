import { Module } from '@nestjs/common';
import {LoginService} from "./services/login.service";
import {APIService} from "./services/api.service";
import {LedenService} from "./services/leden.service";
import {ProgressieService} from "./services/progressie.service";

@Module({
  providers: [APIService, LoginService, LedenService, ProgressieService],
  exports: [LoginService, LedenService, ProgressieService],
})
export class HeliosModule {}
