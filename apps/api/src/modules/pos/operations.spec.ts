import { Prisma, Role } from '@prisma/client';
import { OperationsController } from './operations.controller';
import { PosService } from './pos.service';

const actor = { userId:'cashier', role:Role.CASHIER, locationIds:['outlet'], email:'test@example.org' };
const counts = [{denomination:1000,count:6},{denomination:2000,count:2}];
const change = {employeeId:'staff', locationId:'outlet', date:'2027-01-01', assigned:true};

describe('Duty roster and drawer', () => {
  it.each([
    [Role.STORE_MANAGER, 'RETAIL_STORE'],
    [Role.SUB_WAREHOUSE_MANAGER, 'SUB_WAREHOUSE'],
    [Role.CENTRAL_MANAGER, 'MAIN_WAREHOUSE'],
  ])('restricts %s to their assigned workplace', async (role,type) => {
    const tx = { $queryRaw:jest.fn().mockResolvedValue([{id:'staff'}]),
      employee:{findMany:jest.fn().mockResolvedValue([{id:'staff',userId:'user',locationId:'outlet'}])},
      payrollRecord:{findMany:jest.fn().mockResolvedValue([])}, auditEvent:{createMany:jest.fn()},
      inAppNotification:{createMany:jest.fn()},dutyDay:{findMany:jest.fn().mockResolvedValue([]),createMany:jest.fn()} };
    const controller = new OperationsController({ $transaction: (fn:any) => fn(tx) } as any);
    await expect(controller.assign({...actor,role}, {...change,locationId:'other'})).rejects.toThrow();
    await expect(controller.assign(actor,change)).rejects.toThrow();
    await controller.assign({...actor,role},change);
    expect(tx.employee.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
      location:{type,isActive:true},user:{isActive:true,role:{in:[Role.CASHIER,Role.STAFF,Role.INVENTORY]}}
    })}));
    expect(tx.dutyDay.createMany).toHaveBeenCalledTimes(1);
  });

  it.each([[500,0,true,0,25,0],[500,0,true,2,30,0],[500,5,false,1,25,0],[500,0,true,0,35,10]])('reconciles opening %d and card %d with manager alerts %s',async(opening,card,enabled,groups,sales,expenseTotal) => {
    const drawer = { id:'drawer',expenseTotal:new Prisma.Decimal(expenseTotal),openingCash:new Prisma.Decimal(opening) };
    const store = { id:'outlet',type:'RETAIL_STORE',isActive:true,drawerDenominations:[500,2000], notifyDrawerManager:enabled };
    const db:any = {
      $transaction:(fn:any) => fn(db), $queryRaw:jest.fn(),
      location:{findUnique:async()=>store,findUniqueOrThrow:async()=>store},
      cashDrawerSession:{findFirst:async()=>drawer,update:async({data}:any)=>Object.assign(drawer,data,{ countedCard:new Prisma.Decimal(data.countedCard) })},
      invoicePayment:{groupBy:async()=>[{method:'CASH',_sum:{amount:sales+5,systemAmount:75}}]},invoiceRefund:{groupBy:async()=>[{method:'CASH',_sum:{amount:5}}]},
      user:{findMany:jest.fn().mockResolvedValue([{id:'admin'}]),findUniqueOrThrow:async()=>actor},
      inAppNotification:{createMany:jest.fn()},
    };
    const service = new PosService(db);
    const dto = { id:'drawer',expenseTotal,counts:[{denomination:500,count:1},{denomination:2000,count:26}],openingCashPlaced:false,countedCard:card };
    await expect(service.closeCashDrawer(actor,{...dto,counts:[counts[0],counts[0]]})).rejects.toThrow('Denominations changed');
    const result = await service.closeCashDrawer(actor,dto);
    expect(result.countedCash?.toFixed(2)).toBe('525.00');
    expect(result.systemAmount?.toNumber()).toBe(75);
    expect(result.openingCashPlaced).toBe(false);
    expect(result).not.toHaveProperty('expectedCash');
    expect(result).not.toHaveProperty('expectedCard');
    await service.closeCashDrawer(actor,dto);
    expect(db.inAppNotification.createMany).toHaveBeenCalledTimes(groups ? 1 : 0);
    if (groups) {
      const where = db.user.findMany.mock.calls[0][0].where;
      expect(where.OR).toHaveLength(groups);
      expect(where.OR[0]).toEqual({role:'SUPER_ADMIN'});
      if (enabled) expect(where.OR[1]).toEqual({role:'STORE_MANAGER', locationScopes:{some:{locationId:'outlet'}}});
    }
  });
});

describe('Bulk cash drawer settings', () => {
  const locationIds = ['one','two'];
  const updateMany = jest.fn();
  const findMany = jest.fn();
  const controller = new OperationsController({ $transaction: (fn:any) => fn({location:{updateMany,findMany}}) } as any);
  it('preserves notes and coins when only changing manager alerts', async () => {
    updateMany.mockResolvedValueOnce({count:2});
    await controller.configureOutlets({locationIds,notifyDrawerManager:false});
    expect(updateMany).toHaveBeenCalledWith({where:{id:{in:locationIds},isActive:true,type:'RETAIL_STORE'},data:{notifyDrawerManager:false}});
  });
  it('rejects stale selections within the transaction', async () => {
    updateMany.mockResolvedValueOnce({count:1});
    await expect(controller.configureOutlets({locationIds,notifyDrawerManager:true})).rejects.toThrow('active retail');
  });
  it('rejects mixed currencies and empty patches', async () => {
    findMany.mockResolvedValueOnce(['USD','EUR'].map(currency=>({company:{currency}})));
    await expect(controller.configureOutlets({locationIds,drawerDenominations:[100]})).rejects.toThrow('same currency');
    await expect(controller.configureOutlets({locationIds})).rejects.toThrow('Choose settings');
  });
});
