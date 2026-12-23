import { stockQuantity } from '@/lib/stock-quantity';
import styles from './stock-amount.module.css';

export function StockAmount({ value, unit, size, label }: {
  value: number; unit: string; size?: number | null; label?: string;
}) {
  const [primary, secondary] = stockQuantity(value, unit, size).split(' · ');
  return <span className={styles.amount}>
    {label && <span className={styles.label}>{label}</span>}
    <strong>{primary}</strong>
    {secondary && <span className={styles.units}>{secondary}</span>}
  </span>;
}
