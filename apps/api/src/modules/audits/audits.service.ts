import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditCountItem, MovementType, Prisma, Role, StockState } from '@prisma/client';
import { can } from '../../common/decorators/permission.decorator';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { formatMixedUnitQuantity } from '../products/unit-conversion';
import { Counts, Review, StartAudit, Suggestion } from './dto/audit-count.dto';

type Tx = Prisma.TransactionClient;
const managers: Role[] = [Role.STORE_MANAGER, Role.SUB_WAREHOUSE_MANAGER, Role.CENTRAL_MANAGER, Role.ADMIN];
const open = { status: { in: ['ACTIVE','SUBMITTED'] } } satisfies Prisma.AuditSessionWhereInput;
const details = {
  location: { select: { id: true, name: true, companyId: true } },
  countItems: { include: { variant: { select: { sku: true, name: true, product: { select: { name: true, baseUnit: true, unitsPerCarton: true } } } } },
    orderBy: { variant: { sku: 'asc' } } },
} satisfies Prisma.AuditSessionInclude;

function admin(actor: RequestUser) {
  if (actor.role !== Role.SUPER_ADMIN) throw new ForbiddenException('Only the superadmin can make this decision');
}
export function validateCount(expected: number, quantity: number, reason: string) {
  if (!Number.isInteger(quantity) || quantity < 0 || Math.abs(quantity - expected) > 2147483647)
    throw new BadRequestException('Use a valid whole number of individual units');
  if (quantity !== expected && !reason.trim()) throw new BadRequestException('Explain every stock difference');
}

@Injectable()
export class AuditsService {
  constructor(private readonly db: PrismaService, private readonly inventory: InventoryService) {}

  async capabilities(actor: RequestUser) {
    const user = await this.db.user.findUnique({ where: { id: actor.userId }, select: { isActive: true, canCountStockAudits: true } });
    const canCount = !!user?.isActive && can(actor, 'stock.auditManagement', managers.includes(actor.role as Role) || user.canCountStockAudits);
    return { canCount, canManage: actor.role === Role.SUPER_ADMIN };
  }

  private async scope(actor: RequestUser) {
    if (!(await this.capabilities(actor)).canCount) throw new ForbiddenException('Stock count permission required');
    return actor.role === Role.SUPER_ADMIN ? undefined : { in: actor.locationIds };
  }

  async list(locationId: string, actor: RequestUser) {
    const scope = await this.scope(actor);
    if (scope && !scope.in.includes(locationId)) throw new ForbiddenException();
    return this.db.auditSession.findMany({ where: { locationId }, orderBy: { startedAt: 'desc' } });
  }

  async desk(actor: RequestUser) {
    const scope = await this.scope(actor);
    const locations = await this.db.location.findMany({ where: { isActive: true, id: scope },
      select: { id: true, name: true, type: true }, orderBy: { name: 'asc' } });
    const sessions = await this.db.auditSession.findMany({ where: { ...open, locationId: scope }, include: details, orderBy: { startedAt: 'desc' } });
    const history = await this.db.auditSession.findMany({ where: { locationId: scope, NOT: open },
      orderBy: { completedAt: 'desc' }, take: 30, include: { ...details, _count: { select: { countItems: true } }, countItems: { ...details.countItems, where: { varianceBase: { not: 0 } } } } });
    return { locations, sessions, history };
  }

  // The location lock serializes a snapshot or decision with every ledger write.
  private async lock(tx: Tx, ids: string[]) {
    await tx.$queryRaw`SELECT id FROM locations WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  }

  private async snapshot(tx: Tx, locationId: string, sessionId: string) {
    const variants = await tx.variant.findMany({ where: { isActive: true, product: { isActive: true } },
      select: { id: true, product: { select: { baseUnit: true, unitsPerCarton: true } } } });
    if (!variants.length) throw new ConflictException('Add active products before starting a count');
    const balances = await tx.inventoryMovement.groupBy({ by: ['variantId'], where: { locationId, stockState: 'AVAILABLE' },
      _sum: { quantityBaseUnits: true }, _count: true });
    const byId = new Map(balances.map(row => [row.variantId, row]));
    await tx.auditCountItem.createMany({ data: variants.map(v => ({
      auditSessionId: sessionId, variantId: v.id, unitLabel: v.product.baseUnit, cartonSize: v.product.unitsPerCarton,
      expectedQtyBase: byId.get(v.id)?._sum.quantityBaseUnits ?? 0, movementCount: byId.get(v.id)?._count ?? 0,
    })) });
  }

  private async verify(tx: Tx, locationId: string, items: AuditCountItem[]) {
    const rows = await tx.inventoryMovement.groupBy({ by: ['variantId'], where: { locationId, stockState: 'AVAILABLE' }, _count: true });
    const counts = new Map(rows.map(row => [row.variantId, row._count]));
    if (items.some(item => (counts.get(item.variantId) ?? 0) !== item.movementCount))
      throw new ConflictException('Stock changed. Ask the superadmin to start a recount for this location.');
  }

  async start(dto: StartAudit, actor: RequestUser) {
    admin(actor);
    const roundId = randomUUID();
    return this.db.$transaction(async tx => {
      await this.lock(tx, dto.locationIds);
      const locations = await tx.location.findMany({ where: { id: { in: dto.locationIds }, isActive: true } });
      if (locations.length !== dto.locationIds.length) throw new BadRequestException('Choose active locations');
      if (locations.some(l => l.isAuditLocked || l.auditSalesPaused) ||
          await tx.auditSession.count({ where: { ...open, locationId: { in: dto.locationIds } } }))
        throw new ConflictException('Finish the open audit at the selected locations first');
      for (const location of locations) {
        const session = await tx.auditSession.create({ data: { roundId, locationId: location.id, initiatedByUserId: actor.userId,
          pauseSales: dto.pauseSales, pauseMovements: dto.pauseMovements } });
        await this.snapshot(tx, location.id, session.id);
        await tx.location.update({ where: { id: location.id }, data: { isAuditLocked: dto.pauseMovements, auditSalesPaused: dto.pauseSales } });
        await this.notify(tx, session, 'AUDIT_STARTED', 'Stock count requested', location.name + ' · Count available stock and explain any difference.');
      }
      return { roundId };
    }, { timeout: 30000 });
  }

  private async notify(tx: Tx, session: {locationId: string; id: string}, type: string, title: string, message: string, key = randomUUID() as string) {
    const users = await tx.user.findMany({ where: { isActive: true, ...(type === 'AUDIT_REVIEW' ? { role: Role.SUPER_ADMIN } :
      { locationScopes: { some: { locationId: session.locationId } } }) },
      select: { id: true, role: true, canCountStockAudits: true, permissionOverrides: true } });
    const recipients = users.filter(u => {
      if (type === 'AUDIT_REVIEW') return true;
      if (type === 'AUDIT_TRANSFER') return managers.includes(u.role);
      return (u.permissionOverrides as Record<string, boolean> | null)?.['stock.auditManagement'] ?? (managers.includes(u.role) || u.canCountStockAudits);
    });
    if (!recipients.length && type === 'AUDIT_TRANSFER') throw new ConflictException('No active manager assigned to the excess location');
    await tx.inAppNotification.createMany({ data: recipients.map(u => ({ userId: u.id, type, title, message,
      dedupeKey: type + ':' + key, href: `/audits?locationId=${session.locationId}&sessionId=${session.id}` })), skipDuplicates: true });
  }

  private async session(tx: Tx, id: string) {
    const row = await tx.auditSession.findUnique({ where: { id }, select: { locationId: true } });
    if (!row) throw new NotFoundException();
    await this.lock(tx, [row.locationId]);
    return tx.auditSession.findUniqueOrThrow({ where: { id }, include: details });
  }

  async submit(id: string, dto: Counts, actor: RequestUser) {
    const scope = await this.scope(actor);
    return this.db.$transaction(async tx => {
      const session = await this.session(tx, id);
      if (scope && !scope.in.includes(session.locationId)) throw new ForbiddenException();
      if (session.status !== 'ACTIVE') throw new ConflictException('Count is no longer open');
      const entries = new Map(dto.items.map(i => [i.id, i]));
      if (entries.size !== session.countItems.length) throw new BadRequestException('Count every product');
      await this.verify(tx, session.locationId, session.countItems);
      const differences: string[] = [];
      const countedAt = new Date();
      for (const item of session.countItems) {
        const entry = entries.get(item.id);
        if (!entry) throw new BadRequestException('Refresh to see the current count sheet');
        validateCount(item.expectedQtyBase, entry.quantity, entry.reason);
        const varianceBase = entry.quantity - item.expectedQtyBase;
        if (varianceBase) differences.push(`${item.variant.sku} · ${varianceBase < 0 ? 'missing' : 'excess'} ${formatMixedUnitQuantity(Math.abs(varianceBase), item.unitLabel || 'unit', item.cartonSize)} · ${entry.reason.trim()}`);
        await tx.auditCountItem.update({ where: { id: item.id }, data: { countedAt, countedByUserId: actor.userId,
          countedQtyBase: entry.quantity, notes: entry.reason.trim(), varianceBase } });
      }
      await tx.location.update({ where: { id: session.locationId }, data: { isAuditLocked: false, auditSalesPaused: false } });
      await this.notify(tx, session, 'AUDIT_REVIEW', session.location.name + ' · ' + differences.length + ' stock differences',
        differences.slice(0,3).join(' • ') || 'All counts match. Review and close the audit.');
      return tx.auditSession.update({ where: { id }, data: { status: 'SUBMITTED' } });
    }, { timeout: 30000 });
  }

  async review(id: string, dto: Review, actor: RequestUser) {
    admin(actor);
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('Give a reason for this decision');
    return this.db.$transaction(async tx => {
      const session = await this.session(tx, id);
      if (!['ACTIVE','SUBMITTED'].includes(session.status) || session.status !== dto.version)
        throw new ConflictException('The audit changed. Refresh before deciding.');
      const locationId = session.locationId;
      if (dto.action === 'approve') {
        if (session.status !== 'SUBMITTED') throw new ConflictException('Wait for the location to submit');
        const selected = session.countItems.filter(i => dto.adjustIds.includes(i.id) && i.varianceBase);
        if (selected.length !== dto.adjustIds.length) throw new BadRequestException('Choose only discrepancies in this location');
        await this.verify(tx, locationId, selected);
        for (const item of selected) {
          await this.inventory.recordMovement(tx, { locationId, variantId: item.variantId, actorId: actor.userId,
            type: MovementType.STOCK_ADJUSTMENT, stockState: StockState.AVAILABLE, quantityBaseUnits: item.varianceBase!,
            referenceType: 'audit', referenceId: id, notes: reason });
          await tx.auditCountItem.update({ where: { id: item.id }, data: { adjustmentApproved: true, approvedQtyBase: item.countedQtyBase } });
        }
      }
      const closed = await tx.auditSession.update({ where: { id }, data: {
        status: dto.action === 'approve' ? 'APPROVED' : 'ABORTED', approvedByUserId: actor.userId,
        completedAt: new Date(), resolutionReason: reason } });
      const recount = dto.action === 'recount';
      await tx.location.update({ where: { id: locationId }, data: {
        isAuditLocked: recount && session.pauseMovements, auditSalesPaused: recount && session.pauseSales } });
      if (recount) {
        const next = await tx.auditSession.create({ data: { locationId, initiatedByUserId: actor.userId,
          roundId: session.roundId ?? randomUUID(), pauseMovements: session.pauseMovements, pauseSales: session.pauseSales } });
        await this.snapshot(tx, locationId, next.id);
        await this.notify(tx, next, 'AUDIT_STARTED', 'Recount requested · ' + session.location.name, reason);
      }
      return closed;
    }, { timeout: 30000 });
  }

  async suggest(dto: Suggestion, actor: RequestUser) {
    admin(actor);
    return this.db.$transaction(async tx => {
      const ids = [dto.excessId, dto.missingId];
      const rows = await tx.auditCountItem.findMany({ where: { id: { in: ids } }, select: { auditSession: { select: { locationId: true } } } });
      if (rows.length !== 2) throw new BadRequestException();
      await this.lock(tx, rows.map(r => r.auditSession.locationId));
      const items = await tx.auditCountItem.findMany({ where: { id: { in: ids }, auditSession: { status: 'SUBMITTED' } },
        include: { variant: { select: { sku: true, product: { select: { name: true } } } }, auditSession: { include: { location: true } } } });
      const a = items.find(i => i.id === dto.excessId), b = items.find(i => i.id === dto.missingId);
      if (!a || !b || !a.auditSession.roundId || a.auditSession.roundId !== b.auditSession.roundId ||
        a.auditSession.location.companyId !== b.auditSession.location.companyId || a.auditSessionId === b.auditSessionId ||
        a.variantId !== b.variantId || !a.varianceBase || a.varianceBase <= 0 || a.varianceBase !== -(b.varianceBase ?? 0))
        throw new ConflictException('This pair is no longer a match');
      await this.verify(tx, a.auditSession.locationId, [a]);
      await this.verify(tx, b.auditSession.locationId, [b]);
      const qty = formatMixedUnitQuantity(a.varianceBase, a.unitLabel || 'unit', a.cartonSize);
      await this.notify(tx, a.auditSession, 'AUDIT_TRANSFER', 'Suggested stock transfer · ' + a.variant.sku,
        `Verify ${qty} of ${a.variant.product.name} at ${a.auditSession.location.name} for ${b.auditSession.location.name}. Coordinate with the superadmin before moving stock.`, ids.join(':'));
      return { suggested: true };
    });
  }

  async summary(actor: RequestUser) {
    admin(actor);
    const since = new Date(Date.now() - 30 * 86400000);
    const locations = await this.db.location.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const counts = await this.db.auditCountItem.findMany({ where: { countedAt: { gte: since },
      auditSession: { status: { in: ['SUBMITTED','APPROVED','CLOSED'] } }, varianceBase: { not: null } },
      select: { varianceBase: true, cartonSize: true, unitLabel: true, countedAt: true,
        variant: {select:{sku:true, product:{select:{name:true,baseUnit:true}}}}, auditSession: { select: { locationId: true } } } });
    const transfers = await this.db.transfer.findMany({ where: { dispatchedAt: { gte: since }, status: { not: 'CANCELLED' } },
      select: { sourceLocationId: true, lines: { select: { requestedQtyBase: true, dispatchedQtyBase: true, damagedQtyBase: true, excessQtyBase: true, shortQtyBase: true, discrepancyNotes: true } } } });
    return locations.map(l => {
      const local = counts.filter(c => c.auditSession.locationId === l.id);
      return { ...l, checked: local.length, matched: local.filter(c => c.varianceBase === 0).length,
        differences: local.filter(c => c.varianceBase).map(c => ({
          sku: c.variant.sku, name: c.variant.product.name, quantity: c.varianceBase,
          unit: c.unitLabel || c.variant.product.baseUnit, size: c.cartonSize, date: c.countedAt
        })),
        missing: local.filter(c => c.varianceBase! < 0).length, excess: local.filter(c => c.varianceBase! > 0).length,
        transfers: transfers.filter(t => t.sourceLocationId === l.id && t.lines.some(i => i.requestedQtyBase !== (i.dispatchedQtyBase ?? 0)
          || i.shortQtyBase || i.damagedQtyBase || i.excessQtyBase || i.discrepancyNotes)).length };
    });
  }
}
