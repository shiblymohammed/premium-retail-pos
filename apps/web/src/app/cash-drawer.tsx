'use client';

import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Banknote, LockKeyhole, Wallet } from 'lucide-react';
import { AdminModal } from '@/components/admin/admin-modal';
import Link from 'next/link';
import { Feedback } from '@/components/ui/feedback';

type Drawer = {
  id: string;
  openedAt: string;
  closedAt: string | null;
  openingCash: string;
  systemAmount: string;
  expenseTotal?:string;
  openingCashPlaced: boolean | null;
  countedCash: string | null;
  countedCard: string | null;
};

export function CashDrawer({
  api, token, locationId, timezone, canClose, closeHref, onDrawer, formatMoney, isOpen, onOpenChange, onReviewPendingSales, refreshKey, hideTrigger = false,
}: {
  api: string;
  token: string;
  locationId: string;
  timezone?: string;
  canClose: boolean;
  hideTrigger?: boolean;
  isOpen?: boolean;
  onOpenChange?: (value: boolean) => void;
  closeHref?: string;
  onReviewPendingSales?: () => void;
  refreshKey?: number;
  onDrawer: (id: string | null) => void;
  formatMoney: (amount: number | string) => string;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const formId = useId();
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [history, setHistory] = useState<Drawer[]>([]);
  const [opening, setOpening] = useState('');
  const [values, setValues] = useState<number[]>([]);
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [review, setReview] = useState(false);
  const [answer, setAnswer] = useState('');
  const counts = values.map(denomination => ({ denomination, count: Number(quantities[denomination] || 0) }));
  const cash = counts.reduce((sum, row) => sum + row.denomination * row.count, 0) / 100;
  const [systemOverride, setSystemOverride] = useState<string | null>(null);
  const system = systemOverride ?? drawer?.systemAmount ?? '0';
  const [card, setCard] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  const request = useCallback(async (operation: '' | '/open' | '/close', body?: unknown, signal?: AbortSignal) => {
    const response = await fetch(`${api}/pos/cash-drawer${operation}?locationId=${encodeURIComponent(locationId)}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store', signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message || 'Could not update the cash drawer.');
    return payload.data;
  }, [api, locationId, token]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const data = await request('', undefined, signal) as { drawer: Drawer | null; history: Drawer[]; drawerDenominations: number[] };
    if (signal?.aborted) return;
    setDrawer(data.drawer);
    setHistory(data.history);
    setValues(data.drawerDenominations ?? []);
    onDrawer(data.drawer?.id ?? null);
    setReady(true);
  }, [request, onDrawer]);

  useEffect(() => {
    const controller = new AbortController();
    setReady(false);
    void refresh(controller.signal).catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [refresh, open, refreshKey]);

  useEffect(() => {
    setQuantities({}); setSystemOverride(null); setCard(''); setAnswer(''); setReview(false); setOpening('');
  }, [drawer?.id, locationId, open, values.join(',')]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready || (drawer && !canClose)) return;
    if (drawer && !review) { setReview(true); return; }
    if (drawer && (!answer || !counts.length)) return;
    setBusy(true);
    setError('');
    try {
      const saved = await request(drawer ? '/close' : '/open', drawer
        ? { id: drawer.id, expenseTotal:Number(drawer.expenseTotal??0), counts, openingCashPlaced: answer === 'yes', countedCard: Number(card), systemAmount: Number(system), checkoutSystemAmount: Number(drawer.systemAmount ?? 0) }
        : { openingCash: Number(opening) }) as Drawer;
      onDrawer(saved.closedAt ? null : saved.id);
      setDrawer(saved.closedAt ? null : saved);
      if (saved.closedAt) setHistory((current) => [saved, ...current.filter((row) => row.id !== saved.id)].slice(0, 20));
      setOpening('');
      setQuantities({});
      setCard('');
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the cash drawer.');
    } finally {
      setBusy(false);
    }
  }

  function closeDialog() {
    if (!busy) setOpen(false);
  }

  const counting = !!(ready && drawer && !review && !closeHref);
  return <>
    {!hideTrigger && <button type="button" className="admin-secondary" onClick={() => { setError(''); setOpen(true); }}>
      <Wallet size={16} aria-hidden="true" /> Cash drawer{ready ? drawer ? ' · Open' : ' · Closed' : ''}
    </button>}
    <AdminModal isOpen={open} onClose={closeDialog} title="Cash drawer" compact={counting} maxWidth={counting ? "820px" : "600px"}
      badgeIcon={<Wallet size={22} aria-hidden="true" />}
      subtitle={!ready || counting ? undefined : drawer ? 'Count the cash in the drawer before setting aside the float.' : 'Enter the cash available for change at the start of the shift.'}
      footer={<>
        {counting && <div className="drawer-running-total">Cash including float<strong aria-live="polite">{formatMoney(cash)}</strong></div>}
        <button type="button" className="admin-secondary" disabled={busy} onClick={review ? () => setReview(false) : closeDialog}>{review ? 'Edit count' : 'Done'}</button>
        {drawer && closeHref ? <Link className="admin-primary" href={closeHref}>Settle in Checkout</Link> :
          <button type="submit" form={formId} className="admin-primary" disabled={busy || !ready || (!!drawer && (!canClose || !values.length || (review && !answer)))}>
            {busy ? 'Saving…' : drawer ? review ? 'Close drawer' : 'Review count' : 'Open drawer'}
          </button>}
      </>}>
      <div className={counting ? "drawer-body drawer-counting" : "drawer-body"}>
        {error && <Feedback tone="error">{error}</Feedback>}
        {!ready && !error && <p role="status">Checking drawer status…</p>}
        {ready && <form id={formId} onSubmit={(event) => void submit(event)}>
          {drawer ? <>
            <dl className="drawer-summary">
              {(review || closeHref) && <div><dt>Total system amount</dt><dd>{formatMoney(system)}</dd></div>}
              <div style={{background:'var(--retail-accent-soft)',color:'var(--retail-accent-strong)'}}><dt>Store expenses</dt><dd>{formatMoney(drawer.expenseTotal??0)}</dd></div>
              <div><dt>Opening float</dt><dd>{formatMoney(drawer.openingCash)}</dd></div>
              {review && !closeHref && <div><dt>All cash counted</dt><dd>{formatMoney(cash)}</dd></div>}
              {review && <div><dt>Cash excluding float</dt><dd>{formatMoney(cash - Number(drawer.openingCash))}</dd></div>}
              {review && <div><dt>Card total</dt><dd>{formatMoney(card)}</dd></div>}
            </dl>
            {Number(drawer.expenseTotal)>0 && <small>Do not subtract expenses again from the system amount.</small>}
            {!closeHref && (review ? <fieldset style={{border:'none', padding:0}}>
              <legend>Did you place the opening cash of {formatMoney(drawer.openingCash)} back in the drawer?</legend>
              <p>Both answers allow closing. Your counted total stays the same.</p>
              {['yes','no'].map(value => <label key={value} className="admin-secondary" style={{display:'inline-flex', marginRight:8}}>
                <input type="radio" name="placed" value={value} checked={answer === value} required disabled={busy}
                  onChange={() => setAnswer(value)} /> {value === 'yes' ? 'Yes' : 'No'}
              </label>)}
            </fieldset> : <>
              <section className="cash-count">
                <header>
                  <strong>Include the {formatMoney(drawer.openingCash)} opening float.</strong>{' '}
                  Enter the number of notes or coins. Blanks count as zero.
                </header>
                {[0, 1].map(index => <div key={index} aria-hidden="true"><b>Value</b><b>Quantity</b><b>Subtotal</b></div>)}
                {counts.map(({denomination,count})=><label key={denomination}>
                  <b>{formatMoney(denomination/100)}</b>
                  <input type="number" min="0" max="100000000" step="1" inputMode="numeric" placeholder="0"
                    aria-label={'Quantity of '+formatMoney(denomination/100)} value={quantities[denomination] || ''}
                    onChange={e => setQuantities({...quantities, [denomination]:e.target.value})}/>
                  <span>{formatMoney(count*denomination/100)}</span>
                </label>)}
              </section>
              <div className="drawer-fields">
                <label>Total system amount
                  <input type="number" inputMode="decimal" min="0" max="999999999999.99" step="0.01" required
                    value={system} onChange={event => setSystemOverride(event.target.value)} />
                  <small>Checkout entries total {formatMoney(drawer.systemAmount ?? 0)}. Correct if needed.</small>
                </label>
                <label>Card terminal net total
                <input type="number" inputMode="decimal" min="-9999999999.99" max="9999999999.99" step="0.01" required placeholder="0.00" value={card} onChange={(event) => setCard(event.target.value)} />
              </label></div>
            </>)}
            {!canClose && <Feedback action={onReviewPendingSales && <button type="button" className="admin-secondary" disabled={busy}
              onClick={() => { closeDialog(); onReviewPendingSales(); }}>Review pending sales</button>}>
              {closeHref ? 'Settle the drawer from Checkout.' : onReviewPendingSales
                ? 'Resolve pending sales before closing this drawer.'
                : 'Complete or clear the basket before closing. Checkout also checks for pending sales.'}
            </Feedback>}
          </> : <div className="drawer-fields drawer-fields--opening">
            <label><span><Banknote size={16} aria-hidden="true" /> Opening cash float</span>
              <input type="number" inputMode="decimal" min="0" max="9999999999.99" step="0.01" required placeholder="0.00" value={opening} onChange={(event) => setOpening(event.target.value)} />
              <small>Count the notes and coins available for change. Enter 0 for an empty drawer.</small>
            </label>
          </div>}
        </form>}
        {history.length > 0 && <details className="drawer-history">
          <summary><LockKeyhole size={15} aria-hidden="true" /> Recent settlements</summary>
          {history.map((row) => <div className="drawer-history-row" key={row.id}>
            <span>{new Date(row.closedAt!).toLocaleString(undefined, { timeZone: timezone })}<small>System {row.systemAmount == null ? '—' : formatMoney(row.systemAmount)} · Cash {formatMoney(row.countedCash ?? 0)} · Expenses {formatMoney(row.expenseTotal??0)} · Card {formatMoney(row.countedCard ?? 0)}</small></span>
            {row.openingCashPlaced != null && <span>Float returned · {row.openingCashPlaced ? 'Yes' : 'No'}</span>}
          </div>)}
        </details>}
      </div>
    </AdminModal>
  </>;
}
