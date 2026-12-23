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
});
