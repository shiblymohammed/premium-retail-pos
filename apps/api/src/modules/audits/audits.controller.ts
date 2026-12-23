import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { CurrentUser, RequestUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators';
import { RolesGuard } from '../../common/guards';
import { Counts, Review, StartAudit, Suggestion } from './dto/audit-count.dto';
import { AuditsService } from './audits.service';

@Controller('audits')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class AuditsController {
  constructor(private readonly audits: AuditsService) {}

  @Get('capabilities')
  async capabilities(@CurrentUser() actor: RequestUser) {
    return { data: await this.audits.capabilities(actor) };
  }

  @Get('desk')
  async desk(@CurrentUser() actor: RequestUser) {
    return { data: await this.audits.desk(actor) };
  }

  @Get('locations/:locationId/sessions')
  async list(@Param('locationId') id: string, @CurrentUser() actor: RequestUser) {
    return { data: await this.audits.list(id, actor) };
  }

  @Get('summary') @Roles(Role.SUPER_ADMIN)
  async summary(@CurrentUser() actor: RequestUser) {
    return { data: await this.audits.summary(actor) };
  }

  @Post('start') @Roles(Role.SUPER_ADMIN)
  async start(@Body() dto: StartAudit, @CurrentUser() actor: RequestUser) {
    return { data: await this.audits.start(dto, actor) };
  }

  @Post('sessions/:id/submit')
  async submit(@Param('id') id: string, @Body() dto: Counts, @CurrentUser() actor: RequestUser) {
    return { data: await this.audits.submit(id, dto, actor) };
  }

  @Post('sessions/:id/review') @Roles(Role.SUPER_ADMIN)
  async review(@Param('id') id: string, @Body() dto: Review, @CurrentUser() actor: RequestUser) {
    return { data: await this.audits.review(id, dto, actor) };
  }

  @Post('suggest') @Roles(Role.SUPER_ADMIN)
  async suggest(@Body() dto: Suggestion, @CurrentUser() actor: RequestUser) {
    return { data: await this.audits.suggest(dto, actor) };
  }
}
