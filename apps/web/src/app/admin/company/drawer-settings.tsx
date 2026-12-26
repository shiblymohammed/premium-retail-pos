import { useEffect, useState } from 'react';
import { Banknote, Bell, Plus, Store, X } from 'lucide-react';
import { getData } from '../../dashboard/data';
import { save } from '../../dashboard/operations';
import s from './drawer.module.css';

type Outlet = {
  id: string;
  name: string;
  company: { currency: string };
  drawerDenominations: number[];
  notifyDrawerManager: boolean;
};

export function DrawerSettings({ token }: { token: string }) {
  const [stores, setStores] = useState<Outlet[]>([]);
  const [ids, select] = useState<string[]>([]);
  const [alerts, setAlerts] = useState<boolean>();
  const [notes, setNotes] = useState<number[]>();
  const [value, setValue] = useState('');
  const [message, tell] = useState('Loading outlets…');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getData<Outlet[]>('/pos/drawer-settings', token, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setStores(data);
        select(data.length ? [data[0].id] : []);
        tell(data.length ? '' : 'No active retail outlets.');
      })
      .catch(() => {
        if (!controller.signal.aborted) tell('Could not load outlets.');
      });
    return () => controller.abort();
  }, [token]);

  const selected = stores.filter((store) => ids.includes(store.id));
  const first = selected[0];
  const currency = first?.company.currency;
  const mixedCurrency = selected.some((store) => store.company.currency !== currency);
  const enabled =
    alerts ??
    (selected.every((store) => store.notifyDrawerManager === first.notifyDrawerManager)
      ? first?.notifyDrawerManager
      : undefined);
  const list =
    notes ??
    (selected.every((store) => store.drawerDenominations.join() === first.drawerDenominations.join())
      ? first?.drawerDenominations
      : undefined);
  const cents = Math.round(Number(value) * 100);
  const valid =
    cents > 0 &&
    cents <= 100000000 &&
    Math.abs(cents - Number(value) * 100) < 0.000001 &&
    list &&
    !list.includes(cents) &&
    list.length < 40;
  const dirty = alerts !== undefined || !!notes || !!value;
  const scope = ids.length === 1 ? first.name : ids.length + ' outlets';
  function reset() {
    setValue('');
    setAlerts(undefined);
    setNotes(undefined);
    tell('');
  }
  async function apply() {
    if (!first || busy || value || !dirty) return;
    const patch = {
      ...(alerts !== undefined && { notifyDrawerManager: alerts }),
      ...(notes && { drawerDenominations: notes }),
    };
    setBusy(true);
    try {
      await save(token, '/pos/drawer-settings/bulk', { locationIds: ids, ...patch });
      setStores(stores.map((store) => (ids.includes(store.id) ? { ...store, ...patch } : store)));
      reset();
      tell('Saved for ' + scope + '.');
    } catch (error) {
      tell(error instanceof Error ? error.message : 'Could not save settings.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={s.panel} aria-label="Cash drawer settings" data-update-blocked={dirty || busy}>
      <fieldset className={s.left} disabled={busy || dirty}>
        <div className={s.row}>
          <h2>Retail outlets</h2>
          <span className={s.badge}>{ids.length} selected</span>
        </div>
        <button
          type="button"
          className={s.all}
          onClick={() => {
            select(ids.length === stores.length ? [] : stores.map((o) => o.id));
            tell('');
          }}
        >
          {stores.length && ids.length === stores.length ? 'Clear selection' : 'All outlets'}
        </button>
        <div className={s.stores}>
          {stores.map((o) => (
            <label key={o.id}>
              <input
                type="checkbox"
                checked={ids.includes(o.id)}
                onChange={(e) => {
                  select(e.target.checked ? [...ids, o.id] : ids.filter((id) => id !== o.id));
                  tell('');
                }}
              />
              <Store size={17} />
              <strong>{o.name}</strong>
              <small>{o.company.currency}</small>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className={s.right} disabled={busy}>
        <h2>Cash drawer settings</h2>
        {first ? (
          <>
            <div className={s.group}>
              <div className={s.row}>
                <h3>
                  <Bell size={17} />
                  Manager alerts
                </h3>
                <div className="admin-view-switch">
                  {[true, false].map((flag) => (
                    <button
                      key={String(flag)}
                      type="button"
                      aria-pressed={enabled === flag}
                      onClick={() => {
                        setAlerts(flag);
                        tell('');
                      }}
                    >
                      {flag ? 'On' : 'Off'}
                    </button>
                  ))}
                </div>
              </div>
              <p>
                {enabled === undefined ? 'Settings vary by outlet. ' : ''}Notify outlet managers of cash or card
                differences. Superadmins always receive alerts.
              </p>
            </div>
            <div className={s.group}>
              <h3>
                <Banknote size={19} />
                Notes and coins {mixedCurrency ? '' : '· ' + currency}
              </h3>
              {mixedCurrency ? (
                <p>Select outlets with one currency to edit notes and coins.</p>
              ) : list ? (
                <>
                  <p>These values appear when staff count the drawer.</p>
                  <div className={s.chips}>
                    {list.map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-label={'Remove ' + n / 100}
                        disabled={list.length === 1}
                        onClick={() => {
                          setNotes(list.filter((x) => x !== n));
                          tell('');
                        }}
                      >
                        {n / 100}
                        <X size={13} />
                      </button>
                    ))}
                  </div>
                  <form
                    className={s.add}
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (valid) {
                        setNotes([...list, cents].sort((a, b) => a - b));
                        setValue('');
                      }
                    }}
                  >
                    <input
                      aria-label="New denomination"
                      type="number"
                      step=".01"
                      min=".01"
                      max="1000000"
                      placeholder="New value"
                      value={value}
                      onChange={(e) => {
                        setValue(e.target.value);
                        tell('');
                      }}
                    />
                    <button className="admin-secondary" disabled={!valid}>
                      <Plus size={15} />
                      Add value
                    </button>
                  </form>
                  {value && !valid && (
                    <p>Enter a unique positive amount up to 1,000,000 with up to two decimals. Limit 40 values.</p>
                  )}
                </>
              ) : (
                <>
                  <p>Values differ across outlets. Leave them unchanged or replace all selected sets.</p>
                  <button className="admin-secondary" onClick={() => setNotes(first.drawerDenominations)}>
                    Use values from {first.name}
                  </button>
                </>
              )}
            </div>
            <div className={s.row}>
              <p>{dirty ? 'Save or discard before changing outlets.' : ''}</p>
              {dirty && (
                <button type="button" className="admin-secondary" onClick={reset}>
                  Discard
                </button>
              )}
              <button type="button" className="admin-primary" disabled={!dirty || !!value} onClick={apply}>
                {busy ? 'Saving…' : 'Save for ' + scope}
              </button>
            </div>
          </>
        ) : (
          stores.length > 0 && <p>Choose at least one retail outlet.</p>
        )}
        {message && <p role="status">{message}</p>}
      </fieldset>
    </section>
  );
}
