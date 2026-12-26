import { Prisma } from '@prisma/client';
import { calculate, defaults, installments, dates } from './pay-cycle';

const input={from:'2026-01-05',to:'2026-01-11',account:'950',reference:'Bank',bankDate:'2026-01-10',
  bonus:'0',allowances:'0',override:'',note:'',insufficient:'ASK'};
function run(changes={},settings={},balance=1000,punches:unknown[]=[],leave:unknown[]=[]){
  const tx={
    payrollRecord:{findMany:async()=>[]},
    dutyDay:{findMany:async()=>[5,6,7].map(day=>({workDate:new Date(Date.UTC(2026,0,day))}))},
    staffLeave:{findMany:async()=>leave},
    attendance:{findMany:async()=>punches},
    loan:{findMany:async()=>[{id:'a',amount:new Prisma.Decimal(balance),monthlyInstallment:100,
      frequency:'WEEKLY',recoveryStart:new Date(input.from),repayments:[]}]},
  } as unknown as Prisma.TransactionClient;
  return calculate(tx,'e','l','UTC',{...input,...changes},{...defaults,mode:'FIXED',rate:'1000',...settings},()=> '2026-03-01');
}
it('keeps fixed pay, reserves Account Pay and requires an explicit shortfall choice',async()=>{
  expect(await run()).toMatchObject({base:'1000.00',due:'100.00',issues:[expect.stringMatching(/partial/)]});
  expect(await run({insufficient:'PARTIAL'})).toMatchObject({recovery:'50.00',net:'0.00',issues:[]});
  expect(await run({insufficient:'SKIP'})).toMatchObject({recovery:'0.00',net:'50.00',issues:[]});
  expect(await run({},{priority:'LOAN'})).toMatchObject({recovery:'100.00',net:'-50.00'});
  expect(await run({},{},25)).toMatchObject({recovery:'25.00',net:'25.00'});
});
it('counts breaks, avoids double paying leave and flags missing punches',async()=>{
  const punches=[{punchType:'IN',punchTimestamp:new Date('2026-01-05T09:00Z'),
    breaks:[{startedAt:new Date('2026-01-05T12:00Z'),endedAt:new Date('2026-01-05T12:30Z')}]},
    {punchType:'OUT',punchTimestamp:new Date('2026-01-05T17:00Z')}];
  const leave=[{day:new Date(input.from),status:'PAID'},{day:new Date('2026-01-06'),status:'UNPAID'}];
  expect(await run({account:'0'},{mode:'HOURLY',rate:'20'},1000,punches,leave)).toMatchObject({
    base:'150.00',minutes:450,paid:[],unpaid:['2026-01-06'],absences:['2026-01-07']});
  expect((await run({account:'0'},{},1000,punches.slice(0,1))).issues[0]).toMatch(/clock-out/);
});
it('counts weekly installments across periods and clamps month ends',()=>{
  const days=dates('2026-02-01','2026-02-28');
  expect(installments(days,'2026-01-31','WEEKLY')).toBe(4);
  expect(installments(days,'2026-01-31','MONTHLY')).toBe(1);
  expect(installments(days,'2026-01-31','MANUAL')).toBe(0);
});

it('defaults to hourly and blocks unresolved short shifts until an explicit choice',async()=>{
  expect(defaults.mode).toBe('HOURLY');
  const punches=[{punchType:'IN',punchTimestamp:new Date('2026-01-05T09:00Z')},
    {punchType:'OUT',punchTimestamp:new Date('2026-01-05T14:00Z')}];
  const calc=(choices:object[]=[],leave:object[]=[])=>run({account:'0',choices},{mode:'HOURLY',rate:'20'},1000,punches,leave);
  const first=await calc();
  expect(first.issues[0]).toMatch(/Choose/);
  const key={day:input.from,basis:first.daily[0].basis};
  expect(await calc([{...key,choice:'ACTUAL'}])).toMatchObject({base:'100.00',issues:[]});
  expect(await calc([{...key,choice:'STANDARD'}])).toMatchObject({base:'160.00',issues:[]});
  await expect(calc([{...key,choice:'CUSTOM',minutes:360}])).rejects.toThrow(/reason/);
  expect(await calc([{...key,choice:'CUSTOM',minutes:360,reason:'Approved'}])).toMatchObject({minutes:300,base:'120.00'});
  const half=[{status:'PAID',day:new Date(input.from),duration:'HALF'}];
  expect(await calc([],half)).toMatchObject({base:'160.00',issues:[]});
  await expect(calc([{...key,choice:'STANDARD'}],half)).rejects.toThrow(/changed/);
  expect(await calc([],[{status:'UNPAID',day:new Date(input.from),duration:'HOURS',minutes:180}])).toMatchObject({base:'100.00',issues:[]});
});

it('allows a smaller repayment or a skip even when the full installment fits',async()=>{
  const edit={account:'0',insufficient:'CUSTOM',customDeduction:'70.25',editReason:'Agreed reduced payment'};
  expect(await run(edit)).toMatchObject({due:'100.00',recovery:'70.25',net:'929.75',issues:[]});
  expect(await run({...edit,account:'950',customDeduction:'30'})).toMatchObject({recovery:'30.00',net:'20.00',issues:[]});
  expect(await run({account:'0',insufficient:'SKIP'})).toMatchObject({recovery:'0.00',net:'1000.00'});
  for(const changes of [{editReason:' '},{customDeduction:'100.01'},{customDeduction:'0'},{account:'950'}]){
    await expect(run({...edit,...changes})).rejects.toThrow();
  }
});
