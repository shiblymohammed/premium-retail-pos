import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsIn, Matches, MaxLength, IsString, IsOptional, IsUUID } from 'class-validator';
import { attendanceByShiftDate, attendanceDay } from '../attendance/attendance.service';

const cash=/^\d{1,10}(?:\.\d{1,2})?$/;
const date=/^\d{4}-\d\d-\d\d$/;
export class PaySettings {
  @IsIn(['FIXED','HOURLY']) mode:string;
  @Matches(cash) rate:string;
  @Matches(cash) hours:string;
  @Matches(/^[0-6]$/) week:string;
  @IsIn(['BANK','LOAN']) priority:string;
}
export class RunInput {
  @Matches(date) from:string;
  @Matches(date) to:string;
  @Matches(cash) bonus:string;
  @Matches(cash) allowances:string;
  @Matches(cash) account:string;
  @IsString() @MaxLength(120) reference:string;
  @IsString() @MaxLength(10) bankDate:string;
  @IsIn(['PARTIAL','SKIP','ASK']) insufficient:string;
  @IsString() @MaxLength(12) override:string;
  @IsString() @MaxLength(300) note:string;
  @IsOptional() @IsUUID() revision?:string;
}
export class Approval {
  @IsUUID() revision:string;
  @IsIn(['YES','NO']) convert:string;
  @IsOptional() @IsUUID() loanId?:string;
}
export class LeaveInput {
  @Matches(date) from:string;
  @Matches(date) to:string;
  @IsString() @MaxLength(300) reason:string;
}
export class Decision {
  @IsIn(['PAID','UNPAID','REJECTED']) status:string;
}
export class Schedule {
  @IsIn(['WEEKLY','MONTHLY','MANUAL']) frequency:string;
  @Matches(cash) amount:string;
  @Matches(date) start:string;
}
export const defaults={mode:'FIXED',rate:'0',hours:'8',week:'1',priority:'BANK'};
const D=Prisma.Decimal;
const iso=(day:Date)=>day.toISOString().slice(0,10);
export function dates(from:string,to:string){
  if(![from,to].every(d=>date.test(d)&&Number.isFinite(Date.parse(d))&&iso(new Date(d))===d)
    ||from>to||Date.parse(to)-Date.parse(from)>30*86400000) throw new BadRequestException('Choose a valid period of up to 31 days');
  return Array.from({length:1+(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>iso(new Date(Date.parse(from)+i*86400000)));
}
export function overlaps(period:string,from:string,to:string){
  const [a,b]=period.split(' – ');
  return b?a<=to&&b>=from:a>=from.slice(0,7)&&a<=to.slice(0,7);
}
export function installments(days:string[],start:string,frequency:string){
  return days.filter(day=>{
    if(day<start||frequency==='MANUAL') return false;
    if(frequency==='WEEKLY') return (Date.parse(day)-Date.parse(start))%604800000===0;
    const end=new Date(Date.UTC(+day.slice(0,4),+day.slice(5,7),0)).getUTCDate();
    return +day.slice(8)===Math.min(end,+start.slice(8));
  }).length;
}

export async function calculate(tx:Prisma.TransactionClient,employeeId:string,locationId:string,timezone:string,
  input:RunInput,settings:PaySettings,local:(d:Date,t:string)=>string){
  const {from,to}=input;
  const days=dates(from,to);
  const today=local(new Date(),timezone);
  if(to>=today) throw new BadRequestException('Select completed days only');
  if(+input.account>0 && (!input.reference.trim()||!input.bankDate||input.bankDate>today))
    throw new BadRequestException('Enter the bank payment date and reference');
  if(input.bankDate) dates(input.bankDate,input.bankDate);
  const records=await tx.payrollRecord.findMany({where:{employeeId},select:{period:true}});
  if(records.some(r=>overlaps(r.period,from,to))) throw new ConflictException('Payroll already covers part of this period');
  const range={gte:new Date(from),lte:new Date(to)};
  const scope={employeeId,locationId};
  const duties=await tx.dutyDay.findMany({where:{...scope,workDate:range},orderBy:{workDate:'asc'}});
  const scheduledDates=duties.map(d=>iso(d.workDate));
  const leaves=await tx.staffLeave.findMany({where:{...scope,day:range,status:{not:'REJECTED'}},orderBy:{day:'asc'}});
  const punches=await tx.attendance.findMany({where:{...scope,punchTimestamp:{gte:new Date(Date.parse(from)-86400000),lt:new Date(Date.parse(to)+3*86400000)}},
    include:{breaks:true},orderBy:{punchTimestamp:'asc'}});
  const shifts=attendanceByShiftDate(punches,timezone);
  const absences:string[]=[],paid:string[]=[],unpaid:string[]=[],issues:string[]=[];
  let minutes=0,worked=0;
  for(const day of days){
    const entries=shifts.get(day)||[];
    const leave=leaves.find(l=>iso(l.day)===day);
    if(leave?.status==='PENDING') issues.push(day+' · Decide pending leave');
    if(entries.length){
      if(entries.some((p,i)=>p.punchType==='IN'&&entries[i+1]?.punchType!=='OUT')) issues.push(day+' · Missing clock-out');
      minutes+=attendanceDay(entries).workMinutes;
      worked++;
    } else if(scheduledDates.includes(day)){
      if(leave?.status==='PAID') paid.push(day);
      else if(leave?.status==='UNPAID') unpaid.push(day);
      else if(!leave) absences.push(day);
    }
  }
  const hours=new D(minutes).div(60).add(new D(settings.hours).mul(paid.length));
  let base=new D(settings.rate).mul(settings.mode==='HOURLY'?hours:new D(days.length).div(7)).toFixed(2);
  if(input.override){
    if(settings.mode!=='FIXED'||!cash.test(input.override)||!input.note.trim()) throw new BadRequestException('Enter a valid adjusted basic pay and reason');
    base=input.override;
  }
  const gross=new D(base).add(input.allowances).add(input.bonus);
  const bank=new D(input.account);
  let available=D.max(0,settings.priority==='BANK'?gross.sub(bank):gross);
  const loans=await tx.loan.findMany({where:{employeeId,status:'ACTIVE'},include:{repayments:true},orderBy:[{issueDate:'asc'},{id:'asc'}]});
  const allocations=[];
  let recovery=new D(0),due=new D(0);
  for(const loan of loans){
    const start=loan.recoveryStart?iso(loan.recoveryStart):local(loan.issueDate,timezone);
    const queued=loan.repayments.find(r=>r.status==='PENDING'&&!r.payrollId&&r.isPayrollDeduction);
    const balance=loan.repayments.reduce((sum,r)=>r.id===queued?.id?sum:sum.sub(r.amount),loan.amount);
    const planned=queued?queued.amount:new D(loan.monthlyInstallment??0).mul(installments(days,start,loan.frequency));
    const amount=D.min(balance,planned);
    if(!amount.gt(0)) continue;
    const take=D.min(available,amount);
    allocations.push({id:loan.id,label:loan.terms,queued:queued?.id??null,amount:take.toFixed(2),due:amount.toFixed(2),balance:balance.toFixed(2)});
    recovery=recovery.add(take);
    due=due.add(amount);
    available=available.sub(take);
  }
  if(due.gt(recovery)){
    if(input.insufficient==='ASK') issues.push('Choose partial recovery or skip this period');
    if(input.insufficient==='SKIP'){
      recovery=new D(0);
      for(const a of allocations) a.amount='0.00';
    }
  }
  const earnings=gross.sub(recovery);
  const net=earnings.sub(bank);
  if(new D(base).gt('9999999999.99')||recovery.gt('9999999999.99')) throw new BadRequestException('Amount exceeds payroll limits');
  return {base,gross:gross.toFixed(2),earnings:earnings.toFixed(2),net:net.toFixed(2),due:due.toFixed(2),
    recovery:recovery.toFixed(2),minutes,hours:hours.toFixed(2),worked,scheduledDates,absences,paid,unpaid,issues,allocations};
}
