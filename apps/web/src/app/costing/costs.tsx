'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChartNoAxesCombined, ChevronRight, X, Settings2 } from 'lucide-react';
import { getData } from '../dashboard/data';
import { save } from '../dashboard/operations';
import { stockQuantity } from '@/lib/stock-quantity';
import s from './costs.module.css';

type Price = string | null;
type Week = {
  week: string;
  opening: number;
  openingPrice: Price;
  average: Price;
  value: Price;
  quantity: number;
  received: number;
  ending: number;
  salesCost: Price;
};
type Receipt = {
  id: string;
  week: string;
  date: string;
  receipt: string;
  supplier: string;
  quantity: number;
  price: Price;
  original: Price;
};
type Revision = {
  id: number;
  amount: string;
  lineId: string | null;
  reason: string;
  actor: { email: string };
  createdAt: string;
};
export type CostRow = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  size: number | null;
  selling: Price;
  manual: boolean;
  average: Price;
  previous: Price;
  units: number;
  sites: { id: string; name: string; units: number }[];
  latest?: Price;
  opening?: Price;
  needsOpening?: boolean;
  current?: Week;
  weeks?: Week[];
  receipts?: Receipt[];
  history?: Revision[];
};
export type Valuation = {
  companyId: string;
  week: string;
  currency: string;
  weekDay: number;
  costStart: string;
  rows: CostRow[];
  calendarHistory?: Revision[];
};
const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const date = (d: string) =>
  new Date(d.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
export const money = (currency: string, n: string | number | null | undefined) =>
  n == null
    ? '—'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(n));
const qty = (r: CostRow, n: number) => stockQuantity(n, r.unit, r.size);
function Packs({row,n}:{row:CostRow;n:number}){
  const [cartons,units]=qty(row,n).split(' · ');
  return <span className={s.packs}><b>{cartons}</b>{units&&<small>{units}</small>}</span>;
}
export const valued = (r: CostRow) => r.average != null && !r.sites.some((l) => l.units < 0);
export const margin = (r: CostRow) =>
  r.average != null && Number(r.selling) > 0
    ? ((1 - Number(r.average) / Number(r.selling)) * 100).toFixed(1) + '%'
    : '—';
export function useCosts(token: string, locationId: string, revision: number, variantId = '', preview = false) {
  const [result, set] = useState<Valuation>();
  const [error, fail] = useState('');
  useEffect(() => {
    set(undefined);
    fail('');
    if (!token) return;
    const controller = new AbortController();
    getData<Valuation>(
      '/costing?' + new URLSearchParams({ locationId, variantId, preview: preview ? '1' : '0' }),
      token,
      controller.signal,
    )
      .then((d) => {
        if (!controller.signal.aborted) set(d);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [token, locationId, revision, variantId, preview]);
  return { result, error };
}

export function Preview({
  data,
  id,
  quantity,
  price,
}: {
  data?: Valuation;
  id: string;
  quantity: number;
  price: string;
}) {
  const row = data?.rows.find((r) => r.id === id);
  const w = row?.current;
  if (!row || !w || !data || !quantity || !price || !Number.isFinite(Number(price)) || Number(price) < 0)
    return null;
  const f = (n: number | string | null) => money(data.currency, n);
  const avg = w.value == null ? null : (Number(w.value) + quantity * Number(price)) / (w.quantity + quantity);
  return (
    <div className={s.preview}>
      <b>Stock at this location · {data.currency}</b>
      <div className={s.compare}><div>Current<Packs row={row} n={row.units}/></div><b>→</b><div>After receipt<Packs row={row} n={row.units+quantity}/></div></div>
      {avg == null ? (
        <span>Review the opening balance before valuing this stock.</span>
      ) : (
        <>

          <span>
            Weekly average · {f(row.average)} → <b>{f(avg)}</b> per {row.unit}
          </span>
          <span>
            Stock value · {f(row.average == null ? null : row.units * Number(row.average))} →{' '}
            {f((row.units + quantity) * avg)}
          </span>
        </>
      )}
    </div>
  );
}

export function CostLink({ row, currency, open }: { row: CostRow; currency: string; open: () => void }) {
  return (
    <button type="button" className={s.link} onClick={open}>
      {row.average == null
        ? row.needsOpening
          ? 'Set opening cost'
          : 'View cost'
        : 'Avg ' + money(currency, row.average)}{' '}
      <ArrowUpRight size={13} />
    </button>
  );
}

function filteredRows(data: Valuation, query: string) {
  const term = query.trim().toLowerCase();
  return data.rows.flatMap((r) => {
    if (!term || [r.name, r.sku].join(' ').toLowerCase().includes(term)) return [r];
    const sites = r.sites.filter((l) => l.name.toLowerCase().includes(term));
    return sites.length ? [{ ...r, sites, units: sites.reduce((n, l) => n + l.units, 0) }] : [];
  });
}
export function exportCosts(data: Valuation, query: string) {
  return filteredRows(data, query).flatMap((r) =>
    r.sites.map((l) => [
      l.name,
      r.sku,
      r.name,
      l.units,
      r.unit,
      data.currency,
      r.average ?? '',
      !valued(r) ? '' : (Number(r.average) * l.units).toFixed(2),
      r.selling ?? '',
      margin(r),
    ]),
  );
}

export function ValuationReport({
  data,
  admin,
  token,
  locationId,
  refresh,
  query,
}: {
  data: Valuation;
  admin: boolean;
  token: string;
  locationId: string;
  refresh: () => void;
  query: string;
}) {
  const [selected, pick] = useState('');
  const [edit, change] = useState(false);
  const rows = filteredRows(data, query);
  const f = (n: number | string | null) => money(data.currency, n);
  const valid = rows.filter(valued);
  const cost = valid.reduce((n, r) => n + Number(r.average) * r.units, 0);
  const retail = valid.reduce((n, r) => n + Number(r.selling) * r.units, 0);
  const held = rows.filter((r) => !valued(r) && (r.needsOpening || r.sites.some((l) => l.units !== 0))).length;
  return (
    <section className={s.root}>
      <div className={s.heading}>
        <div>
          <h2>Inventory valuation</h2>
          <p>
            Week of {date(data.week)} · {data.currency} · All stock states
          </p>
        </div>
        {admin && (
          <button className="admin-secondary" onClick={() => change(!edit)}>
            <Settings2 size={15} />
            Week starts {days[data.weekDay - 1]}
          </button>
        )}
      </div>
      {edit && admin && (
        <Edit
          token={token}
          data={data}
          done={() => {
            change(false);
            refresh();
          }}
        />
      )}
      <div className={s.stats}>
        {[
          ['Stock at cost', f(cost)],
          ['Retail value', f(retail)],
          ['Potential gross profit', f(retail - cost)],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {!!held && (
        <p className={s.warn}>{held} SKU(s) excluded from totals. Check missing costs and negative stock.</p>
      )}
      <div className={s.box}>
        <div className={s.heading}>
          <h3>Products</h3>
          <small>
            {rows.length} {rows.length === 1 ? 'SKU' : 'SKUs'} · Select a product for details
          </small>
        </div>
        {rows.map((r) => (
          <button className={s.product} key={r.id} onClick={() => pick(r.id)}>
            <span>
              <b>{r.name}</b>
              <small>{r.sku}</small>
            </span>
            <span>
              {qty(r, r.units)}
              <small>Current stock</small>
            </span>
            <span>
              {r.manual && <small>Selling price</small>}
              <b>{r.selling == null ? 'Price pending' : f(r.selling)}</b>
              <small>per {r.unit}</small>
              {r.needsOpening ? <small>Set opening cost</small> : r.manual && <small>Avg {f(r.average)}</small>}
            </span>
            <span>
              {margin(r)}
              <small>Margin</small>
            </span>
            <span>
              <b>{valued(r) ? f(r.units * Number(r.average)) : '—'}</b>
              <small>Stock at cost</small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
        {!rows.length && <p>No matching products.</p>}
      </div>
      {selected && (
        <CostPanel token={token} id={selected} locationId={locationId} close={() => pick('')} refresh={refresh} />
      )}
    </section>
  );
}

function Edit({
  token,
  data,
  row,
  line,
  done,
}: {
  token: string;
  data: Valuation;
  row?: CostRow;
  line?: Receipt;
  done: () => void;
}) {
  const [amount, set] = useState(row ? (line ? line.price ?? '' : row.opening ?? '') : String(data.weekDay));
  const [reason, note] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  return (
    <form
      className={s.preview}
      data-update-blocked="true"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        wait(true);
        try {
          await save(token, '/costing/revisions', {
            companyId: data.companyId,
            kind: row ? (line ? 'receipt' : 'opening') : 'week',
            variantId: row?.id,
            lineId: line?.id,
            amount,
            reason,
          });
          done();
        } catch (err) {
          fail(err instanceof Error ? err.message : 'Could not save');
        } finally {
          wait(false);
        }
      }}
    >
      {row ? (
        <>
          <b>{line ? 'Correct valuation · ' + line.receipt : 'Confirm opening cost · ' + row.sku}</b>
          <p>
            {line
              ? 'This only revises inventory costing. Supplier invoices and payments stay unchanged.'
              : 'Verify the starting quantity and cost against your records. This applies to the initial balance across the company.'}
          </p>
          <label>
            Cost per {row.unit} ({data.currency})
            <input
              type="number"
              required
              min="0"
              max="9999999999.999999"
              step="0.000001"
              value={amount}
              onChange={(e) => set(e.target.value)}
            />
          </label>
        </>
      ) : (
        <label>
          First day of week
          <select value={amount} onChange={(e) => set(e.target.value)}>
            {days.map((day, i) => (
              <option key={day} value={i + 1}>
                {day}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Reason
        <input maxLength={300} required value={reason} onChange={(e) => note(e.target.value)} />
      </label>
      <p>Saving recalculates affected weeks across the company.</p>
      {error && <p role="alert">{error}</p>}
      <button className="admin-primary" disabled={busy || !reason.trim()}>
        Save and recalculate
      </button>
    </form>
  );
}

export function CostPanel({
  id,
  token,
  locationId,
  refresh,
  close,
}: {
  id: string;
  token: string;
  locationId: string;
  refresh: () => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, show] = useState('Overview'),
    [editing, edit] = useState(''),
    [rev, reload] = useState(0);
  const { result: d, error } = useCosts(token, locationId, rev, id);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const r = d?.rows[0],
    w = r?.current;
  const f = (n: Price | number | undefined) => money(d?.currency ?? 'USD', n);
  const done = () => {
    edit('');
    reload((v) => v + 1);
    refresh();
  };
  const lines = r?.receipts ?? [];
  const peak = (r?.weeks ?? []).reduce((n, a) => Math.max(n, Number(a.average)), 0.01);
  const supplierPeak = lines.reduce((n, l) => Math.max(n, Number(l.price)), 0.01);
  return (
    <dialog ref={ref} className={s.panel} onCancel={close} data-update-blocked="true" aria-label="Product cost">
      <div className={s.root}>
        <div className={s.heading}>
          <div>
            <h2>
              {r?.name ?? 'Product cost'} · {r?.sku}
            </h2>
            <p>{d && 'Week of ' + date(d.week) + ' · ' + d.currency}</p>
          </div>
          <button aria-label="Close product cost" className="admin-secondary" onClick={close}>
            <X size={17} />
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {r && d && (
          <>
            {w && (
              <div className={s.tabs}>
                {['Overview', 'Calculation', 'Price history'].map((t) => (
                  <button
                    key={t}
                    aria-pressed={tab === t}
                    onClick={() => {
                      show(t);
                      edit('');
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
            {r.needsOpening && (
              <div className={s.warn}>
                Verify {qty(r, r.weeks?.find((a) => a.opening > 0)?.opening ?? 0)} of opening stock.{' '}
                <button
                  className={s.link}
                  onClick={() => {
                    edit('opening');
                    ref.current?.scrollTo(0, 0);
                  }}
                >
                  Set opening cost
                </button>
              </div>
            )}
            {editing && (
              <Edit
                key={editing}
                token={token}
                data={d}
                row={r}
                line={lines.find((l) => l.id === editing)}
                done={done}
              />
            )}
            {tab === 'Overview' && (
              <>
                <div className={s.stats}>
                  <div>
                    <small>Average / {r.unit}</small>
                    <strong>{f(r.average)}</strong>
                  </div>
                  <div>
                    <small>
                      {r.manual ? 'Selling price' : r.needsOpening ? 'Previous price' : 'Current stock'}
                    </small>
                    <strong>{r.manual || r.needsOpening ? f(r.selling) : <Packs row={r} n={r.units}/>}</strong>
                  </div>
                  <div>
                    <small>Gross margin</small>
                    <strong>{margin(r)}</strong>
                  </div>
                </div>
                <div className={s.box}>
                  <h3>Cost breakdown</h3>
                  {r.size && r.size > 1 ? (
                    <div>
                      Per carton · {r.size} units<b>{f(r.average == null ? null : Number(r.average) * r.size)}</b>
                    </div>
                  ) : null}
                  <div>
                    Previous average<b>{f(r.previous)}</b>
                  </div>
                  {Number(r.previous) > 0 && r.average != null && (
                    <div>
                      Change<b>{((Number(r.average) / Number(r.previous) - 1) * 100).toFixed(2)}%</b>
                    </div>
                  )}
                  {r.latest !== undefined && (
                    <div>
                      Latest supplier price<b>{f(r.latest)}</b>
                    </div>
                  )}
                  <div>
                    Stock at cost<b>{valued(r) ? f(Number(r.average) * r.units) : 'Review needed'}</b>
                  </div>
                </div>
                <div className={s.box}>
                  <h3>By location</h3>
                  {r.sites.map((l) => (
                    <div key={l.id}>
                      <span>
                        {l.name}
                        <small>{qty(r, l.units)}</small>
                      </span>
                      <b>
                        {l.units < 0
                          ? 'Negative stock'
                          : f(r.average == null ? null : l.units * Number(r.average))}
                      </b>
                    </div>
                  ))}
                </div>
              </>
            )}
            {tab === 'Calculation' && w && (
              <>
                <div className={s.box}>
                  <h3>Company-wide average</h3>
                  <div>
                    <span>
                      Opening stock
                      <small>
                        {qty(r, w.opening)} × {f(w.openingPrice)}
                      </small>
                    </span>
                    <b>{f(w.opening && !w.openingPrice ? null : w.opening * Number(w.openingPrice))}</b>
                  </div>
                  {lines
                    .filter((l) => l.week === w.week)
                    .map((l) => (
                      <div key={l.id}>
                        <span>
                          {l.supplier} · {l.receipt}
                          <small>
                            {qty(r, l.quantity)} × {f(l.price)}
                          </small>
                        </span>
                        <b>{f(l.price == null ? null : l.quantity * Number(l.price))}</b>
                      </div>
                    ))}
                  <div>
                    <b>Total cost · {w.quantity} units</b>
                    <b>{f(w.value)}</b>
                  </div>
                </div>
                <div className={s.preview}>
                  <span>Weighted purchase cost per {r.unit}</span>
                  {w.quantity > 0 && w.value != null && (
                    <span>
                      {f(w.value)} ÷ {w.quantity} units
                    </span>
                  )}
                  <strong>{f(w.average)}</strong>
                  <span>Current stock · {qty(r, w.ending)}</span>
                  <small>
                    Sales reduce next week’s opening quantity. Only supplier purchases change this week’s average.
                  </small>
                </div>
                {r.opening != null && (
                  <button
                    className="admin-secondary"
                    onClick={() => {
                      edit('opening');
                      ref.current?.scrollTo(0, 0);
                    }}
                  >
                    Correct initial opening cost · {f(r.opening)}
                  </button>
                )}
              </>
            )}
            {tab === 'Price history' && (
              <>
                <div className={s.box}>
                  <h3>Weekly average</h3>
                  {r.weeks
                    ?.slice()
                    .reverse()
                    .map((a) => (
                      <div key={a.week}>
                        <span>
                          {date(a.week)}
                          <small>Cost of goods sold {f(a.salesCost)}</small>
                        </span>
                        <i className={s.track}>
                          <i style={{ width: (100 * Number(a.average)) / peak + '%' }} />
                        </i>
                        <b>{f(a.average)}</b>
                      </div>
                    ))}
                </div>
                <div className={s.box}>
                  <h3>Supplier prices</h3>
                  {!lines.length && <p>No receipts since costing began.</p>}
                  {lines
                    .slice()
                    .reverse()
                    .map((l) => (
                      <div key={l.id}>
                        <span>
                          {l.supplier} · {l.receipt}
                          <small>
                            {date(l.date)} · {qty(r, l.quantity)}
                          </small>
                          <small>Original price {f(l.original)}</small>
                        </span>
                        <i className={s.track}>
                          <i
                            style={{ width: (100 * Number(l.price)) / supplierPeak + '%', background: '#8460c5' }}
                          />
                        </i>
                        <b>{f(l.price)}</b>
                        <button
                          className={s.link}
                          onClick={() => {
                            edit(l.id);
                            ref.current?.scrollTo(0, 0);
                          }}
                        >
                          Correct
                        </button>
                      </div>
                    ))}
                </div>
                <div className={s.box}>
                  <h3>Revision history</h3>
                  {!r.history?.length && !d.calendarHistory?.length && <p>No corrections recorded.</p>}
                  {[...(r.history ?? []), ...(d.calendarHistory ?? [])]
                    .sort((a, b) => b.id - a.id)
                    .map((h) => (
                      <div key={h.id}>
                        <span>
                          {h.reason}
                          <small>
                            {h.actor.email} · {new Date(h.createdAt).toLocaleString()}
                          </small>
                        </span>
                        <b>
                          {d.calendarHistory?.includes(h)
                            ? days[Number(h.amount) - 1]
                            : (lines.find((l) => l.id === h.lineId)?.receipt ?? 'Opening') + ' · ' + f(h.amount)}
                        </b>
                      </div>
                    ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
