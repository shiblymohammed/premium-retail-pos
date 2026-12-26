import { useEffect, useState } from 'react';
import { ChevronDown, CalendarDays } from 'lucide-react';
import { stockQuantity } from '@/lib/stock-quantity';
import { read } from '../dashboard/data';
import s from './analytics.module.css';

type Row = {
  id: string;
  name: string;
  missing: number;
  excess: number;
  transfers: number;
  checked: number;
  matched: number;
  differences: { sku: string; name: string; quantity: number; size: number | null; unit: string; date: string }[];
};

export function AuditCharts({ token }: { token: string }) {
  const [rows, setRows] = useState<Row[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    read<Row[]>('/audits/summary', token, controller.signal).then((data) => {
      if (!controller.signal.aborted) setRows(data);
    });
    return () => controller.abort();
  }, [token]);
  const rate = (r: Row) => (r.checked ? r.matched / r.checked : 2);
  const ranked = [...(rows ?? [])].sort((a, b) => rate(a) - rate(b));
  const sum = (key: 'missing' | 'excess' | 'transfers' | 'matched' | 'checked') =>
    ranked.reduce((n, r) => n + r[key], 0);
  const percent = (ratio: number) => Number((100 * ratio).toFixed(1)) + '%';
  const checked = sum('checked');
  const matched = sum('matched');
  const metrics = [
    [
      'Stock accuracy',
      checked ? percent(matched / checked) : '—',
      checked ? matched + ' of ' + checked + ' lines matched' : 'No counts',
    ],
    ['Missing stock', sum('missing'), 'Product lines'],
    ['Excess stock', sum('excess'), 'Product lines'],
    ['Transfer issues', sum('transfers'), 'Shipments by sender'],
  ];
  return (
    <section className={s.panel}>
      <div className={s.title}>
        <h2>Stock differences by location</h2>
        <span>
          <CalendarDays size={15} />
          Last 30 days
        </span>
      </div>
      {!ranked.length ? (
        <p>{rows === null ? 'Could not load stock differences.' : rows ? 'No active locations.' : 'Loading…'}</p>
      ) : (
        <>
          <div className={s.metrics}>
            {metrics.map(([label, value, note]) => (
              <div key={label}>
                <b>{label}</b>
                <strong>{value}</strong>
                <small>{note}</small>
              </div>
            ))}
          </div>
          <div className={s.title}>
            <h3>Location comparison</h3>
            <p>Lowest accuracy first · Select a row for product details</p>
          </div>
          <div className={s.table}>
            <div className={s.line}>
              <span>Location</span>
              <span>Accuracy</span>
              <span>Missing</span>
              <span>Excess</span>
              <span>Transfer issues</span>
            </div>
            {ranked.map((r) => (
              <details key={r.id}>
                <summary className={s.line}>
                  <span>
                    <strong>{r.name}</strong>
                    <small>{r.checked ? r.matched + ' of ' + r.checked + ' matched' : 'No counts'}</small>
                  </span>
                  <span className={s.rate}>
                    <i>
                      <i
                        style={{
                          width: r.checked ? percent(rate(r)) : '0%',
                          background: r.matched === r.checked ? '#178561' : '#d68a21',
                        }}
                      />
                    </i>
                    {r.checked ? percent(rate(r)) : '—'}
                  </span>
                  {(['missing', 'excess', 'transfers'] as const).map((k, i) => (
                    <span key={k}>
                      <small>{['Missing', 'Excess', 'Transfer issues'][i]}</small>
                      <b data-active={!!r[k]}>{r[k]}</b>
                    </span>
                  ))}
                  <ChevronDown size={17} />
                </summary>
                <div className={s.items}>
                  {!r.differences.length && (
                    <p>{r.checked ? 'All counted products matched.' : 'No counts recorded.'}</p>
                  )}
                  {r.differences.map((d, i) => (
                    <div key={i}>
                      <b>
                        {d.name} · {d.sku}
                      </b>
                      <span>
                        {new Date(d.date).toLocaleDateString(undefined, {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                      <strong>
                        {d.quantity < 0 ? 'Missing' : 'Excess'} ·{' '}
                        {stockQuantity(Math.abs(d.quantity), d.unit, d.size)}
                      </strong>
                    </div>
                  ))}
                </div>
              </details>
            ))}
          </div>
          <p>Accuracy uses product counts before adjustments. Each repeat count is included.</p>
        </>
      )}
    </section>
  );
}
