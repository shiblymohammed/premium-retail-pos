import { resolvePrice } from './pricing';
import { Prisma } from '@prisma/client';
import { calculateWeeks } from './weekly-cost';
const week = '2026-12-14',
  next = '2026-12-21';
const balance = (delta: number, initial = 0, sold = 0) => ({ locationId: 'a', delta, initial, sold, week });
const line = (quantity: number, price: string) => ({
  id: '1',
  locationId: 'a',
  week,
  date: week,
  quantity,
  price,
  supplier: 'A',
  receipt: '1',
});
describe('Weekly product costs', () => {
  it('weights every confirmed line and carries only the unsold quantity', () => {
    const [first, second] = calculateWeeks(
      next,
      '8',
      [balance(600, 100, 200), { ...balance(100), week: next }],
      [line(500, '10'), line(200, '12'), { ...line(100, '12'), week: next }],
    );
    expect(first).toMatchObject({ average: '10.25', ending: 600, value: '8200', salesCost: '2050.00' });
    expect(second).toMatchObject({ opening: 600, quantity: 700, average: '10.5' });
  });
  it('keeps opening stock in the denominator even when sales precede a receipt', () => {
    expect(calculateWeeks(week, '10', [balance(120, 100, 80)], [line(100, '20')])[0].average).toBe('15');
  });
  it('ignores internal transfers and carries unchanged prices through idle weeks', () => {
    const results = calculateWeeks(next, null, [balance(100), balance(-80), balance(80)], [line(100, '1.23')]);
    expect(results[1]).toMatchObject({ opening: 100, average: '1.23' });
  });
  it('holds incomplete and negative opening balances for review', () => {
    expect(calculateWeeks(week, null, [balance(5, 5)], [])[0].average).toBeNull();
    expect(calculateWeeks(week, '2', [balance(8, -2)], [line(10, '10')])[0].average).toBeNull();
    expect(calculateWeeks(week, null, [], [{ ...line(2, '1'), price: null }])[0].average).toBeNull();
  });
  it('replaces a sold-out cost and avoids rounding intermediate averages', () => {
    expect(
      calculateWeeks(next, null, [balance(0)], [line(3, '5'), { ...line(2, '12'), week: next }])[1].average,
    ).toBe('12');
    expect(calculateWeeks(week, '8', [balance(600, 100)], [line(500, '10')])[0].average).toMatch(/^9\.666666666/);
  });
});

describe('Customer price', () => {
  const price = (priceMode: string, average: string | null) =>
    resolvePrice({ priceMode, sellingPrice: new Prisma.Decimal(15) }, average)?.toString();
  it('keeps a legacy price until a positive average can be charged', () => {
    expect(price('LEGACY', null)).toBe('15');
    expect(price('LEGACY', '0')).toBe('15');
    expect(price('LEGACY', '10.255')).toBe('10.26');
  });
  it('requires a usable average for automatic pricing and respects overrides', () => {
    expect(price('AVERAGE', null)).toBeUndefined();
    expect(price('AVERAGE', '0.004')).toBeUndefined();
    expect(price('AVERAGE', '8.50')).toBe('8.5');
    expect(price('MANUAL', '8.50')).toBe('15');
  });
});
