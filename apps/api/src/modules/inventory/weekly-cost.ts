import { Prisma } from '@prisma/client';
const Decimal = Prisma.Decimal.clone({ precision: 40 });
export type ReceiptCost = {
  id: string;
  week: string;
  date: string;
  quantity: number;
  price: string | null;
  supplier: string;
  receipt: string;
  locationId: string;
};
export type Balance = { week: string; locationId: string; delta: number; initial: number; sold: number };
export function calculateWeeks(
  current: string,
  openingPrice: string | null,
  balances: Balance[],
  receipts: ReceiptCost[],
) {
  const buckets = new Map<string, { initial: number; delta: number; sold: number; lines: ReceiptCost[] }>();
  function bucket(week: string) {
    if (!buckets.has(week)) buckets.set(week, { initial: 0, delta: 0, sold: 0, lines: [] });
    return buckets.get(week)!;
  }
  bucket(current);
  for (const b of balances) {
    const w = bucket(b.week);
    w.initial += b.initial;
    w.delta += b.delta;
    w.sold += b.sold;
  }
  for (const line of receipts) bucket(line.week).lines.push(line);
  // Show carry-forward weeks even when the warehouse was idle.
  const first = [...buckets.keys()].sort()[0];
  const cursor = new Date(first + 'T00:00:00Z');
  while (cursor.getTime() < Date.parse(current)) {
    bucket(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  let stock = 0;
  let previous: Prisma.Decimal | null = null;
  return [...buckets.keys()].sort().map((week) => {
    const w = buckets.get(week)!;
    const opening = stock + w.initial;
    stock += w.delta;
    const base: Prisma.Decimal | null = previous ?? (openingPrice !== null ? new Decimal(openingPrice) : null);
    const received = w.lines.reduce((sum, r) => sum + r.quantity, 0);
    const quantity = opening + received;
    const missing = opening < 0 || (opening > 0 && base === null) || w.lines.some((l) => l.price === null);
    const value = w.lines.reduce(
      (sum, r) => sum.plus(new Decimal(r.price ?? 0).mul(r.quantity)),
      new Decimal(base ?? 0).mul(opening),
    );
    const avg: Prisma.Decimal | null = missing ? null : quantity > 0 ? value.div(quantity) : previous;
    previous = avg;
    return {
      week,
      opening,
      openingPrice: opening ? base?.toString() ?? null : null,
      received,
      quantity,
      value: missing ? null : value.toString(),
      average: avg?.toString() ?? null,
      ending: stock,
      salesCost: avg?.mul(w.sold).toFixed(2) ?? null,
    };
  });
}
