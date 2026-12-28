import { ExpenseDto, VoidExpenseDto } from './dto/expense.dto';
import {priceCatalogue} from '../inventory/pricing';
import { can, PermissionKey } from '../../common/decorators/permission.decorator';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CashDrawerSession, InvoiceStatus, LocationType, Prisma, Role } from '@prisma/client';
import { CloseCashDrawerDto, OpenCashDrawerDto } from './dto/cash-drawer.dto';
import type { RequestUser } from '../../common/decorators/current-user.decorator';
import { CHECKOUT_ROLES, checkoutLocationId } from './checkout-access';
import { PrismaService } from '../../prisma/prisma.service';

type Operator = Pick<RequestUser, 'userId' | 'role' | 'locationIds' | 'permissionOverrides'>;

@Injectable()
export class PosService {
  constructor(private readonly prisma: PrismaService) {}

  async getTerminalContext(actor: Operator, requestedLocationId?: string) {
    const roleDefault = CHECKOUT_ROLES.includes(actor.role as Role);
    const access = {
      checkout: can(actor, 'sales.checkout', roleDefault),
      drawer: can(actor, 'cash.drawer', roleDefault),
      receipts: can(actor, 'sales.receipts', roleDefault),
    };
    const permission = access.checkout ? 'sales.checkout' : access.drawer ? 'cash.drawer' : 'sales.receipts';
    const location = await this.getCheckoutLocation(actor, requestedLocationId, permission);

    return { access,
      cashierUserId: actor.userId,
      location: {
        id: location.id,
        name: location.name,
        type: location.type,
        currency: location.company.currency,
        timezone: location.company.timezone,
        isAuditLocked: location.auditSalesPaused,
        requireCheckoutDrawer: location.company.requireCheckoutDrawer,
      },
    };
  }

  async findCustomers(actor: Operator, requestedLocationId?: string, search?: string) {
    const location = await this.getCheckoutLocation(actor, requestedLocationId);
    const query = search?.trim();
    if (!query || query.length < 2) return [];
    if (query.length > 100) throw new BadRequestException('Search for up to 100 characters');
    return this.prisma.customerCreditAccount.findMany({
      where: { locationId: location.id, OR: [
        { name: { contains: query, mode: 'insensitive' } }, { code: { contains: query, mode: 'insensitive' } },
      ] },
      select: { name: true, code: true }, orderBy: [{ name: 'asc' }, { code: 'asc' }], take: 20,
    });
  }

  async getOfflineCatalog(actor: Operator, requestedLocationId?: string) {
    const location=await this.getCheckoutLocation(actor, requestedLocationId);
    const products=await this.prisma.product.findMany({
      // The current catalogue schema is global (Product has no companyId); only safe sale fields are exposed here.
      where: { isActive: true, variants: { some: { isActive: true } } },
      select: {
        id: true,
        name: true,
        baseUnit: true,
        unitsPerCarton: true,
        sellByCarton: true,
        hasVariants: true,
        priceMode:true, sellingPrice: true,
        variants: {
          where: { isActive: true },
          select: { id: true, sku: true, barcode: true, name: true, isActive: true },
          orderBy: { sku: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });
    return this.prisma.$transaction(tx=>priceCatalogue(tx,location.companyId,products),{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }

  async logCartDeletion(
    actor: Operator,
    input: { variantId: string; quantityRemoved: number; reason?: string },
    requestedLocationId?: string,
  ) {
    const location = await this.getCheckoutLocation(actor, requestedLocationId);
    const variant = await this.prisma.variant.findFirst({
      // Keep the audit possible if the catalogue item was deactivated while it remained in a draft basket.
      where: { id: input.variantId },
      select: { id: true },
    });
    if (!variant) throw new BadRequestException('The removed item variant does not exist');
    if (!Number.isSafeInteger(input.quantityRemoved) || input.quantityRemoved < 1) {
      throw new BadRequestException('quantityRemoved must be a positive safe integer');
    }

    return this.prisma.cartDeletionLog.create({
      data: {
        locationId: location.id,
        cashierUserId: actor.userId,
        variantId: variant.id,
        quantityRemoved: input.quantityRemoved,
        reason: input.reason?.trim() || null,
      },
    });
  }

  async recentReceipts(actor: Operator, requestedLocationId?: string, invoiceNumber?: string) {
    const location = await this.getCheckoutLocation(actor, requestedLocationId, 'sales.receipts');
    const search = invoiceNumber?.trim().slice(0, 100);
    return this.prisma.invoice.findMany({
      where: {
        locationId: location.id,
        status: InvoiceStatus.FINALIZED,
        ...(actor.role === Role.CASHIER ? { cashierUserId: actor.userId } : {}),
        ...(search ? { invoiceNumber: { contains: search, mode: 'insensitive' } } : {}),
      },
      select: {
        id: true, invoiceNumber: true, createdAt: true, grossTotal: true, discountTotal: true, netTotal: true,
        payment: { select: { method: true, amount: true, cashTenderedAmount: true, changeGivenAmount: true } },
        returns: { select: {
          returnNumber: true, processedAt: true,
          refund: { select: { amount: true, method: true } },
          lines: { select: {
            id: true, saleLineId: true, quantityBaseUnits: true, disposition: true, refundAmount: true,
          } },
        } },
        lines: { select: {
          id: true, quantityBaseUnits: true, enteredUnit: true, conversionRatioUsed: true, unitPriceAtSale: true, lineTotal: true,
          variant: { select: { sku: true, name: true, product: { select: { name: true, baseUnit: true } } } },
        } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 25,
    });
  }

  private canVoid(actor: Operator) {
    return actor.role === Role.STORE_MANAGER || actor.role === Role.SUPER_ADMIN;
  }

  async listExpenses(actor: Operator, requestedLocationId?: string) {
    const {id:locationId}=await this.getCheckoutLocation(actor,requestedLocationId,'cash.drawer');
    const canVoid=this.canVoid(actor);
    const drawers=await this.prisma.cashDrawerSession.findMany({
      where:{locationId,closedAt:null,...(!canVoid && {operatorId:actor.userId})},
      select:{id:true,operatorId:true,operator:{select:{email:true}},expenseTotal:true,
        expenses:{orderBy:{createdAt:'desc'},include:{reviewer:{select:{email:true}}}}}
    });
    return {canVoid,drawers:drawers.map(d=>({id:d.id,own:d.operatorId===actor.userId,operator:d.operator.email,
      total:d.expenseTotal,expenses:d.expenses}))};
  }

  async recordExpense(actor:Operator,dto:ExpenseDto,requestedLocationId?:string){
    const {id:locationId}=await this.getCheckoutLocation(actor,requestedLocationId,'cash.drawer');
    return this.prisma.$transaction(async tx=>{
      // Serialize with drawer close, other withdrawals and manager voids.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId} FOR UPDATE`;
      const drawer=await tx.cashDrawerSession.findFirst({where:{id:dto.drawerId,locationId,operatorId:actor.userId,closedAt:null}});
      if(!drawer)throw new ConflictException('Open your own cash drawer before recording an expense.');
      const description=dto.description.trim(), receipt=dto.receipt?.trim()||null;
      const prior=await tx.storeExpense.findUnique({where:{id:dto.id}});
      if(prior){
        if(prior.drawerId===drawer.id && prior.amount.equals(dto.amount) && prior.description===description &&
           prior.category===dto.category && prior.receipt===receipt && !prior.voidedAt)return prior;
        throw new ConflictException('This entry changed. Check expense history before retrying.');
      }
      const totals=await this.drawerTotals(tx,drawer);
      if(totals.expectedCash.sub(drawer.openingCash).lt(dto.amount))
        throw new BadRequestException('Insufficient cash sales after refunds and expenses. Opening cash cannot be used.');
      const expense=await tx.storeExpense.create({data:{id:dto.id,drawerId:drawer.id,category:dto.category,amount:dto.amount,description,receipt}});
      await tx.cashDrawerSession.update({where:{id:drawer.id},data:{expenseTotal:{increment:dto.amount}}});
      return expense;
    });
  }

  async voidExpense(actor:Operator,dto:VoidExpenseDto,requestedLocationId?:string){
    if(!this.canVoid(actor))throw new ForbiddenException('Manager access required');
    const {id:locationId}=await this.getCheckoutLocation(actor,requestedLocationId,'cash.drawer');
    return this.prisma.$transaction(async tx=>{
      const entry=await tx.storeExpense.findFirst({where:{id:dto.id,drawer:{locationId}},include:{drawer:{select:{operatorId:true}}}});
      if(!entry)throw new NotFoundException('Expense not found');
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${entry.drawer.operatorId} FOR UPDATE`;
      const changed=await tx.storeExpense.updateMany({where:{id:entry.id,voidedAt:null,drawer:{closedAt:null,locationId}},
        data:{voidedAt:new Date(),voidedBy:actor.userId,voidReason:dto.reason.trim()}});
      if(!changed.count)throw new ConflictException('The drawer is closed or the expense was already voided.');
      await tx.cashDrawerSession.update({where:{id:entry.drawerId},data:{expenseTotal:{decrement:entry.amount}}});
      return {id:entry.id};
    });
  }

  async cashDrawers(actor: Operator, requestedLocationId?: string) {
    const { id: locationId, drawerDenominations } = await this.getCheckoutLocation(actor, requestedLocationId, 'cash.drawer');
    const where = { operatorId: actor.userId, locationId };
    const [drawer, history] = await Promise.all([
      this.prisma.cashDrawerSession.findFirst({ where: { ...where, closedAt: null } }),
      this.prisma.cashDrawerSession.findMany({
        where: { ...where, closedAt: { not: null } }, orderBy: { closedAt: 'desc' }, take: 20,
      }),
    ]);
    const payments = drawer && await this.prisma.invoicePayment.aggregate({
      where: { cashDrawerId: drawer.id }, _sum: { systemAmount: true },
    });
    return { drawer: drawer && { ...this.publicDrawer(drawer), systemAmount: payments?._sum.systemAmount ?? new Prisma.Decimal(0) },
      history: history.map(this.publicDrawer), drawerDenominations };
  }

  private publicDrawer({ id, openedAt, closedAt, openingCash, countedCash, countedCard, openingCashPlaced, expenseTotal, systemAmount }: CashDrawerSession) {
    return { id, openedAt, closedAt, openingCash, countedCash, countedCard, openingCashPlaced, expenseTotal, systemAmount };
  }

  async openCashDrawer(actor: Operator, dto: OpenCashDrawerDto, requestedLocationId?: string) {
    const { id: locationId } = await this.getCheckoutLocation(actor, requestedLocationId, 'cash.drawer');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${actor.userId} FOR UPDATE`;
      const existing = await tx.cashDrawerSession.findFirst({ where: { operatorId: actor.userId, locationId, closedAt: null } });
      if (existing && !existing.openingCash.equals(dto.openingCash)) throw new ConflictException('A cash drawer is already open');
      return this.publicDrawer(existing ?? await tx.cashDrawerSession.create({ data: { operatorId: actor.userId, locationId, openingCash: dto.openingCash } }));
    });
  }

  async closeCashDrawer(actor: Operator, dto: CloseCashDrawerDto, requestedLocationId?: string) {
    const { id: locationId } = await this.getCheckoutLocation(actor, requestedLocationId, 'cash.drawer');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${actor.userId} FOR UPDATE`;
      const drawer = await tx.cashDrawerSession.findFirst({ where: { id: dto.id, operatorId: actor.userId, locationId } });
      if (!drawer) throw new NotFoundException('Cash drawer not found');
      const counts = dto.counts.map(({ denomination, count }) => ({ denomination, count })).sort((a,b) => a.denomination - b.denomination);
      const cents = counts.reduce((sum, row) => sum + row.denomination * row.count, 0);
      if (!Number.isSafeInteger(cents) || cents > 999999999999) throw new BadRequestException('Counted cash exceeds the allowed total');
      const countedCash = new Prisma.Decimal(cents).div(100);
      if (drawer.closedAt) {
        const prior = drawer.cashBreakdown as typeof counts | null;
        if ((dto.systemAmount == null || drawer.systemAmount?.equals(dto.systemAmount))
          && drawer.openingCashPlaced === dto.openingCashPlaced && drawer.countedCard?.equals(dto.countedCard)
          && prior?.length === counts.length && prior.every((row,i) => row.denomination === counts[i].denomination && row.count === counts[i].count))
          return this.publicDrawer(drawer);
        throw new ConflictException('This drawer has already been closed');
      }
      const store = await tx.location.findUniqueOrThrow({ where: { id: locationId } });
      const allowed = [...store.drawerDenominations].sort((a,b) => a-b);
      if (allowed.length !== counts.length || allowed.some((value,i) => counts[i].denomination !== value)) {
        throw new BadRequestException('Denominations changed. Reopen the drawer and review your count.');
      }
      const totals = await this.drawerTotals(tx, drawer);
      if (dto.checkoutSystemAmount != null && !totals.systemAmount.equals(dto.checkoutSystemAmount)) {
        throw new ConflictException('Checkout entries changed. Reopen the drawer and review the updated total.');
      }
      if (!drawer.expenseTotal.equals(dto.expenseTotal ?? 0)) {
        throw new ConflictException('Store expenses changed. Reopen the drawer and review the total.');
      }
      const closed = await tx.cashDrawerSession.update({
        where: { id: drawer.id },
        data: { expectedCash: totals.expectedCash, expectedCard: totals.expectedCard,
          systemAmount: dto.systemAmount ?? totals.systemAmount, closedAt: new Date(), countedCash, countedCard: dto.countedCard,
          openingCashPlaced: dto.openingCashPlaced, cashBreakdown: counts },
      });
      // Both physical balances include change held from opening. It cancels in the variance.
      const cash = countedCash.sub(totals.expectedCash);
      const card = new Prisma.Decimal(dto.countedCard).sub(totals.expectedCard);
      if (!cash.isZero() || !card.isZero()) {
        const recipients = await tx.user.findMany({
          where: { isActive: true, OR: [{ role: Role.SUPER_ADMIN }, ...(store.notifyDrawerManager
            ? [{ role: Role.STORE_MANAGER, locationScopes: { some: { locationId } } }] : [])] },
          select: { id: true },
        });
        const operator = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { email: true } });
        await tx.inAppNotification.createMany({ skipDuplicates: true, data: recipients.map(({id}) => ({
          userId: id, dedupeKey: `drawer:${locationId}:${drawer.id}`, type: 'DRAWER_MISMATCH',
          title: `Drawer mismatch · ${store.name}`, href: '/reports/cash-settlements',
          message: `${operator.email} · Counted minus expected · Cash ${cash.toFixed(2)} · Card ${card.toFixed(2)}`,
        })) });
      }
      return this.publicDrawer(closed);
    });
  }

  private async drawerTotals(db: Prisma.TransactionClient, drawer: CashDrawerSession) {
    const [payments, refunds] = await Promise.all([
      db.invoicePayment.groupBy({ by: ['method'], where: { cashDrawerId: drawer.id }, _sum: { amount: true, systemAmount: true } }),
      db.invoiceRefund.groupBy({ by: ['method'], where: { cashDrawerId: drawer.id }, _sum: { amount: true } }),
    ]);
    const net = (method: 'CARD' | 'CASH') => new Prisma.Decimal(payments.find((row) => row.method === method)?._sum.amount ?? 0)
      .sub(refunds.find((row) => row.method === method)?._sum.amount ?? 0);
    const systemAmount = payments.reduce((sum, row) => sum.add(row._sum.systemAmount ?? 0), new Prisma.Decimal(0));
    return { expectedCash: drawer.openingCash.add(net('CASH')).sub(drawer.expenseTotal), expectedCard: net('CARD'), systemAmount };
  }

  private async getCheckoutLocation(actor: Operator, requestedLocationId?: string, permission?: PermissionKey) {
    const locationId = checkoutLocationId(actor, requestedLocationId, permission);
    const location = await this.prisma.location.findUnique({
      where: { id: locationId },
      select: { id: true, name: true, companyId:true, drawerDenominations: true, type: true, isActive: true, auditSalesPaused: true, company: { select: { currency: true, timezone: true, requireCheckoutDrawer: true } } },
    });
    if (!location) throw new NotFoundException('Retail store not found');
    if (!location.isActive || location.type !== LocationType.RETAIL_STORE) {
      throw new ForbiddenException('Choose an active retail store for checkout');
    }

    return location;
  }
}
