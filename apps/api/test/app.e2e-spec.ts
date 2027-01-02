import { randomUUID } from 'node:crypto';
import { PrismaClient, Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';

describe('API runtime (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('serves liveness and confirms PostgreSQL readiness', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/health/liveness')
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('ok'));

    await request(app.getHttpServer())
      .get('/api/v1/health/readiness')
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('ok');
        expect(body.database).toBe('connected');
      });
  });

  it('protects user data when no access token is supplied', async () => {
    await request(app.getHttpServer()).get('/api/v1/users').expect(401);
    await request(app.getHttpServer()).get('/api/v1/updates/stream').expect(401);
  });

  it('rejects malformed login input before authentication', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'not-an-email', password: 'short' })
      .expect(400);
  });

  // Only write fixture accounts in the disposable PostgreSQL service used by CI.
  const testUrl = process.env.PHASE11_STRESS_DATABASE_URL;
  const target = testUrl && testUrl === process.env.DATABASE_URL ? new URL(testUrl) : null;
  const isolated = process.env.GITHUB_ACTIONS === 'true' && target?.hostname === '127.0.0.1'
    && target.port === '5544' && target.pathname === '/pos_phase11_test';
  (isolated ? it : it.skip)('separates self changes from staff resets and invalidates old sessions', async () => {
    const db = new PrismaClient();
    const server = request(app.getHttpServer());
    const initial = randomUUID();
    const passwordHash = await bcrypt.hash(initial, 4);
    const create = (role: Role) => db.user.create({
      data: { email: `${randomUUID()}@example.test`, role, passwordHash },
    });
    const login = async (email: string, password: string) => {
      const response = await server.post('/api/v1/auth/login').send({ email, password }).expect(200);
      return response.body.data.accessToken as string;
    };
    try {
      const admin = await create(Role.SUPER_ADMIN);
      const employee = await create(Role.CASHIER);
      const adminToken = await login(admin.email, initial);
      const employeeToken = await login(employee.email, initial);
      const reset = (token: string, id: string, newPassword: string) =>
        server.post(`/api/v1/users/${id}/reset-password`).auth(token, { type: 'bearer' }).send({ newPassword });
      const change = (currentPassword: string, newPassword: string) =>
        server.post('/api/v1/auth/change-password').auth(adminToken, { type: 'bearer' }).send({ currentPassword, newPassword });
      const revoked = (token: string) =>
        server.get('/api/v1/users/me/permissions').auth(token, { type: 'bearer' }).expect(401);
      const staffPassword = randomUUID();
      await reset(employeeToken, admin.id, staffPassword).expect(403);
      await reset(adminToken, admin.id, staffPassword).expect(403);
      await reset(adminToken, employee.id, staffPassword).expect(201);
      await revoked(employeeToken);
      await login(employee.email, staffPassword);
      const ownPassword = randomUUID();
      await change(randomUUID(), ownPassword).expect(401);
      await change(initial, ownPassword).expect(200);
      await revoked(adminToken);
      await login(admin.email, ownPassword);
    } finally {
      await db.$disconnect();
    }
  }, 30000);

  (isolated ? it : it.skip)('starts a manual audit, matches two locations and posts only selected, current differences', async () => {
    const db = new PrismaClient();
    const server = request(app.getHttpServer());
    const password = randomUUID();
    const passwordHash = await bcrypt.hash(password, 4);
    try {
      const company = await db.company.create({ data: { name:randomUUID(), invoicePrefix:randomUUID().slice(0,6) } });
      const store = await db.location.create({ data: { companyId:company.id, name:randomUUID(), type:'RETAIL_STORE' } });
      const account = async (role:Role, locationId = store.id) => {
        const email = randomUUID()+'@example.test';
        const user = await db.user.create({data:{email,passwordHash,role}});
        if (role !== Role.SUPER_ADMIN) await db.userLocationScope.create({data:{userId:user.id,locationId}});
        const login = await server.post('/api/v1/auth/login').send({ email,password }).expect(200);
        return {id:user.id, auth:'Bearer '+login.body.data.accessToken};
      };

      const main = await db.location.create({data:{companyId:company.id, name:randomUUID(), type:'MAIN_WAREHOUSE'}});
      const admin = await account(Role.SUPER_ADMIN);
      const sender = await account(Role.CENTRAL_MANAGER, main.id);
      const receiver = await account(Role.STORE_MANAGER);
      const product = async (count: number) => {
        const variant = await db.variant.create({data:{sku:randomUUID(), name:'Default', product:{create:{
          name:randomUUID(), baseUnit:'packet', unitsPerCarton:10, purchasePrice:1, sellingPrice:2,
        }}}});
        await db.inventoryMovement.create({data:{locationId:main.id,variantId:variant.id,actorId:admin.id,type:'OPENING_STOCK',quantityBaseUnits:count}});
        return variant.id;
      };

      const variantId = await product(10);
      const api = '/api/v1/audits';
      const post = (route:string, body:unknown, user=admin) => server.post(api+route).set('Authorization', user.auth).send(body as object);
      const desk = async (user=admin) => (await server.get(api+'/desk').set('Authorization',user.auth).expect(200)).body.data.sessions;
      const start = {locationIds:[main.id,store.id],pauseMovements:true,pauseSales:false};
      await app.listen(0,'127.0.0.1');
      const controller=new AbortController();
      const deadline=setTimeout(()=>controller.abort(),5000);
      try {
        const stream=await fetch(await app.getUrl()+'/api/v1/updates/stream',{
          headers:{Authorization:receiver.auth},signal:controller.signal,
        });
        expect(stream.headers.get('content-type')).toContain('text/event-stream');
        const reader=stream.body!.getReader();
        let updates='';
        const until=async (event:string)=>{
          while(!updates.includes('data: '+event)){
            const chunk=await reader.read();
            if(chunk.done) throw new Error('Update stream closed early');
            updates+=Buffer.from(chunk.value).toString();
          }
        };
        await until('ready');
        await post('/start',start,sender).expect(403);
        await post('/start',start).expect(201);
        await until('audits');
        expect(updates).not.toContain(store.id);
        expect(updates.match(/data: audits/g)).toHaveLength(1);
      } finally {
        clearTimeout(deadline);
        controller.abort();
      }
      await post('/start',start).expect(409);
      expect(await db.location.findUnique({where:{id:main.id}})).toMatchObject({isAuditLocked:true,auditSalesPaused:false});
      const [wh] = await desk(sender), [shop] = await desk(receiver);
      expect(await desk(receiver)).toHaveLength(1);
      const item = (session:any) => session.countItems.find((i:any)=>i.variantId===variantId);
      expect(item(wh).expectedQtyBase).toBe(10);
      const body = (session:any,reason='misplaced') => ({items:session.countItems.map((i:any)=>({id:i.id,quantity:i.variantId===variantId?5:i.expectedQtyBase,reason}))});
      const submit = (session:any) => '/sessions/'+session.id+'/submit';
      const review = (session:any) => '/sessions/'+session.id+'/review';
      await post(submit(wh),body(wh),receiver).expect(403);
      await post(submit(wh),body(wh,' '),sender).expect(400);
      await post(submit(wh),body(wh),sender).expect(201);
      await post(submit(shop),body(shop),receiver).expect(201);
      expect(await db.inventoryMovement.count({where:{variantId}})).toBe(1);
      expect(await db.inAppNotification.count({where:{userId:admin.id,type:'AUDIT_REVIEW'}})).toBe(2);
      await post('/suggest',{excessId:item(shop).id,missingId:item(wh).id}).expect(201);
      expect(await db.inAppNotification.count({where:{userId:receiver.id,type:'AUDIT_TRANSFER'}})).toBe(1);
      const feed = async (auth:string) => (await server.get('/api/v1/reports/notifications').set('Authorization',auth).expect(200)).body.data.items;
      expect(await feed(admin.auth)).toEqual(expect.arrayContaining([expect.objectContaining({type:'AUDIT_REVIEW'})]));
      expect(await feed(receiver.auth)).toEqual(expect.arrayContaining([expect.objectContaining({type:'AUDIT_TRANSFER'})]));
      const summary = await server.get(api+'/summary').set('Authorization',admin.auth).expect(200);
      expect(summary.body.data).toEqual(expect.arrayContaining([expect.objectContaining({id:main.id,missing:1,checked:wh.countItems.length,matched:wh.countItems.length-1,differences:[expect.objectContaining({quantity:-5})]}),expect.objectContaining({id:store.id,excess:1})]));
      const approve={action:'approve',reason:'checked',version:'SUBMITTED',adjustIds:[item(wh).id]};
      await post(review(wh),approve,sender).expect(403);
      await post(review(wh),approve).expect(201);
      await post(review(wh),approve).expect(409);
      expect(await db.inventoryMovement.findFirst({where:{variantId,referenceId:wh.id}})).toMatchObject({quantityBaseUnits:-5});
      await db.inventoryMovement.create({data:{locationId:store.id,variantId,actorId:admin.id,type:'OPENING_STOCK',quantityBaseUnits:2}});
      await post(review(shop),{...approve,adjustIds:[item(shop).id]}).expect(409);
      await post(review(shop),{...approve,action:'recount',adjustIds:[]}).expect(201);
      const [fresh]=await desk(receiver);
      expect(item(fresh).expectedQtyBase).toBe(2);
      await post(review(fresh),{...approve,version:'ACTIVE',action:'abort',adjustIds:[]}).expect(201);
      expect(await db.location.findUnique({where:{id:store.id}})).toMatchObject({isAuditLocked:false,auditSalesPaused:false});
    } finally { await db.$disconnect(); }
  });

  (isolated ? it : it.skip)('closes short shipments and reconciles mixed deliveries exactly once', async () => {
    const db = new PrismaClient();
    const server = request(app.getHttpServer());
    const password = randomUUID();
    const passwordHash = await bcrypt.hash(password, 4);
    try {
      const company = await db.company.create({ data: { name:randomUUID(), invoicePrefix:randomUUID().slice(0,6) } });
      const store = await db.location.create({ data: { companyId:company.id, name:randomUUID(), type:'RETAIL_STORE' } });
      const account = async (role:Role, locationId = store.id) => {
        const email = randomUUID()+'@example.test';
        const user = await db.user.create({data:{email,passwordHash,role}});
        if (role !== Role.SUPER_ADMIN) await db.userLocationScope.create({data:{userId:user.id,locationId}});
        const login = await server.post('/api/v1/auth/login').send({ email,password }).expect(200);
        return {id:user.id, auth:'Bearer '+login.body.data.accessToken};
      };

      const main = await db.location.create({data:{companyId:company.id, name:randomUUID(), type:'MAIN_WAREHOUSE'}});
      const admin = await account(Role.SUPER_ADMIN);
      const sender = await account(Role.CENTRAL_MANAGER, main.id);
      const receiver = await account(Role.STORE_MANAGER);
      const product = async (count: number) => {
        const variant = await db.variant.create({data:{sku:randomUUID(), name:'Default', product:{create:{
          name:randomUUID(), baseUnit:'packet', unitsPerCarton:10, purchasePrice:1, sellingPrice:2,
        }}}});
        await db.inventoryMovement.create({data:{locationId:main.id,variantId:variant.id,actorId:admin.id,type:'OPENING_STOCK',quantityBaseUnits:count}});
        return variant.id;
      };
      const a = await product(30);
      const b = await product(2);
      const post = (path:string, auth:string, body:object, key=randomUUID()) =>
        server.post('/api/v1/transfers'+path).set('Authorization',auth).set('Idempotency-Key',key).send(body);
      for (const [sent,original,other] of [[5,5,0],[10,7,3],[10,0,10],[10,10,5]]) {
        const created = await post('',sender.auth,{sourceLocationId:main.id,destLocationId:store.id,
          submitForApproval:true,lines:[{variantId:a,cartons:1}]}).expect(201);
        const path = '/'+created.body.data.id;
        await post(path+'/approve',sender.auth,{lines:[{variantId:a,approvedQtyBase:10}]}).expect(201);
        const lines = [{variantId:a,looseBaseUnits:sent}];
        if (sent === 5) await post(path+'/dispatch',sender.auth,{lines}).expect(400);
        const dispatch = await post(path+'/dispatch',sender.auth,{lines,reason:'Limited stock'}).expect(201);
        expect(dispatch.body.data.status).toBe('DISPATCHED');
        if (sent === 5) expect(dispatch.body.data.notes).toContain('0.5 cartons · 5 packets sent');
        await post(path+'/dispatch',sender.auth,{lines}).expect(409);
        const receipt = {lines:[{variantId:a,expectedOutstandingQtyBase:sent,receivedQtyBase:original,
          ...(other > 0 && {replacementVariantId:b,replacementQtyBase:other,discrepancyNotes:'Mixed box'})}]};
        const key = randomUUID();
        for (let attempt=0; attempt<2; attempt++) {
          const received = await post(path+'/receive',receiver.auth,receipt,key).expect(201);
          expect(received.body.data.status).toBe('RECEIVED');
        }
      }
      const balance = async (locationId:string,variantId:string,stockState:'IN_TRANSIT'|'AVAILABLE'='AVAILABLE') =>
        (await db.inventoryMovement.aggregate({where:{locationId,variantId,stockState},_sum:{quantityBaseUnits:true}}))._sum.quantityBaseUnits;
      expect(await balance(main.id,a)).toBe(8);
      expect(await balance(main.id,a,'IN_TRANSIT')).toBe(0);
      expect(await balance(main.id,b)).toBe(-16);
      expect(await balance(store.id,a)).toBe(22);
      expect(await balance(store.id,b)).toBe(18);
      const alerts = await server.get('/api/v1/reports/notifications').set('Authorization',admin.auth).expect(200);
      const issues = alerts.body.data.items.filter((item:any)=>item.type==='TRANSFER_EXCEPTION');
      expect(issues).toHaveLength(4);
      expect(issues.some((item:any)=>item.message.includes('negative stock') && item.message.includes('Mixed box'))).toBe(true);
    } finally { await db.$disconnect(); }
  }, 30000);

  (isolated ? it : it.skip)('schedules duty, closes blind and delivers outlet-specific alerts', async () => {
    const db = new PrismaClient();
    const server = request(app.getHttpServer());
    const password = randomUUID();
    const passwordHash = await bcrypt.hash(password, 4);
    try {
      const company = await db.company.create({ data: { name:randomUUID(), invoicePrefix:randomUUID().slice(0,6) } });
      const store = await db.location.create({ data: { companyId:company.id, name:randomUUID(), type:'RETAIL_STORE' } });
      const locationId = store.id;
      const account = async (role:Role) => {
        const email = randomUUID()+'@example.test';
        const user = await db.user.create({data:{email,passwordHash,role}});
        if (role !== Role.SUPER_ADMIN) await db.userLocationScope.create({data:{userId:user.id,locationId}});
        const login = await server.post('/api/v1/auth/login').send({ email,password }).expect(200);
        return {id:user.id, auth:'Bearer '+login.body.data.accessToken};
      };
      const admin = await account(Role.SUPER_ADMIN);
      const manager = await account(Role.STORE_MANAGER);
      const cashier = await account(Role.CASHIER);
      const employee = await db.employee.create({data:{userId:cashier.id, locationId, firstName:'Test',lastName:'Employee',
        employeeCode:randomUUID(),hireDate:new Date('2020-01-01')}});
      const limit = '/api/v1/users/'+cashier.id+'/discount-limit';
      const changeLimit = (body:object) => server.patch(limit).set('Authorization',admin.auth).send({...body, reason:'Test limit'});
      await changeLimit({discountLimitAmount: 125.50}).expect(200);
      const readLimit = async () => (await server.get('/api/v1/users/me/discount-limit').set('Authorization',cashier.auth).expect(200)).body.data;
      expect((await readLimit()).discountLimitAmount).toBe('125.5');
      await changeLimit({discountLimitPercent: 10,discountLimitAmount: 10}).expect(400);
      await changeLimit({discountLimitPercent: 10}).expect(200);
      expect(await readLimit()).toMatchObject({discountLimitAmount:null,discountLimitPercent:'10'});
      await changeLimit({discountLimitAmount: 0}).expect(200);
      expect((await readLimit()).discountLimitAmount).toBe('0');
      const roster = async () => (await server.get('/api/v1/pos/roster').set('Authorization',cashier.auth).expect(200)).body.data;
      const today = (await roster()).today;
      const date = new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
      const assignment = {employeeId:employee.id,locationId,date,assigned:true};
      await server.post('/api/v1/pos/roster').set('Authorization',cashier.auth).send(assignment).expect(403);
      await server.post('/api/v1/pos/roster').set('Authorization',manager.auth).send(assignment).expect(201);
      const history = await server.get('/api/v1/attendance/me/history').set('Authorization',cashier.auth).expect(200);
      expect(history.body.data.days.at(-2)).toMatchObject({date,scheduled:true,status:'absent'});
      const report = await server.get('/api/v1/attendance/locations/'+locationId+'/reports').query({date,period:'daily'}).set('Authorization',manager.auth).expect(200);
      expect(report.body.data.employees[0].entries[0]).toMatchObject({date,scheduled:true,missed:true});
      const profile = await server.get('/api/v1/staff-records/'+employee.id).query({month:date.slice(0,7)}).set('Authorization',admin.auth).expect(200);
      expect(profile.body.data.roster).toMatchObject({dates:[date],missed:[date],completed:[date]});
      const root='/api/v1/staff-records/';
      const post=(url:string,body:object,user=admin)=>server.post(root+url).set('Authorization',user.auth).send(body);
      const path=employee.id+'/';
      const settings={mode:'HOURLY',rate:'100',hours:'8',priority:'BANK',week:'1'};
      await post(path+'settings',settings,cashier).expect(403);
      await post(path+'settings',settings).expect(201);
      await post('leave/request',{from:date,to:date,reason:'Family'},cashier).expect(201);
      const leave=await db.staffLeave.findFirstOrThrow({where:{employeeId:employee.id}});
      await post('leave/'+leave.id+'/decision',{status:'PAID'},cashier).expect(403);
      await post('leave/'+leave.id+'/decision',{status:'PAID'},manager).expect(201);
      const afterLeave=await server.get('/api/v1/attendance/me/history').set('Authorization',cashier.auth).expect(200);
      expect(afterLeave.body.data.days.at(-2)).toMatchObject({date,status:'leave'});
      const loan=(await post(path+'loans',{kind:'LOAN',amount:'1000',monthlyInstallment:'100',frequency:'WEEKLY',start:date,terms:'Weekly'}).expect(201)).body.data;
      const input={from:date,to:date,bonus:'0',allowances:'0',account:'540',bankDate:date,reference:'BANK1',insufficient:'ASK',override:'',note:''};
      // Manager schedules use the same attendance, leave, loan and payroll records as staff.
      const lead=await db.employee.create({data:{userId:manager.id,locationId,firstName:'Test',lastName:'Manager',employeeCode:randomUUID(),hireDate:new Date('2020-01-01')}});
      const peer=await account(Role.STORE_MANAGER);
      const leadDay={...assignment,employeeId:lead.id};
      const otherDay=new Date(Date.parse(date)-86400000).toISOString().slice(0,10);
      const batch=(auth:string,changes:unknown[])=>server.post('/api/v1/pos/roster/batch').set('Authorization',auth).send({changes});
      await batch(peer.auth,[leadDay]).expect(403);
      await batch(manager.auth,[leadDay]).expect(403);
      await batch(admin.auth,[leadDay,{...leadDay,date:otherDay}]).expect(201);
      await batch(admin.auth,[leadDay]).expect(201);
      const notices=await server.get('/api/v1/reports/notifications').set('Authorization',manager.auth).expect(200);
      expect(notices.body.data.items.filter((i:any)=>i.type==='DUTY_CHANGED')).toHaveLength(1);
      const team=await server.get('/api/v1/pos/roster').set('Authorization',admin.auth).expect(200);
      expect(team.body.data.people).toEqual(expect.arrayContaining([expect.objectContaining({id:lead.id,role:'STORE_MANAGER'})]));
      await post('leave/request',{from:date,to:date,reason:'Family'},manager).expect(201);
      const requestId=(await db.staffLeave.findFirstOrThrow({where:{employeeId:lead.id}})).id;
      const inbox=await server.get('/api/v1/staff-records/leave/list?team=yes').set('Authorization',peer.auth).expect(200);
      expect(inbox.body.data.some((r:any)=>r.id===requestId)).toBe(false);
      await post('leave/'+requestId+'/decision',{status:'PAID'},peer).expect(409);
      await post('leave/'+requestId+'/decision',{status:'PAID'}).expect(201);
      await post(lead.id+'/settings',settings).expect(201);
      await post(lead.id+'/loans',{kind:'LOAN',amount:'1000',monthlyInstallment:'100',frequency:'WEEKLY',start:date,terms:'Weekly'}).expect(201);
      const leadDraft=(await post(lead.id+'/draft',{...input,from:otherDay}).expect(201)).body.data;
      expect(leadDraft.result).toMatchObject({hours:'8.00',base:'800.00',paid:[date],absences:[otherDay],recovery:'100.00',net:'160.00'});
      await post(lead.id+'/approve',{revision:leadDraft.revision,convert:'NO'}).expect(201);
      await batch(admin.auth,[{...leadDay,assigned:false},{...leadDay,date:today}]).expect(409);
      expect(await db.dutyDay.count({where:{employeeId:lead.id}})).toBe(2);
      const fixedFrom=new Date(Date.parse(otherDay)-7*86400000).toISOString().slice(0,10);
      const fixedTo=new Date(Date.parse(otherDay)-86400000).toISOString().slice(0,10);
      await post(lead.id+'/settings',{...settings,mode:'FIXED',rate:'700'}).expect(201);
      await batch(admin.auth,[{...leadDay,date:fixedFrom}]).expect(201);
      const fixedDraft=(await post(lead.id+'/draft',{...input,from:fixedFrom,to:fixedTo,bankDate:fixedTo}).expect(201)).body.data;
      expect(fixedDraft.result).toMatchObject({base:'700.00',absences:[fixedFrom],net:'160.00'});
      await batch(admin.auth,[{...leadDay,date:fixedFrom,assigned:false}]).expect(201);
      await post(lead.id+'/approve',{revision:fixedDraft.revision,convert:'NO'}).expect(409);
      expect(await db.auditEvent.count({where:{targetEntity:'DutyDay',targetId:locationId+':'+lead.id,action:'DUTY_REMOVED',actorId:admin.id}})).toBe(1);
      const draft=(await post(path+'draft',input).expect(201)).body.data;
      expect(draft.result).toMatchObject({base:'800.00',net:'160.00',absences:[],recovery:'100.00'});
      expect(await db.repayment.count({where:{loanId:loan.id}})).toBe(0);
      const approval={revision:draft.revision,convert:'NO'};
      const approved=(await post(path+'approve',approval).expect(201)).body.data;
      await post(path+'approve',approval).expect(409);
      await post(path+'payroll/'+approved.id+'/pay',{reference:'Cash',expectedRevision:draft.revision}).expect(201);
      expect(await db.repayment.count({where:{loanId:loan.id,status:'CONFIRMED'}})).toBe(1);
      await post(path+'draft',input).expect(409);
      await post('leave/request',{from:date,to:date,reason:'Repeat'},cashier).expect(409);
      const earlier=new Date(Date.parse(date)-86400000).toISOString().slice(0,10);
      const extra=(await post(path+'draft',{...input,from:earlier,to:earlier,account:'500'}).expect(201)).body.data;
      expect(extra.result.net).toBe('-500.00');
      await post(path+'approve',{revision:extra.revision,convert:'NO'}).expect(403);
      await post(path+'approve',{revision:extra.revision,convert:'YES',loanId:loan.id}).expect(201);
      expect(Number((await db.loan.findUniqueOrThrow({where:{id:loan.id}})).amount)).toBe(1500);

      const main = await db.location.create({data:{companyId:company.id,name:randomUUID(),type:'MAIN_WAREHOUSE'}});
      const sub = await db.location.create({data:{companyId:company.id,name:randomUUID(),type:'SUB_WAREHOUSE',parentId:main.id}});
      await db.location.update({where:{id:locationId},data:{parentId:sub.id}});
      const variant = await db.variant.create({data:{sku:randomUUID(), name:'Test', product:{create:{name:randomUUID(),baseUnit:'piece',purchasePrice:1,sellingPrice:12.50}}}});
      for (const [sourceLocationId,destLocationId] of [[store.id,sub.id],[store.id,main.id],[sub.id,main.id]]) {
        const transfer = await server.post('/api/v1/transfers').set('Authorization',sourceLocationId === store.id ? manager.auth : admin.auth)
          .set('Idempotency-Key',randomUUID()).send({sourceLocationId,destLocationId,submitForApproval:true,lines:[{variantId:variant.id,looseBaseUnits:1}]}).expect(201);
        expect(transfer.body.data).toMatchObject({sourceLocationId,destLocationId,status:'PENDING_APPROVAL'});
      }
      await db.inventoryMovement.create({data:{locationId,variantId:variant.id,actorId:admin.id,type:'OPENING_STOCK',quantityBaseUnits:10}});
      expect(store.notifyDrawerManager).toBe(true);
      for (const notifyDrawerManager of [true,false]) {
        await server.post('/api/v1/pos/drawer-settings').set('Authorization',admin.auth)
          .send({locationId,notifyDrawerManager,drawerDenominations:[500,1000,2000]}).expect(201);
        const drawer = server.post('/api/v1/pos/cash-drawer/open').set('Authorization',cashier.auth);
        const id = (await drawer.send({openingCash:500}).expect(201)).body.data.id;
        for (const systemAmount of [12.34,18.66]) {
          await server.post('/api/v1/sales').set('Authorization',cashier.auth).set('Idempotency-Key',randomUUID())
            .send({locationId,cashDrawerId:id,paymentMethod:'CASH',paymentAmount:12.50,cashTenderedAmount:15,systemAmount,
              lines:[{variantId:variant.id,quantity:1,enteredUnit:'BASE_UNIT'}]}).expect(201);
        }
        const current = await server.get('/api/v1/pos/cash-drawer').set('Authorization',cashier.auth).expect(200);
        expect(current.body.data.drawer.systemAmount).toBe('31');
        const route='/api/v1/pos/cash-drawer/expenses';
        const input={id:randomUUID(),drawerId:id,category:'Stationery',amount:5,description:'Pens',receipt:'R-1'};
        const spend=(data:typeof input)=>server.post(route).set('Authorization',cashier.auth).send(data);
        await spend({...input,amount:26}).expect(400);
        await spend(input).expect(201);
        await spend(input).expect(201);
        const attempts=await Promise.all([1,2].map(()=>spend({...input,id:randomUUID(),amount:15})));
        expect(attempts.map(r=>r.status).sort()).toEqual([201,400]);
        const remove=(auth:string,expenseId:string)=>server.post(route+'/void').query({locationId}).set('Authorization',auth).send({id:expenseId,reason:'Duplicate receipt'});
        const extra=attempts.find(r=>r.status===201)!.body.data.id;
        await remove(cashier.auth,extra).expect(403);
        await remove(manager.auth,extra).expect(201);
        await remove(admin.auth,extra).expect(409);
        const list=await server.get(route).query({locationId}).set('Authorization',manager.auth).expect(200);
        expect(list.body.data.drawers.find((d:any)=>d.id===id).total).toBe('5');
        const close = { id, expenseTotal:5, checkoutSystemAmount:31, systemAmount:32, openingCashPlaced:false, countedCard:1, counts:[
          {denomination:500,count:0},{denomination:1000,count:6},{denomination:2000,count:23},
        ] };
        await server.post('/api/v1/pos/cash-drawer/close').set('Authorization',cashier.auth).send({...close,checkoutSystemAmount:30}).expect(409);
        await server.post('/api/v1/pos/cash-drawer/close').set('Authorization',cashier.auth).send({...close,expenseTotal:0}).expect(409);
        const result = await server.post('/api/v1/pos/cash-drawer/close').set('Authorization',cashier.auth).send(close).expect(201);
        await remove(admin.auth,input.id).expect(409);
        expect(result.body.data).toMatchObject({openingCashPlaced:false,countedCash:'520',expenseTotal:'5'});
        expect(result.body.data).not.toHaveProperty('expectedCard');
        const settlements = await server.get('/api/v1/reports/cash-settlements').query({from:today,to:today,locationId}).set('Authorization',admin.auth).expect(200);
        expect(settlements.body.data.find((row:any)=>row.id===id)).toMatchObject({systemAmount:'32.00',netDeposit:'31.00',expenseTotal:'5.00',expenses:expect.arrayContaining([expect.objectContaining({voidReason:'Duplicate receipt'})]),expectedCash:'20.00',countedCash:'20.00',cashDifference:'0.00'});
        for (const user of [admin,manager]) {
          const alerts = await server.get('/api/v1/reports/notifications').set('Authorization',user.auth).expect(200);
          expect(alerts.body.data.items.some((row:any) => row.dedupeKey === 'drawer:'+locationId+':'+id))
            .toBe(user === admin || notifyDrawerManager);
        }
      }
    } finally { await db.$disconnect(); }
  }, 30000);
  (isolated ? it : it.skip)('values supplier deliveries by week, protects costs and audits corrections', async () => {
    const db = new PrismaClient();
    const server = request(app.getHttpServer());
    const password = randomUUID();
    const passwordHash = await bcrypt.hash(password,4);
    const login = async (role: Role) => {
      const email=randomUUID()+'@example.test';
      const user=await db.user.create({data:{email,passwordHash,role}});
      const res=await server.post('/api/v1/auth/login').send({email,password}).expect(200);
      return {user, token:res.body.data.accessToken};
    };
    try {
      const {user,token}=await login(Role.SUPER_ADMIN);
      const cashier=await login(Role.CASHIER);
      const brand='/api/v1/workspace-brand';
      await server.patch(brand).auth(cashier.token,{type:'bearer'}).send({name:'Test'}).expect(403);
      await server.patch(brand).auth(token,{type:'bearer'}).send({name:'  '}).expect(400);
      await server.patch(brand).auth(token,{type:'bearer'}).send({name:'Demo Market'}).expect(200);
      expect((await server.get(brand).expect(200)).body.data.name).toBe('Demo Market');
      const company=await db.company.create({data:{name:'Demo',requireCheckoutDrawer:false,invoicePrefix:randomUUID().slice(0,8),currency:'USD'}});
      const site=await db.location.create({data:{name:'Demo warehouse',companyId:company.id,type:'MAIN_WAREHOUSE'}});
      const product=await db.product.create({data:{name:'Rice',baseUnit:'packet',unitsPerCarton:10,purchasePrice:0,sellingPrice:15,variants:{create:{sku:randomUUID(),name:'Default'}}},include:{variants:true}});
      const variantId=product.variants[0].id;
      const url='/api/v1/costing?locationId='+site.id+'&variantId='+variantId;
      const get=async()=> (await server.get(url).auth(token,{type:'bearer'}).expect(200)).body.data.rows[0];
      await server.get(url).auth(cashier.token,{type:'bearer'}).expect(403);
      const movement={actorId:user.id,variantId,locationId:site.id};
      await db.inventoryMovement.create({data:{...movement,type:'OPENING_STOCK',quantityBaseUnits:100}});
      expect((await get()).average).toBeNull();
      const price=async()=>{
        const products=(await server.get('/api/v1/products?locationId='+site.id).auth(token,{type:'bearer'}).expect(200)).body.data;
        return products.find((p:any)=>p.id===product.id).variants[0].checkoutPrice;
      };
      expect(await price()).toBe('15');
      const revise=(kind:string,amount:string,lineId?:string)=>server.post('/api/v1/costing/revisions').auth(token,{type:'bearer'}).send({companyId:company.id,variantId,amount,kind,lineId,reason:'Invoice verified'});
      await revise('opening','8').expect(201);
      const receipt=(key:string,unitCost?:string,amountPaid='3000')=>server.post('/api/v1/receiving/receipts').auth(token,{type:'bearer'}).set('Idempotency-Key',key).send({locationId:site.id,supplierName:'Supplier',receiptNumber:key,amountPaid,paymentReference:"BANK-1",lines:[{variantId,cartons:50,unitCost}]});
      const key=randomUUID();
      await receipt(key).expect(400);
      await receipt(key,'10','5001').expect(400);
      await receipt(key,'10').expect(201);
      await receipt(key,'10').expect(201);
      await db.inventoryMovement.create({data:{...movement,type:'SALE',quantityBaseUnits:-200}});
      const immediate=await db.purchaseOrder.findFirstOrThrow({where:{locationId:site.id,number:key.toUpperCase()},include:{payments:true}});
      expect(immediate.payments).toHaveLength(1);
      expect(Number(immediate.payments[0].amount)).toBe(3000);
      const order=await db.purchaseOrder.create({data:{number:randomUUID(),supplierName:'Other',actorId:user.id,currency:'USD',locationId:site.id,lines:{create:{variantId,quantity:500,unitCost:12}}}});
      await server.post('/api/v1/receiving/receipts').auth(token,{type:'bearer'}).set('Idempotency-Key',randomUUID()).send({purchaseOrderId:order.id,locationId:site.id,supplierName:'Other',receiptNumber:randomUUID(),lines:[{variantId,cartons:20}]}).expect(201);
      const row=await get();
      expect(row).toMatchObject({average:'10.25',units:600,current:{quantity:800,value:'8200',salesCost:'2050.00'}});
      expect(await price()).toBe('10.25');
      const store=await db.location.create({data:{name:'Store',type:'RETAIL_STORE',companyId:company.id}});
      await db.inventoryMovement.createMany({data:[
        {...movement,type:'TRANSFER_DISPATCH',quantityBaseUnits:-10},
        {...movement,locationId:store.id,type:'TRANSFER_RECEIPT',quantityBaseUnits:10}
      ]});
      const cart={locationId:store.id,lines:[{variantId,quantity:1,enteredUnit:'BASE_UNIT'}]};
      const quote=async()=>Number((await server.post('/api/v1/sales/quote').auth(token,{type:'bearer'}).send(cart).expect(201)).body.data.grossTotal);
      expect(await quote()).toBe(10.25);
      const change=(sellingPrice:number|null)=>server.patch('/api/v1/products/'+product.id+'/prices').auth(token,{type:'bearer'}).send({sellingPrice,reason:'Verified pricing'}).expect(200);
      await change(15);
      expect(await quote()).toBe(15);
      expect(await price()).toBe('15');
      await change(null);
      expect(await quote()).toBe(10.25);
      await server.post('/api/v1/sales').auth(token,{type:'bearer'}).set('Idempotency-Key',randomUUID()).send({...cart,paymentMethod:'CASH',paymentAmount:10.25,cashTenderedAmount:11}).expect(201);
      await revise('receipt','11',row.receipts[1].id).expect(201);
      expect((await get()).average).toBe('10');
      expect(await price()).toBe('10');
    }finally{await db.$disconnect()}
  },20000);
});
