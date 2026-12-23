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
        employeeCode:randomUUID(),hireDate:new Date()}});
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
      const date = (await roster()).dates[2];
      const assignment = {employeeId:employee.id,locationId,date,assigned:true};
      await server.post('/api/v1/pos/roster').set('Authorization',cashier.auth).send(assignment).expect(403);
      await server.post('/api/v1/pos/roster').set('Authorization',manager.auth).send(assignment).expect(201);
      expect((await roster()).people[0].days).toEqual([date]);
      expect(store.notifyDrawerManager).toBe(true);
      for (const notifyDrawerManager of [true,false]) {
        await server.post('/api/v1/pos/drawer-settings').set('Authorization',admin.auth)
          .send({locationId,notifyDrawerManager,drawerDenominations:[500,1000,2000]}).expect(201);
        const drawer = server.post('/api/v1/pos/cash-drawer/open').set('Authorization',cashier.auth);
        const id = (await drawer.send({openingCash:100}).expect(201)).body.data.id;
        const close = { id, openingCashPlaced:false, countedCard:1, counts:[
          {denomination:500,count:0},{denomination:1000,count:6},{denomination:2000,count:2},
        ] };
        const result = await server.post('/api/v1/pos/cash-drawer/close').set('Authorization',cashier.auth).send(close).expect(201);
        expect(result.body.data).toMatchObject({openingCashPlaced:false,countedCash:'100'});
        expect(result.body.data).not.toHaveProperty('expectedCard');
        for (const user of [admin,manager]) {
          const alerts = await server.get('/api/v1/reports/notifications').set('Authorization',user.auth).expect(200);
          expect(alerts.body.data.items.some((row:any) => row.dedupeKey === 'drawer:'+locationId+':'+id))
            .toBe(user === admin || notifyDrawerManager);
        }
      }
    } finally { await db.$disconnect(); }
  }, 30000);
});
