/** Format a product quantity for display only. Stock is always recorded in whole base units. */
export function stockQuantity(quantity: number, baseUnit: string, unitsPerCarton?: number | null): string {
  const unit = baseUnit.trim() || 'unit';
  const individual = `${quantity} ${Math.abs(quantity) === 1 ? unit : pluralize(unit)}`;
  if (!unitsPerCarton || unitsPerCarton <= 1) return individual;
  const cartons = quantity / unitsPerCarton;
  const rounded = Number(cartons.toFixed(3));
  return `${rounded === cartons ? '' : '≈'}${rounded} ${Math.abs(cartons) === 1 ? 'carton' : 'cartons'} · ${individual}`;
}

function pluralize(unit: string): string {
  if (/(s|x|z|ch|sh)$/i.test(unit)) return `${unit}es`;
  if (/[^aeiou]y$/i.test(unit)) return `${unit.slice(0, -1)}ies`;
  return `${unit}s`;
}
