import { can } from '../../common/decorators/permission.decorator';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { formatMixedUnitQuantity } from '../products/unit-conversion';
import { receiptDiscrepancies, receiptDiscrepancyAlerts } from '../transfers/receipt-discrepancies';
import { ReportQuery } from './reports.controller';

function invoiceStatusAt(invoice: { status: string; cancelledAt: Date | null }, cutoff: Date) {
  return invoice.status === 'CANCELLED' && (!invoice.cancelledAt || invoice.cancelledAt < cutoff)
    ? 'CANCELLED' : 'FINALIZED';
}

function invoiceAmounts<T extends {
  status: string;
  cancelledAt: Date | null;
  netTotal: Prisma.Decimal;
  refunds: { amount: Prisma.Decimal; type: string }[];
  lines: { quantityBaseUnits: number }[];
  returns: { lines: { quantityBaseUnits: number }[] }[];
}>(invoice: T, cutoff: Date) {
  const { refunds, returns, ...row } = invoice;
  const status = invoiceStatusAt(invoice, cutoff);
  const soldUnits = invoice.lines.reduce((sum, line) => sum + line.quantityBaseUnits, 0);
  const returnedUnits = returns.flatMap((entry) => entry.lines).reduce((sum, line) => sum + line.quantityBaseUnits, 0);
  const refunded = refunds.filter((refund) => status === 'CANCELLED' || refund.type === 'SALE_RETURN')
    .reduce((sum, refund) => sum.add(refund.amount), new Prisma.Decimal(0));
  const net = status === 'CANCELLED' ? new Prisma.Decimal(0) : invoice.netTotal.sub(refunded);
  const reportStatus = status === 'CANCELLED' ? 'CANCELLED'
    : !returnedUnits ? 'FINALIZED' : returnedUnits >= soldUnits ? 'RETURNED' : 'PARTLY_RETURNED';
  return { ...row, status, reportStatus, cancelledAt: status === 'CANCELLED' ? invoice.cancelledAt : null,
    originalTotal: invoice.netTotal.toFixed(2), refundedTotal: refunded.toFixed(2), netAfterRefunds: net.toFixed(2) };
}

type DateScope = { locationIds: string[]; from: Date; to: Date };

function utcTimestamp(date: Date) {
  // Report columns store UTC in timestamp-without-time-zone fields.
  return Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService, private readonly inventory: InventoryService) {}

  async cashSettlements(query: ReportQuery, actor: RequestUser) {
    if (!query.from || !query.to || !/^\d{4}-\d{2}-\d{2}$/.test(query.from) || !/^\d{4}-\d{2}-\d{2}$/.test(query.to)) {
      throw new BadRequestException('Choose a start date and end date');
    }
    const start = this.parseDate(query.from, new Date(), 'from');
    const end = this.parseDate(query.to, new Date(), 'to');
    if (start.toISOString().slice(0, 10) !== query.from || end.toISOString().slice(0, 10) !== query.to) {
      throw new BadRequestException('Choose valid report dates');
    }
    const scope = await this.resolveScope({ ...query, to: new Date(end.getTime() + 86400000).toISOString() }, actor);
    const rows = await this.prisma.$queryRaw<Array<{
      id: string; location: string; operator: string; currency: string; timezone: string; cadence: string; period: string;
      closedAt: Date; systemAmount: string | null; netDeposit: string | null; expectedCash: string; countedCash: string;
      expectedCard: string; countedCard: string; cashDifference: string; cardDifference: string;
    }>>(Prisma.sql`
      SELECT drawer.id, location.name AS location, operator.email AS operator,
        company.currency, company.timezone, company.cash_settlement_frequency AS cadence,
        date_trunc(CASE company.cash_settlement_frequency WHEN 'weekly' THEN 'week' WHEN 'monthly' THEN 'month' ELSE 'day' END,
          drawer.closed_at AT TIME ZONE 'UTC' AT TIME ZONE company.timezone)::date::text AS period,
        drawer.opening_cash_placed AS "openingCashPlaced", drawer.cash_breakdown AS "cashBreakdown", drawer.closed_at AS "closedAt",
        drawer.system_amount::text AS "systemAmount",
        (drawer.system_amount - drawer.counted_card)::text AS "netDeposit",
        (drawer.expected_cash - drawer.opening_cash)::text AS "expectedCash", (drawer.counted_cash - drawer.opening_cash)::text AS "countedCash",
        drawer.expected_card::text AS "expectedCard", drawer.counted_card::text AS "countedCard",
        (drawer.counted_cash - drawer.expected_cash)::text AS "cashDifference",
        (drawer.counted_card - drawer.expected_card)::text AS "cardDifference"
      FROM cash_drawer_sessions drawer
      JOIN locations location ON location.id = drawer.location_id
      JOIN companies company ON company.id = location.company_id
      JOIN users operator ON operator.id = drawer.operator_id
      WHERE drawer.location_id IN (${Prisma.join(scope.locationIds)})
        AND (drawer.closed_at AT TIME ZONE 'UTC' AT TIME ZONE company.timezone)::date BETWEEN ${query.from}::date AND ${query.to}::date
      ORDER BY period DESC, drawer.closed_at DESC, drawer.id
      LIMIT 1001
    `);
    if (rows.length > 1000) throw new BadRequestException('More than 1,000 settlements match. Choose a shorter date range or one location.');
    return rows;
  }

  async salesSummary(query: ReportQuery, actor: RequestUser) {
    const scope = await this.resolveScope(query, actor, true);
    const from = utcTimestamp(scope.from);
    const cutoff = utcTimestamp(scope.to);
    const where = { locationId: { in: scope.locationIds }, createdAt: { gte: scope.from, lt: scope.to } };
    const [invoiceCount, invoiceRows, dailyRows] = await Promise.all([
      this.prisma.invoice.count({ where }),
      this.prisma.invoice.findMany({
        where,
        select: { id: true, invoiceNumber: true, locationId: true, status: true, netTotal: true, createdAt: true, cancelledAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 500,
      }),
      this.prisma.$queryRaw<Array<{ locationId: string; date: string; invoices: number; cancelled: number; netSales: string }>>(Prisma.sql`
        WITH period_invoices AS (
          SELECT i."id", i."location_id", i."net_total", i."created_at",
            (i."status" = 'CANCELLED' AND (i."cancelled_at" IS NULL OR i."cancelled_at" < ${cutoff})) AS cancelled
          FROM "invoices" i
          WHERE i."location_id" IN (${Prisma.join(scope.locationIds)})
            AND i."created_at" >= ${from} AND i."created_at" < ${cutoff}
        )
        SELECT i."location_id" AS "locationId",
          (i."created_at" AT TIME ZONE 'UTC' AT TIME ZONE c."timezone")::date::text AS "date",
          COUNT(*) FILTER (WHERE NOT i.cancelled)::integer AS "invoices",
          COUNT(*) FILTER (WHERE i.cancelled)::integer AS "cancelled",
          COALESCE(SUM(i."net_total" - COALESCE(refunded."amount", 0)) FILTER (WHERE NOT i.cancelled), 0)::text AS "netSales"
        FROM period_invoices i
        JOIN "locations" l ON l."id" = i."location_id"
        JOIN "companies" c ON c."id" = l."company_id"
        LEFT JOIN LATERAL (
          SELECT SUM(r."amount") AS "amount"
          FROM "invoice_refunds" r
          WHERE r."invoice_id" = i."id" AND r."type" = 'SALE_RETURN' AND r."recorded_at" < ${cutoff}
        ) refunded ON NOT i.cancelled
        GROUP BY i."location_id", (i."created_at" AT TIME ZONE 'UTC' AT TIME ZONE c."timezone")::date
        ORDER BY (i."created_at" AT TIME ZONE 'UTC' AT TIME ZONE c."timezone")::date ASC
      `),
    ]);
    const locations = await this.prisma.location.findMany({ where: { id: { in: scope.locationIds } }, select: { id: true, name: true, company: { select: { timezone: true, currency: true } } } });
    const nameById = new Map(locations.map((location) => [location.id, location.name]));
    const byLocation = new Map<string, { invoices: number; netSales: Prisma.Decimal; cancelled: number }>();
    const days = new Map<string, { date: string; invoices: number; netSales: Prisma.Decimal; cancelled: number }>();
    for (const row of dailyRows) {
      const day = days.get(row.date) ?? { date: row.date, invoices: 0, netSales: new Prisma.Decimal(0), cancelled: 0 };
      day.invoices += row.invoices;
      day.cancelled += row.cancelled;
      day.netSales = day.netSales.add(row.netSales);
      days.set(row.date, day);

      const location = byLocation.get(row.locationId) ?? { invoices: 0, netSales: new Prisma.Decimal(0), cancelled: 0 };
      location.invoices += row.invoices;
      location.cancelled += row.cancelled;
      location.netSales = location.netSales.add(row.netSales);
      byLocation.set(row.locationId, location);
    }
    const total = [...byLocation.values()].reduce((sum, item) => sum.add(item.netSales), new Prisma.Decimal(0));
    const completedInvoices = [...byLocation.values()].reduce((sum, item) => sum + item.invoices, 0);
    const cancelledInvoices = [...byLocation.values()].reduce((sum, item) => sum + item.cancelled, 0);
    return {
      period: { from: scope.from.toISOString(), to: scope.to.toISOString() },
      company: locations[0]?.company ?? null,
      totals: { netSales: total.toFixed(2), completedInvoices, cancelledInvoices },
      locations: [...byLocation.entries()].map(([locationId, value]) => ({ locationId, locationName: nameById.get(locationId) ?? 'Location', invoices: value.invoices, cancelled: value.cancelled, netSales: value.netSales.toFixed(2) })).sort((a, b) => Number(b.netSales) - Number(a.netSales)),
      daily: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((item) => ({ ...item, netSales: item.netSales.toFixed(2) })),
      invoices: invoiceRows.map((invoice) => {
        const status = invoiceStatusAt(invoice, scope.to);
        return { ...invoice, status, cancelledAt: status === 'CANCELLED' ? invoice.cancelledAt : null,
          locationName: nameById.get(invoice.locationId) ?? 'Location', netTotal: invoice.netTotal.toFixed(2) };
      }),
      truncated: invoiceCount > invoiceRows.length,
    };
  }

  async salesDetails(query: ReportQuery, actor: RequestUser, page: number, pageSize: number) {
    const scope = await this.resolveScope(query, actor, true);
    const where: Prisma.InvoiceWhereInput = { locationId: { in: scope.locationIds }, createdAt: { gte: scope.from, lt: scope.to } };
    const [total, rows] = await Promise.all([
      this.prisma.invoice.count({ where }),
      this.prisma.invoice.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize,
        include: {
          location: { select: { id: true, name: true } },
          lines: { include: { variant: { select: { sku: true, name: true, product: { select: { name: true } } } } } },
          payment: true,
          refunds: { where: { recordedAt: { lt: scope.to } }, select: { amount: true, type: true } },
          returns: { where: { processedAt: { lt: scope.to } }, select: { lines: { select: { quantityBaseUnits: true } } } },
        },
      }),
    ]);
    return { page, pageSize, total, totalPages: Math.ceil(total / pageSize), rows: rows.map((row) => invoiceAmounts(row, scope.to)) };
  }

  async exportInvoices(query: ReportQuery, actor: RequestUser) {
    const scope = await this.resolveScope(query, actor, true);
    const limit = 10000;
    const rows = await this.prisma.invoice.findMany({
      where: { locationId: { in: scope.locationIds }, createdAt: { gte: scope.from, lt: scope.to } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        invoiceNumber: true, status: true, netTotal: true, createdAt: true, cancelledAt: true, location: { select: { name: true } },
        refunds: { where: { recordedAt: { lt: scope.to } }, select: { amount: true, type: true } },
        lines: { select: { quantityBaseUnits: true } },
        returns: { where: { processedAt: { lt: scope.to } }, select: { lines: { select: { quantityBaseUnits: true } } } },
      },
    });
    if (rows.length > limit) throw new BadRequestException('This export matches over 10,000 invoices. Narrow the date range or select a store.');
    return rows.map((invoice) => {
      const { lines: _lines, ...row } = invoiceAmounts(invoice, scope.to);
      return row;
    });
  }

  async productPerformance(query: ReportQuery, actor: RequestUser) {
    const { locationIds, from, to } = await this.resolveScope(query, actor, true);
    const start = utcTimestamp(from);
    const cutoff = utcTimestamp(to);
    return this.prisma.$queryRaw<Array<{
      product: string; variant: string; sku: string; baseUnit: string; unitsPerCarton: number | null; sold: string; netSales: string; available: string;
    }>>(Prisma.sql`
      WITH sales AS (
        SELECT sl."id", sl."variant_id", sl."quantity_base_units", sl."line_total"
        FROM "sale_lines" sl
        JOIN "invoices" i ON i."id" = sl."invoice_id"
        WHERE i."location_id" IN (${Prisma.join(locationIds)})
          AND (i."status" = 'FINALIZED' OR i."cancelled_at" >= ${cutoff})
          AND i."created_at" >= ${start} AND i."created_at" < ${cutoff}
      ),
      returns AS (
        SELECT r."sale_line_id",
          SUM(r."quantity_base_units") FILTER (WHERE sr."processed_at" < ${cutoff}) AS "units",
          SUM(r."refund_amount") FILTER (WHERE refund."recorded_at" < ${cutoff}) AS "amount"
        FROM "sale_return_lines" r
        JOIN sales s ON s."id" = r."sale_line_id"
        JOIN "sale_returns" sr ON sr."id" = r."sale_return_id"
        LEFT JOIN "invoice_refunds" refund ON refund."sale_return_id" = sr."id"
        WHERE sr."processed_at" < ${cutoff} OR refund."recorded_at" < ${cutoff}
        GROUP BY r."sale_line_id"
      ),
      sold AS (
        SELECT s."variant_id",
          SUM(s."quantity_base_units" - COALESCE(r."units", 0)) AS "units",
          SUM(s."line_total" - COALESCE(r."amount", 0)) AS "revenue"
        FROM sales s LEFT JOIN returns r ON r."sale_line_id" = s."id"
        GROUP BY s."variant_id"
      ),
      stock AS (
        SELECT "variant_id", SUM("quantity_base_units") AS "units"
        FROM "inventory_movements"
        WHERE "location_id" IN (${Prisma.join(locationIds)}) AND "stock_state" = 'AVAILABLE'
        GROUP BY "variant_id"
      )
      SELECT p."name" AS "product", v."name" AS "variant", v."sku", p."base_unit" AS "baseUnit", p."units_per_carton" AS "unitsPerCarton",
        COALESCE(s."units", 0)::text AS "sold", COALESCE(s."revenue", 0)::text AS "netSales",
        COALESCE(stock."units", 0)::text AS "available"
      FROM "variants" v
      JOIN "products" p ON p."id" = v."product_id"
      LEFT JOIN sold s ON s."variant_id" = v."id"
      LEFT JOIN stock ON stock."variant_id" = v."id"
      WHERE s."variant_id" IS NOT NULL OR (p."is_active" AND v."is_active" AND COALESCE(stock."units", 0) > 0)
      ORDER BY COALESCE(s."units", 0) DESC, v."sku" ASC
      LIMIT 5000
    `);
  }

  async stock(query: ReportQuery, actor: RequestUser) {
    const scope = await this.resolveScope(query, actor);
    const balances = (await Promise.all(scope.locationIds.map((locationId) => this.inventory.getBalances({ locationId })))).flat();
    const products = await this.prisma.product.findMany({ where: { isActive: true }, select: { id: true, reorderLevel: true } });
    const reorderByProduct = new Map(products.map((p) => [p.id, p.reorderLevel]));
    const rows = new Map<string, { variantId: string; productId: string; productName: string; variantName: string; sku: string; locationId: string; locationName: string; baseUnit: string; unitsPerCarton: number | null; available: number; inTransit: number; reserved: number; quarantined: number }>();
    for (const balance of balances) {
      let row = rows.get(`${balance.locationId}:${balance.variantId}`);
      if (!row) {
        row = { variantId: balance.variantId, productId: balance.productId, productName: balance.productName, variantName: balance.variantName, sku: balance.sku, locationId: balance.locationId, locationName: balance.locationName, baseUnit: balance.baseUnit, unitsPerCarton: balance.unitsPerCarton, available: 0, inTransit: 0, reserved: 0, quarantined: 0 };
        rows.set(`${balance.locationId}:${balance.variantId}`, row);
      }
      const field = balance.stockState === 'AVAILABLE' ? 'available' : balance.stockState === 'IN_TRANSIT' ? 'inTransit' : balance.stockState === 'RESERVED' ? 'reserved' : 'quarantined';
      row[field] = balance.quantityBaseUnits;
    }
    const data = [...rows.values()].map((row) => {
      const reorderLevelBase = reorderByProduct.get(row.productId) ?? null;
      const unitsPerCarton = row.unitsPerCarton;
      return { ...row, reorderLevelBase, cartons: unitsPerCarton ? Math.trunc(row.available / unitsPerCarton) : null, looseBaseUnits: unitsPerCarton ? row.available % unitsPerCarton : row.available, lowStock: row.available === 0 || (reorderLevelBase !== null && row.available <= reorderLevelBase), negativeStock: row.available < 0 };
    });
    return { locations: scope.locationIds, totals: data.reduce((sum, row) => ({ variants: sum.variants + 1, availableBaseUnits: sum.availableBaseUnits + row.available, lowStockVariants: sum.lowStockVariants + Number(row.lowStock), negativeStockVariants: sum.negativeStockVariants + Number(row.negativeStock) }), { variants: 0, availableBaseUnits: 0, lowStockVariants: 0, negativeStockVariants: 0 }), rows: data.sort((a, b) => a.locationName.localeCompare(b.locationName) || a.sku.localeCompare(b.sku)) };
  }

  async movementLedger(query: ReportQuery & { limit: number }, actor: RequestUser) {
    const scope = await this.resolveScope(query, actor);
    const movements = await this.prisma.inventoryMovement.findMany({
      where: { locationId: { in: scope.locationIds }, createdAt: { gte: scope.from, lt: scope.to } },
      include: {
        variant: { select: { sku: true, name: true, product: { select: { name: true, baseUnit: true, unitsPerCarton: true } } } },
        location: { select: { name: true } },
        actor: { select: { email: true } },
      },
      orderBy: { createdAt: 'desc' }, take: query.limit,
    });
    const ids = (matches: (type: string) => boolean) => [...new Set(movements
      .filter((movement) => movement.referenceId && matches(movement.referenceType ?? ''))
      .map((movement) => movement.referenceId!))];
    const transferIds = ids((type) => type.startsWith('transfer'));
    const invoiceIds = ids((type) => type === 'sale_invoice' || type === 'sale_cancellation');
    const returnIds = ids((type) => type === 'sale_return');
    const [transfers, invoices, returns] = await Promise.all([
      transferIds.length ? this.prisma.transfer.findMany({
        where: { id: { in: transferIds }, OR: [{ sourceLocationId: { in: scope.locationIds } }, { destLocationId: { in: scope.locationIds } }] },
        select: { id: true, transferNumber: true, sourceLocation: { select: { name: true } }, destLocation: { select: { name: true } } },
      }) : [],
      invoiceIds.length ? this.prisma.invoice.findMany({
        where: { id: { in: invoiceIds }, locationId: { in: scope.locationIds } },
        select: {
          id: true, invoiceNumber: true,
          lines: {
            where: { conversionRatioUsed: { not: null } },
            select: { variantId: true, quantityBaseUnits: true, conversionRatioUsed: true },
          },
        },
      }) : [],
      returnIds.length ? this.prisma.saleReturn.findMany({
        where: { id: { in: returnIds }, invoice: { locationId: { in: scope.locationIds } } }, select: { id: true, returnNumber: true },
      }) : [],
    ]);
    const transferById = new Map(transfers.map((transfer) => [transfer.id, transfer] as const));
    const invoiceById = new Map(invoices.map((invoice) => [invoice.id, invoice] as const));
    const documentById = new Map([
      ...transfers.map((row) => [row.id, row.transferNumber] as const),
      ...invoices.map((row) => [row.id, row.invoiceNumber] as const),
      ...returns.map((row) => [row.id, row.returnNumber] as const),
    ]);
    return movements.map((movement) => {
      const reference = movement.referenceId ?? '';
      const saleLine = movement.referenceType === 'sale_invoice' ? invoiceById.get(reference)?.lines.find((line) =>
        line.variantId === movement.variantId && line.quantityBaseUnits === Math.abs(movement.quantityBaseUnits)) : undefined;
      return {
        ...movement,
        formattedQuantity: formatMixedUnitQuantity(movement.quantityBaseUnits, movement.variant.product.baseUnit, saleLine?.conversionRatioUsed ?? movement.variant.product.unitsPerCarton ?? null),
        transferRoute: transferById.get(reference) ?? null,
        documentNumber: documentById.get(reference) ?? null,
      };
    });
  }

  async lowStock(query: ReportQuery, actor: RequestUser) {
    const [stock, replenishments] = await Promise.all([
      this.stock(query, actor),
      this.prisma.replenishmentRequest.findMany({
        where: { status: { in: ['DRAFT', 'TRANSFER_CREATED'] }, OR: [{ sourceLocationId: { in: actor.role === Role.SUPER_ADMIN ? undefined : actor.locationIds } }, { destLocationId: { in: actor.role === Role.SUPER_ADMIN ? undefined : actor.locationIds } }] },
        include: { sourceLocation: { select: { id: true, name: true } }, destLocation: { select: { id: true, name: true } }, lines: { include: { variant: { select: { sku: true, name: true, product: { select: { name: true, baseUnit: true } } } } } } },
        orderBy: { createdAt: 'desc' }, take: 1000,
      }),
    ]);
    const selectedLocationId = query.locationId;
    const scopedRequests = selectedLocationId
      ? replenishments.filter((item) => item.sourceLocationId === selectedLocationId || item.destLocationId === selectedLocationId)
      : actor.role === Role.SUPER_ADMIN ? replenishments : replenishments.filter((item) => actor.locationIds.includes(item.sourceLocationId) || actor.locationIds.includes(item.destLocationId));
    return { lowStock: stock.rows.filter((row) => row.lowStock || row.negativeStock), replenishments: scopedRequests };
  }

  async transferDiscrepancies(query: ReportQuery, actor: RequestUser) {
    const scope = await this.resolveScope(query, actor);
    const locations = Prisma.join(scope.locationIds);
    const events = await receiptDiscrepancies(this.prisma, Prisma.sql`
      (t.source_location_id IN (${locations}) OR t.dest_location_id IN (${locations}))
      AND m.created_at >= ${utcTimestamp(scope.from)} AND m.created_at < ${utcTimestamp(scope.to)}
    `, 1001);
    if (events.length > 1000) throw new BadRequestException('More than 1,000 receipt discrepancies match. Choose a shorter date range or one location.');
    return events;
  }

  async auditVariances(query: ReportQuery, actor: RequestUser) {
    const scope = await this.resolveScope(query, actor);
    return this.prisma.auditCountItem.findMany({
      where: { auditSession: { locationId: { in: scope.locationIds }, startedAt: { gte: scope.from, lt: scope.to } }, OR: [{ varianceBase: { not: 0 } }, { requiresRecount: true }] },
      include: {
        variant: { select: { sku: true, name: true, product: { select: { name: true, baseUnit: true } } } },
        auditSession: { select: { id: true, status: true, locationId: true, startedAt: true, location: { select: { name: true } } } },
      },
      orderBy: { auditSession: { startedAt: 'desc' } }, take: 5000,
    });
  }

  async priceChanges(query: ReportQuery, actor: RequestUser) {
    if (!can(actor, 'products.prices', actor.role === Role.ADMIN)) {
      throw new ForbiddenException('Price history is not permitted for this account');
    }
    const scope = await this.resolveScope(query, actor);
    return this.prisma.priceChangeLog.findMany({ where: { createdAt: { gte: scope.from, lt: scope.to } }, include: { product: { select: { name: true } }, changedBy: { select: { email: true } } }, orderBy: { createdAt: 'desc' }, take: 5000 });
  }

  async cancellations(query: ReportQuery, actor: RequestUser) {
    const scope = await this.resolveScope(query, actor, true);
    return this.prisma.invoice.findMany({ where: { locationId: { in: scope.locationIds }, status: 'CANCELLED', cancelledAt: { gte: scope.from, lt: scope.to } }, include: { location: { select: { name: true } }, lines: { include: { variant: { select: { sku: true, name: true } } } }, refunds: true }, orderBy: { cancelledAt: 'desc' }, take: 5000 });
  }

  async itemDeletionAudit(query: ReportQuery, actor: RequestUser) {
    if (actor.role !== Role.SUPER_ADMIN && actor.role !== Role.ADMIN) throw new ForbiddenException('Catalog deletion history is limited to administrators');
    const scope = await this.resolveScope(query, actor);
    const events = await this.prisma.auditEvent.findMany({
      where: { createdAt: { gte: scope.from, lt: scope.to }, targetEntity: { contains: 'ProductsController' }, action: { contains: 'PATCH' }, afterValue: { contains: '"isActive":false' } },
      include: { actor: { select: { email: true } } }, orderBy: { createdAt: 'desc' }, take: 5000,
    });
    const products = await this.prisma.product.findMany({ where: { id: { in: events.map((event) => event.targetId) } }, select: { id: true, name: true } });
    const names = new Map(products.map((product) => [product.id, product.name]));
    return events.map((event) => ({ ...event, productName: names.get(event.targetId) ?? 'Inactive product' }));
  }

  async notifications(actor: RequestUser) {
    const locations = actor.role === Role.SUPER_ADMIN
      ? (await this.prisma.location.findMany({ where: { isActive: true }, select: { id: true } })).map((location) => location.id)
      : actor.locationIds;
    if (!locations.length) return { generatedAt: new Date().toISOString(), unread: 0, total: 0, items: [] };
    const manager = [Role.ADMIN, Role.STORE_MANAGER, Role.CENTRAL_MANAGER, Role.SUB_WAREHOUSE_MANAGER].some((role) => role === actor.role);
    const approve = can(actor, 'transfers.approve', manager);
    const receive = can(actor, 'transfers.receive', manager || actor.role === Role.CASHIER || actor.role === Role.STAFF);
    const dispatch = can(actor, 'transfers.dispatch', manager);
    const audits = can(actor, 'stock.auditManagement', manager);
    const counter = !audits && (await this.prisma.user.findUnique({
      where: { id: actor.userId }, select: { canCountStockAudits: true },
    }))?.canCountStockAudits;
    const replenishmentWhere: Prisma.ReplenishmentRequestWhereInput[] = [];
    if (approve) {
      replenishmentWhere.push(
        { sourceLocationId: { in: locations }, destLocation: { type: { not: 'SUB_WAREHOUSE' } } },
        { sourceLocationId: { in: locations }, destLocation: { type: 'SUB_WAREHOUSE' }, depotAuthorizedAt: { not: null }, depotAuthorizedByUserId: { not: actor.userId } },
      );
      if (actor.role === Role.SUB_WAREHOUSE_MANAGER || actor.role === Role.SUPER_ADMIN) {
        replenishmentWhere.push({ destLocationId: { in: locations }, destLocation: { type: 'SUB_WAREHOUSE' }, depotAuthorizedAt: null });
      }
    }
    const locationList = Prisma.join(locations);
    const receiptScopes = [
      ...(approve || dispatch ? [Prisma.sql`t.source_location_id IN (${locationList})`] : []),
      ...(receive ? [Prisma.sql`t.dest_location_id IN (${locationList})`] : []),
    ];
    const [replenishments, recounts, highCounts, receipts, completedCounts] = await Promise.all([
      this.prisma.replenishmentRequest.findMany({
        where: { status: 'DRAFT', OR: replenishmentWhere },
        select: { id: true, requestNumber: true, depotAuthorizedAt: true, sourceLocation: { select: { name: true } }, destLocation: { select: { name: true, type: true } }, createdAt: true },
        orderBy: { createdAt: 'desc' }, take: 100,
      }),
      audits || counter ? this.prisma.auditCountItem.findMany({
        where: { requiresRecount: true, recountQtyBase: null, auditSession: { locationId: { in: locations }, status: { in: ['ACTIVE', 'SUBMITTED'] } } },
        select: { id: true, variant: { select: { sku: true, name: true, product: { select: { name: true } } } }, auditSession: { select: { id: true, location: { select: { id: true, name: true } } } } },
        take: 200,
      }) : [],
      audits || counter ? this.prisma.auditCountItem.findMany({
        where: { highCountAlert: true, auditSession: { locationId: { in: locations }, status: { in: ['ACTIVE', 'SUBMITTED'] } } },
        select: { id: true, variant: { select: { sku: true, name: true, product: { select: { name: true } } } }, auditSession: { select: { id: true, location: { select: { id: true, name: true } } } } },
        take: 200,
      }) : [],
      receiptScopes.length ? receiptDiscrepancyAlerts(this.prisma, Prisma.sql`(${Prisma.join(receiptScopes, ' OR ')})`) : [],
      audits || counter ? this.prisma.location.findMany({
        where: { id: { in: locations } },
        select: {
          id: true,
          dailyAuditLastRunDate: true,
          company: { select: { timezone: true } },
          auditSessions: { where: { status: 'APPROVED' }, orderBy: { startedAt: 'desc' }, take: 1, select: { startedAt: true } },
        },
      }) : [],
    ]);
    const legacyTransferKeys = [...new Set(receipts.filter((row) => row.receiptId).map((row) => `transfer:${row.transferId}`))];
    const legacyReads = legacyTransferKeys.length ? await this.prisma.inAppNotification.findMany({
      where: { userId: actor.userId, dedupeKey: { in: legacyTransferKeys }, readAt: { not: null } },
      select: { dedupeKey: true, readAt: true },
    }) : [];
    const readByTransfer = new Map(legacyReads.map((row) => [row.dedupeKey, row.readAt] as const));
    const items = [
      ...replenishments.map((row) => {
        const stage = row.destLocation.type === 'SUB_WAREHOUSE' ? (row.depotAuthorizedAt ? 'release' : 'depot') : 'approve';
        const action = stage === 'release' ? 'Warehouse release needed' : stage === 'depot' ? 'Depot authorization needed' : 'Approval needed';
        return { id: stage === 'approve' ? `replenishment:${row.id}` : `replenishment:${row.id}:${stage}`, type: 'REPLENISHMENT_APPROVAL', severity: 'info',
          title: `${action} · ${row.requestNumber}`, message: `${row.sourceLocation.name} → ${row.destLocation.name}`,
          createdAt: row.depotAuthorizedAt ?? row.createdAt, href: `/operations#replenishment-${row.id}` };
      }),
      ...recounts.map((row) => ({ id: `recount:${row.id}`, type: 'AUDIT_RECOUNT', severity: 'warning', title: `Recount required · ${row.variant.product.name}`, message: `${row.variant.name} (${row.variant.sku}) · ${row.auditSession.location.name}`, createdAt: null, href: `/audits?locationId=${encodeURIComponent(row.auditSession.location.id)}&sessionId=${encodeURIComponent(row.auditSession.id)}` })),
      ...highCounts.map((row) => ({ id: `audit-high-count:${row.id}`, type: 'AUDIT_HIGH_COUNT', severity: 'warning', title: `High count alert · ${row.variant.product.name}`, message: `${row.variant.name} (${row.variant.sku}) · ${row.auditSession.location.name}`, createdAt: null, href: `/audits?locationId=${encodeURIComponent(row.auditSession.location.id)}&sessionId=${encodeURIComponent(row.auditSession.id)}` })),
      ...receipts.map((row) => {
        const legacyKey = `transfer:${row.transferId}`;
        const legacyReadAt = row.receiptId ? readByTransfer.get(legacyKey) : null;
        const id = row.receiptId ? `${legacyKey}:${row.receiptId}` : legacyKey;
        const receivedTime = new Intl.DateTimeFormat('en-GB', {
          timeZone: row.timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).format(row.receivedAt);
        return { id, type: 'TRANSFER_DISCREPANCY', severity: 'warning', title: `Receipt discrepancy · ${row.transferNumber} · ${receivedTime}`,
          message: `${row.sourceName} → ${row.destinationName} · short ${row.short}, damaged ${row.damaged}, excess ${row.excess}`,
          createdAt: row.receivedAt, href: '/operations',
          readAt: legacyReadAt && legacyReadAt >= row.receivedAt ? legacyReadAt : null };
      }),
    ].sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
    const notifications = await Promise.all(items.map((item) => this.prisma.inAppNotification.upsert({
      where: { userId_dedupeKey: { userId: actor.userId, dedupeKey: item.id } },
      create: { userId: actor.userId, dedupeKey: item.id, type: item.type, title: item.title, message: item.message, href: item.href,
        createdAt: item.createdAt ?? undefined, readAt: 'readAt' in item && item.readAt instanceof Date ? item.readAt : null },
      update: { title: item.title, message: item.message, href: item.href },
    })));
    const auditDue = audits || counter ? await this.prisma.inAppNotification.findMany({
      where: {
        userId: actor.userId, type: 'AUDIT_DUE', href: { in: locations.map((id) => `/audits?locationId=${encodeURIComponent(id)}`) },
        NOT: completedCounts.flatMap(({ id, dailyAuditLastRunDate, auditSessions, company }) => {
          const latest = auditSessions[0];
          const approvedDate = latest ? new Intl.DateTimeFormat('en-CA', {
            timeZone: company.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
          }).format(latest.startedAt) : '';
          const completionDate = approvedDate > (dailyAuditLastRunDate ?? '') ? approvedDate : dailyAuditLastRunDate;
          return completionDate ? [{ dedupeKey: { startsWith: `audit-due:${id}:`, lte: `audit-due:${id}:${completionDate}` } }] : [];
        }),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }) : [];
    const discrepancies = actor.role === Role.SUPER_ADMIN || actor.role === Role.STORE_MANAGER
      ? await this.prisma.inAppNotification.findMany({
        where: { userId: actor.userId, type: actor.role === Role.SUPER_ADMIN ? { in: ['DRAWER_MISMATCH', 'TRANSFER_EXCEPTION'] } : 'DRAWER_MISMATCH', ...(actor.role === Role.STORE_MANAGER
          ? { OR: locations.map(id => ({ dedupeKey: { startsWith: `drawer:${id}:` } })) } : {}) },
        orderBy: { createdAt: 'desc' }, take: 50,
      }) : [];
    const combined = [...notifications, ...auditDue, ...discrepancies].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return { generatedAt: new Date().toISOString(), unread: combined.filter((item) => !item.readAt).length, total: combined.length, items: combined };
  }

  async markNotificationRead(id: string, userId: string) {
    const result = await this.prisma.inAppNotification.updateMany({ where: { id, userId }, data: { readAt: new Date() } });
    if (!result.count) throw new NotFoundException('Notification not found');
  }

  private async resolveScope(query: ReportQuery, actor: RequestUser, singleCurrency = false): Promise<DateScope> {
    const now = new Date();
    const to = this.parseDate(query.to, now, 'to');
    const from = this.parseDate(query.from, new Date(to.getTime() - 30 * 86400000), 'from');
    if (from >= to) throw new BadRequestException('from must be earlier than to');
    if (to.getTime() - from.getTime() > 366 * 86400000) throw new BadRequestException('Report date range cannot exceed 366 days');
    if (query.locationId && actor.role !== Role.SUPER_ADMIN && !actor.locationIds.includes(query.locationId)) {
      throw new ForbiddenException('You are not authorized to access this location');
    }
    if (!query.locationId && actor.locationIds.length > 1 && actor.role !== Role.SUPER_ADMIN && actor.role !== Role.ADMIN) {
      throw new ForbiddenException('Consolidated reports are limited to Admin and Super Admin accounts; choose one location instead');
    }
    const locationIds = query.locationId ? [query.locationId] : (await this.prisma.location.findMany({
      where: { isActive: true, ...(actor.role === Role.SUPER_ADMIN ? {} : { id: { in: actor.locationIds } }) },
      select: { id: true },
    })).map((location) => location.id);
    if (locationIds.length === 0) throw new ForbiddenException('No authorized location is available for reporting');
    if (singleCurrency && locationIds.length > 1) {
      const currencies = await this.prisma.company.findMany({
        where: { locations: { some: { id: { in: locationIds } } } },
        select: { currency: true }, distinct: ['currency'], take: 2,
      });
      if (currencies.length > 1) throw new BadRequestException('Choose a location to report sales in its currency.');
    }
    return { locationIds, from, to };
  }

  private parseDate(value: string | undefined, fallback: Date, label: string) {
    if (value === undefined) return fallback;
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw new BadRequestException(`${label} must be a valid ISO date`);
    return parsed;
  }

  private money(value: number) { return new Prisma.Decimal(value.toFixed(2)).toFixed(2); }
}
