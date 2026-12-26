import { Transform } from 'class-transformer';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { LocationType, Role } from '@prisma/client';
import { IsBoolean, IsDateString, IsString, Matches } from 'class-validator';
import { CurrentUser, RequestUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators';
import { RolesGuard } from '../../common/guards';
import { PrismaService } from '../../prisma/prisma.service';
import { BulkDrawerSettingsDto, DrawerSettingsDto } from './dto/cash-drawer.dto';

class DutyChange {
  @IsString() employeeId: string;
  @IsString() locationId: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) date: string;
  @Transform(({obj,key}) => obj[key]) @IsBoolean() assigned: true | false;
}

const workplaces = new Map<string, LocationType>([
  [Role.STORE_MANAGER, LocationType.RETAIL_STORE],
  [Role.SUB_WAREHOUSE_MANAGER, LocationType.SUB_WAREHOUSE],
  [Role.CENTRAL_MANAGER, LocationType.MAIN_WAREHOUSE],
]);

@Controller('pos')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class OperationsController {
  constructor(private readonly db: PrismaService) {}

  @Get('drawer-settings')
  @Roles(Role.SUPER_ADMIN)
  async settings() {
    return { data: await this.db.location.findMany({
      where: { isActive: true, type: LocationType.RETAIL_STORE }, orderBy: { name: 'asc' },
      select: { id: true, name: true, notifyDrawerManager: true, drawerDenominations: true, company: { select: { currency: true } } },
    }) };
  }

  @Post('drawer-settings')
  @Roles(Role.SUPER_ADMIN)
  async configure(@Body() dto: DrawerSettingsDto) {
    const result = await this.db.location.updateMany({
      where: { id: dto.locationId, isActive: true, type: LocationType.RETAIL_STORE },
      data: { notifyDrawerManager: dto.notifyDrawerManager, drawerDenominations: dto.drawerDenominations.sort((a,b) => a-b) },
    });
    if (!result.count) throw new BadRequestException('Choose an active outlet');
    return { data: true };
  }

  @Post('drawer-settings/bulk')
  @Roles(Role.SUPER_ADMIN)
  async configureOutlets(@Body() dto: BulkDrawerSettingsDto) {
    const { locationIds, drawerDenominations, notifyDrawerManager } = dto;
    if (!drawerDenominations && typeof notifyDrawerManager !== 'boolean') {
      throw new BadRequestException('Choose settings to change');
    }
    const where = { id: { in: locationIds }, isActive: true, type: LocationType.RETAIL_STORE };
    await this.db.$transaction(async tx => {
      if (drawerDenominations) {
        const stores = await tx.location.findMany({ where, select: { company: { select: { currency: true } } } });
        if (new Set(stores.map(s => s.company.currency)).size > 1) {
          throw new BadRequestException('Choose outlets with the same currency');
        }
      }
      const result = await tx.location.updateMany({ where, data: {
        ...(typeof notifyDrawerManager === 'boolean' && { notifyDrawerManager }),
        ...(drawerDenominations && { drawerDenominations: [...drawerDenominations].sort((a,b) => a-b) }),
      } });
      if (result.count !== locationIds.length) throw new BadRequestException('Choose active retail outlets only');
    });
    return { data: true };
  }

  @Get('roster')
  async roster(@CurrentUser() actor: RequestUser, @Query('week') week = '0') {
    if (!/^-?\d{1,3}$/.test(week)) throw new BadRequestException('Invalid week');
    const type = workplaces.get(actor.role);
    const locations = type ? await this.db.location.findMany({
      where: { id: { in: actor.locationIds }, isActive: true, type }, select: { id: true, name: true }, orderBy: { name: 'asc' },
    }) : [];
    const people = await this.db.employee.findMany({
      where: { isActive: true, user: { isActive: true }, location: { isActive: true }, OR: [
        { userId: actor.userId }, { locationId: { in: locations.map(l => l.id) }, user: { role: { in: [Role.CASHIER, Role.STAFF, Role.INVENTORY] } } },
      ] },
      select: { id: true, firstName: true, lastName: true, userId: true, locationId: true, employeeCode: true,
        location: { select: { company: { select: { timezone: true } } } } },
      orderBy: { firstName: 'asc' },
    });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: people[0]?.location.company.timezone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const monday = new Date(today);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay()+6)%7 + Number(week)*7);
    const dates = Array.from({length: 7}, (_,i) => new Date(monday.getTime()+i*86400000).toISOString().slice(0,10));
    const duties = await this.db.dutyDay.findMany({ where: {
      employeeId: { in: people.map(p => p.id) }, workDate: { gte: monday, lte: new Date(dates[6]) },
    } });
    return { data: { dates, today, locations, people: people.map(p => ({
      id: p.id, name: p.firstName+' '+p.lastName+' · '+p.employeeCode, locationId: p.locationId, self: p.userId === actor.userId,
      days: duties.filter(d => d.employeeId === p.id && d.locationId === p.locationId).map(d => d.workDate.toISOString().slice(0,10)),
    })) } };
  }

  @Post('roster')
  @Roles(Role.STORE_MANAGER, Role.SUB_WAREHOUSE_MANAGER, Role.CENTRAL_MANAGER)
  async assign(@CurrentUser() actor: RequestUser, @Body() dto: DutyChange) {
    const type = workplaces.get(actor.role);
    if (!type || !actor.locationIds.includes(dto.locationId)) throw new ForbiddenException();
    const workDate = new Date(dto.date);
    const { employeeId, locationId } = dto;
    await this.db.$transaction(async tx => {
      const employee = await tx.employee.findFirst({ where: {
        id: employeeId, isActive: true, locationId, location: { isActive: true, type },
        user: { isActive: true, role: { in: [Role.CASHIER, Role.STAFF, Role.INVENTORY] } },
      } });
      if (!employee) throw new ForbiddenException('Choose an employee at your location');
      if (dto.assigned) {
        const data = { employeeId, locationId, workDate, assignedById: actor.userId };
        await tx.dutyDay.upsert({ where: { employeeId_workDate: { employeeId, workDate } }, create: data, update: { locationId, assignedById: actor.userId } });
      } else await tx.dutyDay.deleteMany({ where: { employeeId, locationId, workDate } });
    });
    return { data: true };
  }
}
