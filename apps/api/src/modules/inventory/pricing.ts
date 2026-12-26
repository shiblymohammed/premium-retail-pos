import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Balance, ReceiptCost, calculateWeeks } from './weekly-cost';

function group<T extends { variantId: string }>(items: T[]) {
  const result = new Map<string, T[]>();
  for (const row of items) {
    if (!result.has(row.variantId)) result.set(row.variantId, []);
    result.get(row.variantId)!.push(row);
  }
  return result;
}

export async function loadWeeklyCosts(tx: Prisma.TransactionClient, companyId: string, skuIds?: string[]) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId } });
  const { costStart, costWeekDay, currency, timezone } = company;
  // Ledger columns store UTC without an offset. Avoid a session-zone cast of a bound timestamptz.
  const start = Prisma.sql`${costStart.toISOString().slice(0, 23)}::timestamp`;
  const week = (date: Prisma.Sql) =>
    Prisma.sql`to_char(date_trunc('week',((${date} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}) - ${
      costWeekDay - 1
    }::int * interval '1 day') + ${costWeekDay - 1}::int * interval '1 day','YYYY-MM-DD')`;
  const [today] = await tx.$queryRaw<{ week: string }[]>`SELECT ${week(
    Prisma.sql`(now() AT TIME ZONE 'UTC')`,
  )} as week`;
  const movements = await tx.$queryRaw<(Balance & { variantId: string })[]>`
       SELECT m.variant_id AS "variantId",m.location_id AS "locationId",${week(
         Prisma.sql`greatest(m.created_at,${start})`,
       )} AS week,
       sum(m.quantity_base_units)::float8 AS delta,
       sum(CASE WHEN m.created_at < ${start} OR m.type='OPENING_STOCK' THEN m.quantity_base_units ELSE 0 END)::float8 AS initial,
       sum(CASE WHEN m.created_at >= ${start} AND m.type IN ('SALE','SALE_CANCELLATION','RETURN_INWARD') THEN -m.quantity_base_units ELSE 0 END)::float8 AS sold
       FROM inventory_movements m JOIN locations l ON l.id=m.location_id WHERE l.company_id=${companyId}
       ${skuIds ? Prisma.sql`AND m.variant_id IN (${Prisma.join(skuIds)})` : Prisma.empty} GROUP BY 1,2,3`;
  const receipts = await tx.$queryRaw<(ReceiptCost & { variantId: string })[]>`
       SELECT x.variant_id AS "variantId",x.id,r.location_id AS "locationId",r.supplier_name AS supplier,r.receipt_number AS receipt,
       ${week(
         Prisma.sql`r.confirmed_at`,
       )} AS week,to_char((r.confirmed_at AT TIME ZONE 'UTC') AT TIME ZONE ${timezone},'YYYY-MM-DD') AS date,
       x.quantity_base_units AS quantity,CASE WHEN po.currency IS NULL OR po.currency=${currency} THEN coalesce(x.direct_cost,p.unit_cost)::text END AS price
       FROM supplier_receipt_lines x JOIN supplier_receipts r ON r.id=x.receipt_id JOIN locations l ON r.location_id=l.id
       LEFT JOIN purchase_orders po ON po.id=r.purchase_order_id LEFT JOIN purchase_order_lines p ON p.order_id=po.id AND p.variant_id=x.variant_id
       WHERE l.company_id=${companyId} AND r.confirmed_at>=${start}
       ${
         skuIds ? Prisma.sql`AND x.variant_id IN (${Prisma.join(skuIds)})` : Prisma.empty
       } ORDER BY r.confirmed_at,r.id`;
  const revisions = await tx.costRevision.findMany({
    where: { companyId, ...(skuIds && { OR: [{ variantId: { in: skuIds } }, { variantId: null }] }) },
    orderBy: { id: 'desc' },
    include: { actor: { select: { email: true } } },
  });
  const overrides = new Map<string, string>();
  for (const change of revisions)
    if (change.lineId && !overrides.has(change.lineId)) overrides.set(change.lineId, change.amount.toString());
  const lines = group(receipts.map((r) => ({ ...r, original: r.price, price: overrides.get(r.id) ?? r.price })));
  const balances = group(movements);
  const changes = group(revisions.filter((r) => r.variantId).map((r) => ({ ...r, variantId: r.variantId! })));

  return { lines, balances, changes, revisions, today, costStart, currency, costWeekDay };
}
type Pricing = { sellingPrice: Prisma.Decimal; priceMode?: string };
export function resolvePrice(product: Pricing, average: string | null) {
  if (product.priceMode === 'MANUAL' || !product.priceMode) return product.sellingPrice;
  if (average !== null) {
    const rounded = new Prisma.Decimal(average).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    if (rounded.gt(0)) return rounded;
  }
  return product.priceMode === 'LEGACY' && product.sellingPrice.gt(0) ? product.sellingPrice : null;
}

// Resolve SKU prices within the same snapshot as the quote or invoice.
export async function applyPrices(
  tx: Prisma.TransactionClient,
  companyId: string,
  variants: { id: string; product: Pricing }[],
  strict = true,
) {
  const auto = variants.filter((v) => v.product.priceMode && v.product.priceMode !== 'MANUAL');
  if (!auto.length) return;
  const { lines, balances, changes, today } = await loadWeeklyCosts(
    tx,
    companyId,
    auto.map((v) => v.id),
  );
  for (const v of auto) {
    const seed =
      changes
        .get(v.id)
        ?.find((x) => !x.lineId)
        ?.amount.toString() ?? null;
    const weeks = calculateWeeks(today.week, seed, balances.get(v.id) ?? [], lines.get(v.id) ?? []);
    const price = resolvePrice(v.product, weeks[weeks.length - 1].average);
    if (strict && (!price || price.lte(0)))
      throw new ConflictException(
        'Price unavailable. Verify the opening cost or set a selling price before checkout.',
      );
    v.product = { ...v.product, sellingPrice: price };
  }
}

export async function priceCatalogue<T extends Pricing & { variants: { id: string }[] }>(
  tx: Prisma.TransactionClient,
  companyId: string,
  products: T[],
) {
  const variants = products.flatMap((product) =>
    product.variants.map(({ id }) => ({
      id,
      product: { priceMode: product.priceMode, sellingPrice: product.sellingPrice },
    })),
  );
  await applyPrices(tx, companyId, variants, false);
  const prices = new Map(variants.map((v) => [v.id, v.product.sellingPrice]));
  return products.map((p) => ({
    ...p,
    sellingPrice: prices.get(p.variants[0]?.id) ?? null,
    variants: p.variants.map((v) => ({ ...v, checkoutPrice: prices.get(v.id) })),
  }));
}
