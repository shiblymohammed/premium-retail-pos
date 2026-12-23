import { AuditsService } from './audits.service';
import { ForbiddenException } from '@nestjs/common';

describe('Manual audit permissions', () => {
  const service = new AuditsService({} as never, {} as never);
  const manager = { role: 'STORE_MANAGER', userId:'u', locationIds:['a'], email:'test@example.test' };
  it('keeps all audit decisions with the superadmin', async () => {
    await expect(service.start({locationIds:['a'],pauseMovements:false,pauseSales:false}, manager)).rejects.toThrow(ForbiddenException);
    await expect(service.review('a',{action:'approve',reason:'checked',adjustIds:[],version:'SUBMITTED'},manager)).rejects.toThrow(ForbiddenException);
    await expect(service.suggest({excessId:'a',missingId:'b'},manager)).rejects.toThrow(ForbiddenException);
  });
});
