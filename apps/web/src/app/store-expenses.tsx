'use client';
import { useState, useEffect, useRef, type FormEvent } from 'react';
import { ReceiptText, Banknote, History, Plus, CheckCircle2 } from 'lucide-react';
import { AdminModal } from '@/components/admin/admin-modal';
import s from './store-expenses.module.css';

type Expense = {
  id: string;
  createdAt: string;
  category: string;
  description: string;
  receipt?: string;
  amount: string;
  voidedAt?: string;
  voidReason?: string;
  reviewer?: { email: string };
};
type Drawer = { id: string; own: boolean; operator: string; total: string; expenses: Expense[] };
type Data = { canVoid: boolean; drawers: Drawer[] };
type Props = {
  api: string;
  token: string;
  locationId: string;
  store: string;
  timezone?: string;
  currency: string;
  money: (amount: string | number) => string;
  close: () => void;
  changed: () => void;
};

export function StoreExpenses({
  api,
  token,
  locationId,
  store,
  timezone,
  currency,
  money,
  close,
  changed,
}: Props) {
  const [data, setData] = useState<Data>();
  const [history, showHistory] = useState(false);
  const [selected, select] = useState<Expense>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [refresh, reload] = useState(0);
  const requestId = useRef('');
  const url = api + '/pos/cash-drawer/expenses';
  const query = '?locationId=' + encodeURIComponent(locationId);
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url + query, {
      headers: { Authorization: 'Bearer ' + token },
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw Error(json.message || 'Unable to load expenses.');
        if (!controller.signal.aborted) setData(json.data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [url, query, token, refresh]);
  const own = data?.drawers.find((d) => d.own);
  const activity = history || !own;
  const entries = (data?.drawers ?? [])
    .flatMap((d) => d.expenses.map((e) => ({ ...e, operator: d.operator, own: d.own })))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  function switchTab(view: boolean) {
    showHistory(view);
    select(undefined);
    setError('');
    setSuccess('');
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (!selected && !own)) return;
    const fields = new FormData(event.currentTarget);
    const value = (key: string) => String(fields.get(key) ?? '').trim();
    if (!value(selected ? 'reason' : 'description')) {
      setError('Enter a reason before continuing.');
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      if (!selected && !requestId.current) requestId.current = crypto.randomUUID();
      const body = selected
        ? { id: selected.id, reason: value('reason') }
        : {
            id: requestId.current,
            drawerId: own!.id,
            category: value('category'),
            amount: Number(value('amount')),
            description: value('description'),
            receipt: value('receipt') || undefined,
          };
      const response = await fetch(url + (selected ? '/void' : '') + query, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.message || 'Could not save expense.');
      setSuccess(
        selected ? 'Expense voided. The original entry is in history.' : 'Expense recorded in your drawer.',
      );
      requestId.current = '';
      select(undefined);
      showHistory(true);
      setData(undefined);
      reload((n) => n + 1);
      changed();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check expense history before retrying.');
    } finally {
      setBusy(false);
    }
  }
  const dismiss = () => {
    if (!busy) close();
  };
  return (
    <AdminModal
      isOpen
      onClose={dismiss}
      title={selected ? 'Void expense' : 'Store expenses'}
      subtitle={store + ' · ' + currency}
      badgeIcon={<ReceiptText size={21} />}
      maxWidth="570px"
      footer={
        <>
          <button className="admin-secondary" disabled={busy} onClick={selected ? () => switchTab(true) : dismiss}>
            {selected ? 'Back' : 'Close'}
          </button>
          {data && (selected || !activity) && (
            <button type="submit" form="expense-form" disabled={busy} className="admin-primary">
              {busy ? 'Saving…' : selected ? 'Confirm void' : 'Record expense'}
            </button>
          )}
        </>
      }
    >
      <div className={s.body}>
        {success && (
          <div className={s.success} role="status">
            <CheckCircle2 size={17} />
            {success}
          </div>
        )}
        {error && (
          <div className={s.error} role="alert">
            {error}{' '}
            {!data && (
              <button
                className="admin-secondary"
                onClick={() => {
                  setError('');
                  reload((n) => n + 1);
                }}
              >
                Retry
              </button>
            )}
          </div>
        )}
        {!data && !error && <div role="status">Loading expenses…</div>}
        {data && !selected && (
          <>
            {own ? (
              <div className={s.total}>
                <Banknote size={24} />
                <div>
                  <small>Your drawer · Store expenses</small>
                  <strong>{money(own.total)}</strong>
                </div>
              </div>
            ) : (
              <p>Open your cash drawer to record expenses.</p>
            )}
            {own && (
              <div className={s.tabs}>
                <button disabled={busy} aria-pressed={!activity} onClick={() => switchTab(false)}>
                  <Plus size={16} />
                  New expense
                </button>
                <button disabled={busy} aria-pressed={activity} onClick={() => switchTab(true)}>
                  <History size={16} />
                  {data.canVoid ? 'Outlet history' : 'History'} · {entries.length}
                </button>
              </div>
            )}
            {own && (
              <form id="expense-form" hidden={activity} onSubmit={submit}>
                <fieldset disabled={busy} className={s.fields}>
                  <div className={s.pair}>
                    <label>
                      Category
                      <select name="category">
                        {['Stationery', 'Cleaning', 'Transportation', 'Maintenance', 'Food', 'Other'].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Amount ({currency})
                      <input
                        name="amount"
                        required
                        type="number"
                        min="0.01"
                        max="9999999999.99"
                        step="0.01"
                        inputMode="decimal"
                        placeholder="0.00"
                      />
                    </label>
                  </div>
                  <label>
                    Description
                    <textarea
                      name="description"
                      required
                      rows={2}
                      maxLength={300}
                      placeholder="What did you buy?"
                    />
                  </label>
                  <label>
                    Receipt number (optional)
                    <input name="receipt" maxLength={80} placeholder="e.g. R-1024" />
                  </label>
                  <small>Use cash sales from this drawer only. Keep the opening cash aside.</small>
                </fieldset>
              </form>
            )}
            {activity && (
              <>
                <small>
                  {data.canVoid ? 'All open drawers at this outlet' : 'Your current shift'} · Voided expenses are
                  excluded from totals.
                </small>
                {!entries.length && <p>No expenses recorded.</p>}
                {entries.map((e) => (
                  <article key={e.id} className={s.item}>
                    <div>
                      <b>{e.category}</b>
                      <strong>{e.voidedAt ? <s>{money(e.amount)}</s> : money(e.amount)}</strong>
                    </div>
                    <p>{e.description}</p>
                    <small>
                      {e.own ? 'You' : e.operator} ·{' '}
                      {new Date(e.createdAt).toLocaleString(undefined, { timeZone: timezone })}
                      {e.receipt ? ' · ' + e.receipt : ''}
                    </small>
                    {e.voidedAt ? (
                      <small>
                        Voided by {e.reviewer?.email} · {e.voidReason}
                      </small>
                    ) : (
                      data.canVoid && (
                        <button
                          className="admin-secondary"
                          onClick={() => {
                            setSuccess('');
                            setError('');
                            select(e);
                          }}
                        >
                          Void expense
                        </button>
                      )
                    )}
                  </article>
                ))}
              </>
            )}
          </>
        )}
        {selected && (
          <form id="expense-form" onSubmit={submit}>
            <fieldset className={s.fields} disabled={busy}>
              <article className={s.item}>
                <div>
                  <b>{selected.category}</b>
                  <strong>{money(selected.amount)}</strong>
                </div>
                <p>{selected.description}</p>
              </article>
              <label>
                Reason for voiding
                <textarea name="reason" maxLength={300} required rows={3} placeholder="Explain the correction" />
              </label>
              <small>Return the cash to the drawer. This entry will stay in history.</small>
            </fieldset>
          </form>
        )}
      </div>
    </AdminModal>
  );
}
