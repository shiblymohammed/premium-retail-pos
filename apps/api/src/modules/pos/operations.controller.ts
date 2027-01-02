import { randomUUID } from 'node:crypto';
import { overlaps } from '../employees/pay-cycle';
import { Transform, Type } from 'class-transformer';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { LocationType, Role, Prisma } from '@prisma/client';
import { ValidateNested, IsObject, IsArray, ArrayMinSize, ArrayMaxSize, IsBoolean, IsDateString, IsString, Matches } from 'class-validator';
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

class Batch {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(700) @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>DutyChange)
  changes: DutyChange[];
}

const staffRoles:Role[]=[Role.CASHIER,Role.STAFF,Role.INVENTORY];
const workplaces = new Map<Role, LocationType>([
  [Role.STORE_MANAGER, LocationType.RETAIL_STORE],
  [Role.SUB_WAREHOUSE_MANAGER, LocationType.SUB_WAREHOUSE],
  [Role.CENTRAL_MANAGER, LocationType.MAIN_WAREHOUSE],
]);

const rosterRoles=[...staffRoles,...workplaces.keys()];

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
    const type = workplaces.get(actor.role as Role);
    const admin=actor.role===Role.SUPER_ADMIN;
    const locations = admin || type ? await this.db.location.findMany({
      where: { isActive:true, ...(admin?{}:{id:{in:actor.locationIds},type}) }, select: { id: true, name: true }, orderBy: { name: 'asc' },
    }) : [];
    const people = await this.db.employee.findMany({
      where: { isActive: true, user: { isActive: true }, location: { isActive: true }, OR: [
        { userId: actor.userId }, { locationId: { in: locations.map(l => l.id) }, user: { role: { in: admin?rosterRoles:staffRoles } } },
      ] },
      select: { id: true, firstName: true, lastName: true, userId: true, locationId: true, employeeCode: true, user:{select:{role:true}},
        location: { select: { company: { select: { timezone: true } } } } },
      orderBy: { firstName: 'asc' },
    });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: people[0]?.location.company.timezone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const monday = new Date(today);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay()+6)%7 + Number(week)*7);
    const dates = Array.from({length: 7}, (_,i) => new Date(monday.getTime()+i*86400000).toISOString().slice(0,10));

    const scope = {employeeId:{in:people.map(p=>p.id)}};
    const range = {gte:monday,lte:new Date(dates[6])};
    const [duties,leave,events]=await Promise.all([
      this.db.dutyDay.findMany({where:{...scope,workDate:range},include:{assignedBy:{select:{email:true}}}}),
      this.db.staffLeave.findMany({where:{...scope,day:range,status:{in:['PAID','UNPAID']}},
        select:{day:true,employeeId:true,locationId:true,status:true,duration:true,minutes:true}}),
      admin||type ? this.db.auditEvent.findMany({
        where:{targetEntity:'DutyDay',targetId:{in:people.map(p=>p.locationId+':'+p.id)},reason:{in:dates}},
        select:{id:true,targetId:true,reason:true,action:true,createdAt:true,actor:{select:{email:true}}},
        orderBy:{createdAt:'desc'},take:100,
      }):[],
    ]);
    return {data:{dates,today,locations,events,people:people.map(p=>{
      const mine=(d:{employeeId:string;locationId:string})=>d.employeeId===p.id&&d.locationId===p.locationId;
      const assigned=duties.filter(mine);
      return {id:p.id,name:p.firstName+' '+p.lastName+' · '+p.employeeCode,locationId:p.locationId,self:p.userId===actor.userId,
        role:p.user.role,days:assigned.map(d=>d.workDate.toISOString().slice(0,10)),
        by:admin||type?Object.fromEntries(assigned.map(d=>[d.workDate.toISOString().slice(0,10),d.assignedBy.email])):{},
        leave:Object.fromEntries(leave.filter(mine).map(d=>[d.day.toISOString().slice(0,10),{status:d.status,duration:d.duration,minutes:d.minutes}]))};
    })}};
  }

  @Post('roster')
  @Roles(Role.SUPER_ADMIN, ...workplaces.keys())
  async assign(@CurrentUser() actor:RequestUser,@Body() dto:DutyChange){
    return this.apply(actor,[dto]);
  }

  @Post('roster/batch')
  @Roles(Role.SUPER_ADMIN, ...workplaces.keys())
  async batch(@CurrentUser() actor:RequestUser,@Body() dto:Batch){
    return this.apply(actor,dto.changes);
  }

  private async apply(actor:RequestUser, changes:DutyChange[]){
    const admin=actor.role===Role.SUPER_ADMIN;
    const type=workplaces.get(actor.role as Role);
    if(!admin&&(!type||changes.some(c=>!actor.locationIds.includes(c.locationId))))throw new ForbiddenException();
    const ids=[...new Set(changes.map(c=>c.employeeId))].sort();
    const dates=[...new Set(changes.map(c=>c.date))];
    if(dates.length>7||new Set(changes.map(c=>c.employeeId+':'+c.date)).size!==changes.length)
      throw new BadRequestException('Select each duty once, up to seven dates');
    await this.db.$transaction(async tx=>{
      // Take the same employee locks as payroll in stable order before checking closed periods.
      const locked=await tx.$queryRaw<{id:string}[]>`SELECT id FROM employees WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
      if(locked.length!==ids.length)throw new ConflictException('Employee changed. Reload the roster.');
      const staff=await tx.employee.findMany({where:{
        id:{in:ids},isActive:true,location:{isActive:true,...(admin?{}:{type})},
        user:{isActive:true,role:{in:admin?rosterRoles:staffRoles}},
      },select:{id:true,userId:true,locationId:true}});
      if(staff.length!==ids.length||changes.some(c=>!staff.some(p=>p.id===c.employeeId&&p.locationId===c.locationId)))
        throw new ForbiddenException('Choose an eligible employee at your location');
      const where={employeeId:{in:ids}};
      const workDate={in:dates.map(d=>new Date(d))};
      const periods=await tx.payrollRecord.findMany({where,select:{employeeId:true,period:true}});
      const current=await tx.dutyDay.findMany({where:{...where,workDate}});
      const edits=changes.filter(c=>{
        const existing=current.find(d=>d.employeeId===c.employeeId&&d.workDate.toISOString().slice(0,10)===c.date);
        if(existing&&existing.locationId!==c.locationId)throw new ConflictException('This duty belongs to another location');
        return !!existing!==c.assigned;
      });
      if(!edits.length)return;
      if(edits.some(c=>periods.some(r=>r.employeeId===c.employeeId&&overlaps(r.period,c.date,c.date))))
        throw new ConflictException('Payroll already covers a selected date. No duties changed.');
      const add=edits.filter(c=>c.assigned), remove=edits.filter(c=>!c.assigned);
      if(add.length)await tx.dutyDay.createMany({data:add.map(c=>({employeeId:c.employeeId,locationId:c.locationId,workDate:new Date(c.date),assignedById:actor.userId}))});
      if(remove.length)await tx.dutyDay.deleteMany({where:{OR:remove.map(c=>({employeeId:c.employeeId,locationId:c.locationId,workDate:new Date(c.date)}))}});
      await tx.auditEvent.createMany({data:edits.map(c=>({targetEntity:'DutyDay',targetId:c.locationId+':'+c.employeeId,actorId:actor.userId,
        action:c.assigned?'DUTY_ASSIGNED':'DUTY_REMOVED',reason:c.date}))});
      await tx.inAppNotification.createMany({data:staff.flatMap(p=>{
        const rows=edits.filter(c=>c.employeeId===p.id);
        return rows.length?[{userId:p.userId,type:'DUTY_CHANGED',dedupeKey:'duty:'+randomUUID(),title:'Duty roster updated',
          message:rows.map(c=>(c.assigned?'Assigned ':'Removed ')+c.date).join(' · '),href:'/duty-roster'}]:[];
      })});
    });
    return {data:true};
  }
}
