'use client';

import { DiscountField } from '@/components/admin/discount-field';
import { Feedback } from '@/components/ui/feedback';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  History,
  Info,
  Layers,
  LayoutGrid,
  List,
  Lock,
  Pencil,
  ReceiptText,
  Search,
  ShieldCheck,
  ShoppingCart,
  Split,
  Store,
  Target,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getStoredSession } from '@/lib/auth';
import { PillDropdown } from '@/components/ui/pill-dropdown';
import styles from './discount.module.css';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/+$/, '');

export interface LocationRecord {
  company?: {currency:string};
  id: string;
  name: string;
  type: string;
}

export interface UserRecord {
  discountLimitAmount?:string|number|null;
  id: string;
  name?: string;
  email: string;
  employeeCode?: string;
  employee?: { firstName: string; lastName: string; employeeCode: string } | null;
  permissionOverrides?: Record<string, boolean>;
  role: string;
  isActive: boolean;
  discountLimitPercent: string | number;
  lastReason?: string;
  lastUpdated?: string;
  locationScopes?: Array<{ locationId: string; location?: { name: string } }>;
}

export interface Authority {
  role: string;
  unlimited: boolean;
  discountLimitPercent: string | number | null;
}

interface HistoryEntry {
  id: string;
  when: string;
  userId?: string;
  name: string;
  from: string;
  to: string;
  reason: string;
  by?: string;
}

type Tier = 'none' | 'standard' | 'senior' | 'above';

const roleLabels: Record<string, string> = {
  STORE_MANAGER: 'Store manager',
  CASHIER: 'Cashier',
  STAFF: 'Floor staff',
  CENTRAL_MANAGER: 'Central warehouse',
  WAREHOUSE_MANAGER: 'Warehouse manager',
  SUB_WAREHOUSE_MANAGER: 'Sub-warehouse',
  SUPER_ADMIN: 'Super admin',
  ADMIN: 'Admin',
};

// Match the default checkout roles and honor per-person checkout overrides.
const checkoutRoles = ['ADMIN', 'STORE_MANAGER', 'CASHIER'];
const REASON_CHIPS = ['Assigned a higher checkout limit', 'New checkout user', 'Back to standard limit', 'Quarterly policy review'];

async function errorMessage(response: Response) {
  try {
    const result = await response.json();
    return typeof result.message === 'string' ? result.message : 'Request failed';
  } catch {
    return `Request failed (${response.status})`;
  }
}

// ---------- helpers ----------
const displayName = (u: UserRecord) => u.name || u.email.split('@')[0];
const initials = (name: string) => name.split(/[\s.]+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
const numberOf = (u:UserRecord) => Number(u.discountLimitAmount ?? u.discountLimitPercent);
const display = (v:number,percent:boolean,currency?:string) => percent ? v+'%' : currency
  ? new Intl.NumberFormat('en-US',{style:'currency',currency}).format(v) : v.toFixed(2)+' per bill';
const tierOf = (v: number): Tier => (v === 0 ? 'none' : v <= 5 ? 'standard' : v <= 10 ? 'senior' : 'above');
const TIER_CLASS: Record<Tier, string> = { none: styles.tierNone, standard: styles.tierStandard, senior: styles.tierStandard, above: styles.tierHigh };
const STATUS_CLASS: Record<Tier, string> = { none: styles.statusNone, standard: styles.statusStandard, senior: styles.statusSenior, above: styles.statusAbove };

const todayLabel = () => new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-');

// ---------- icons ----------
const ICON_COMPONENTS: Partial<Record<string, LucideIcon>> = {
  cashier: ShoppingCart,
  target: Target,
  up: TrendingUp,
  down: TrendingDown,
  shield: ShieldCheck,
  history: History,
  layers: Layers,
  search: Search,
  store: Store,
  user: UserRound,
  more: Ellipsis,
  close: X,
  check: Check,
  info: Info,
  alert: TriangleAlert,
  lock: Lock,
  copy: Copy,
  split: Split,
  receipt: ReceiptText,
  edit: Pencil,
  chevron: ChevronDown,
  grid: LayoutGrid,
  list: List,
};

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const Glyph = ICON_COMPONENTS[name];
  return Glyph ? <Glyph size={size} strokeWidth={1.8} aria-hidden="true" /> : null;
}

// ---------- right-side panel ----------
function Drawer({ head, onClose, footer, children, label }: { head: React.ReactNode; onClose: () => void; footer: React.ReactNode; children: React.ReactNode; label: string }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className={styles.backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className={styles.drawer} role="dialog" aria-modal="true" aria-label={label}>
        <header className={styles.drawerHead}>
          {head}
          <button ref={closeRef} type="button" className={styles.closeButton} onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button>
        </header>
        <div className={styles.drawerBody}>{children}</div>
        <footer className={styles.drawerFoot}>{footer}</footer>
      </aside>
    </div>
  );
}


export default function DiscountLimitsAdmin() {
  // Session & authority from the authenticated API
  const [token, setToken] = useState('');
  const [actorEmail, setActorEmail] = useState('');
  // Keep privileged authority hidden until the API confirms the current role.
  const [authority, setAuthority] = useState<Authority>({ role: '', unlimited: false, discountLimitPercent: 0 });

  // Data
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [directoryStatus, setDirectoryStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [retry, setRetry] = useState(0);
  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [locationFilter, setLocationFilter] = useState('ALL');
  const [menuFor, setMenuFor] = useState<string | null>(null);

  // Feedback
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Panels
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [newLimit, setNewLimit] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkStore, setBulkStore] = useState('ALL');
  const [bulkInput, setBulkInput] = useState('');
  const [bulkReason, setBulkReason] = useState('Quarterly operational discount policy update');

  useEffect(() => {
    const session = getStoredSession();
    if (!session?.accessToken) {
      setDirectoryStatus('error');
      setError('Sign in again to load discount limits.');
      return;
    }
    setActorEmail(session.user.email);
    setToken(session.accessToken);
    setDirectoryStatus('loading');
    setError('');
    const controller = new AbortController();
    const options = {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      cache: 'no-store' as const,
      signal: controller.signal,
    };
    void Promise.all([
      fetch(`${API_BASE}/users/me/discount-limit`, options),
      fetch(`${API_BASE}/users?isActive=true`, options),
      fetch(`${API_BASE}/locations?isActive=true`, options),
    ]).then(async ([authRes, usersRes, locsRes]) => {
      const failed = [authRes, usersRes, locsRes].find((response) => !response.ok);
      if (failed) throw new Error(await errorMessage(failed));
      const [authData, usersData, locsData] = await Promise.all([authRes.json(), usersRes.json(), locsRes.json()]);
      if (controller.signal.aborted) return;
      setAuthority(authData.data);
      setUsers(usersData.data.map((user: UserRecord) => ({
        ...user,
        name: user.employee ? `${user.employee.firstName} ${user.employee.lastName}`.trim() : user.name,
        employeeCode: user.employee?.employeeCode ?? user.employeeCode,
      })));
      setLocations(locsData.data);
      setDirectoryStatus('ready');
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setDirectoryStatus('error');
      setError(cause instanceof Error ? cause.message : 'Could not load discount limits.');
    });
    return () => controller.abort();
  }, [retry]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('[data-row-menu]')) setMenuFor(null); };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, []);

  // ---------- who may change limits (same rules as the API) ----------
  const viewerRole = authority.role;
  const canManage = viewerRole === 'SUPER_ADMIN';
  const [percent,setPercent] = useState(false);
  const maximumAuthority = percent ? 100 : 9999999999.99;
  function currencyOf(user?:UserRecord) {
    const codes = new Set(locations.filter(l=>!user || user.locationScopes?.some(s=>s.locationId===l.id)).map(l=>l.company?.currency));
    return codes.size===1 ? [...codes][0] : undefined;
  }
  const labelOf = (u:UserRecord) => display(numberOf(u),u.discountLimitAmount == null,currencyOf(u));

  const locationMap = useMemo(() => new Map(locations.map((l) => [l.id, l.name])), [locations]);
  const storesOf = useCallback(
    (u: UserRecord) => (u.locationScopes || []).map((s) => s.location?.name || locationMap.get(s.locationId) || s.locationId).filter(Boolean),
    [locationMap],
  );

  const checkoutUsers = useMemo(() => users.filter((user) =>
    user.isActive && user.role !== 'SUPER_ADMIN' &&
      (user.permissionOverrides?.['sales.checkout'] ?? checkoutRoles.includes(user.role)),
  ), [users]);
  const retailStores = locations.filter((l) => l.type === 'RETAIL_STORE');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return checkoutUsers.filter((u) => {
      const searchOk = !q || displayName(u).toLowerCase().includes(q) || u.email.toLowerCase().includes(q) || (u.employeeCode || '').toLowerCase().includes(q);
      const locOk = locationFilter === 'ALL' || (u.locationScopes || []).some((s) => s.locationId === locationFilter);
      return searchOk && locOk;
    });
  }, [checkoutUsers, search, locationFilter]);
  const filtersActive = search.trim() !== '' || locationFilter !== 'ALL';
  const resetFilters = () => { setSearch(''); setLocationFilter('ALL'); };

  const kpis = useMemo(() => {

    const storeCount = new Set(checkoutUsers.flatMap((u) => (u.locationScopes || []).map((s) => s.locationId))).size;
    return { count: checkoutUsers.length, storeCount };
  }, [checkoutUsers]);

  // ---------- saving ----------
  /** Saves one limit through the API; never report a local-only change as persisted. */
  const saveLimit = async (u: UserRecord, value: number, why: string): Promise<string | null> => {
    if (!token) return 'Sign in again before changing discount limits.';
    {
      try {
        const res = await fetch(`${API_BASE}/users/${u.id}/discount-limit`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ [percent?'discountLimitPercent':'discountLimitAmount']: value, reason: why }),
        });
        if (!res.ok) return await errorMessage(res);
      } catch {
        return 'Could not reach the server. Nothing was changed.';
      }
    }
    const from = labelOf(u);
    setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, discountLimitAmount: percent ? null : value, discountLimitPercent: percent ? value : 0, lastReason: why, lastUpdated: todayLabel() } : item)));
    setHistory((prev) => [{ id: `h${Date.now()}-${u.id}`, when: 'Just now', userId: u.id, name: displayName(u), from, to: display(value,percent,currencyOf(u)), reason: why, by: actorEmail }, ...prev]);
    return null;
  };

  const viewing = checkoutUsers.find((u) => u.id === viewingId) ?? null;
  const openPerson = (u: UserRecord) => {
    setViewingId(u.id);
    setPercent(u.discountLimitAmount == null); setNewLimit(String(numberOf(u)));
    setReason('');
    setFormError('');
    setMenuFor(null);
  };
  const closePerson = useCallback(() => setViewingId(null), []);

  const validLimit = (raw: string) => {
    const value = Number(raw);
    if (raw === '' || !Number.isFinite(value) || value < 0 || value > maximumAuthority) {
      return percent ? 'Enter a percentage from 0 to 100.' : 'Enter a valid non-negative amount.';
    }
    if (Math.abs(Math.round(value*100)-value*100)>0.000001) return 'Use at most two decimal places.';
    return '';
  };

  const submitPerson = async (e: FormEvent) => {
    e.preventDefault();
    if (!viewing) return;
    const problemText = validLimit(newLimit);
    if (problemText) return setFormError(problemText);
    if (reason.trim().length < 3) return setFormError('Write a short reason (at least 3 characters). It is saved with the change.');
    const value = Number(newLimit);
    setSaving(true);
    const problem = await saveLimit(viewing, value, reason.trim());
    setSaving(false);
    if (problem) return setFormError(problem);
    setViewingId(null);
    setToast(value === 0 ? `${displayName(viewing)} can no longer give discounts.` : `${displayName(viewing)} can now give up to ${display(value,percent,currencyOf(viewing))} off a bill.`);
  };


  const copySummary = (u: UserRecord) => {
    setMenuFor(null);
    const stores = storesOf(u).join(', ') || 'No store';
    const text = `${displayName(u)} · ${roleLabels[u.role] ?? u.role} · Discount limit ${labelOf(u)} per bill · ${stores}`;
    void navigator.clipboard?.writeText(text);
    setToast(`Copied ${displayName(u)}'s discount summary.`);
  };

  // ---------- set limits for checkout users ----------
  const bulkTargets = checkoutUsers.filter((u) => bulkStore === 'ALL' || (u.locationScopes || []).some((s) => s.locationId === bulkStore));
  const bulkValue = Number(bulkInput);
  const submitBulk = async (e: FormEvent) => {
    e.preventDefault();
    const problemText = validLimit(bulkInput);
    if (problemText) return setFormError(problemText);
    if (bulkReason.trim().length < 3) return setFormError('Write a short reason (at least 3 characters).');
    const toChange = bulkTargets.filter((u) => numberOf(u) !== bulkValue || (u.discountLimitAmount == null) !== percent);
    if (toChange.length === 0) return setFormError(`These users already have ${display(bulkValue,percent,currencyOf())}.`);
    setSaving(true);
    const failures: string[] = [];
    for (const u of toChange) {
      const problem = await saveLimit(u, bulkValue, bulkReason.trim());
      if (problem) failures.push(`${displayName(u)} (${problem})`);
    }
    setSaving(false);
    setBulkOpen(false);
    const done = toChange.length - failures.length;
    if (done) setToast(`Updated ${done} ${done === 1 ? 'user' : 'users'} to ${display(bulkValue,percent,currencyOf())}.`);
    if (failures.length) setError(`Not changed: ${failures.join('; ')}`);
  };
  const openBulk = () => { setFormError(''); setPercent(false); setBulkInput(''); setBulkOpen(true); };
  const closeBulk = useCallback(() => setBulkOpen(false), []);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);
  const storeUserCount = (id: string) => checkoutUsers.filter((u) => id === 'ALL' || (u.locationScopes || []).some((s) => s.locationId === id)).length;

  const rowMenu = (u: UserRecord) => (
    <>
      <button type="button" className={styles.iconButton} aria-label={`More options for ${displayName(u)}`} aria-expanded={menuFor === u.id} onClick={() => setMenuFor(menuFor === u.id ? null : u.id)}>
        <Icon name="more" size={16} />
      </button>
      {menuFor === u.id && (
        <div className={styles.menu} role="menu">
          <button type="button" role="menuitem" onClick={()=>openPerson(u)}>Review limit</button>
          <button type="button" role="menuitem" onClick={() => copySummary(u)}><span>Copy summary</span><Icon name="copy" size={14} /></button>
        </div>
      )}
    </>
  );

  // ---------- numbers for the three stat cards ----------
  const STORE_COLORS = ['#3e64a0', '#6f8fc4', '#a9bee0', '#cfdcef'];
  const storeBreak = retailStores
    .map((s) => ({ id: s.id, name: s.name, count: checkoutUsers.filter((u) => (u.locationScopes || []).some((x) => x.locationId === s.id)).length }))
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count);
  const amountCount = checkoutUsers.filter(u=>u.discountLimitAmount != null).length;
  const recent = history.slice(0, 5);

  return (
    <div className={`${styles.page} app-page`}>
      <header className={styles.header}>
        <div>
          <h1>Discount Limits</h1>
          <p>Set the maximum discount per bill for users with checkout access.</p>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.ghostButton} onClick={() => setHistoryOpen(true)}><Icon name="history" size={16} /> History</button>
          {canManage && <button type="button" className={styles.primaryButton} disabled={!checkoutUsers.length} onClick={openBulk}><Icon name="layers" size={16} /> Set for all checkout users</button>}
        </div>
      </header>

      {!canManage && (
        <div className={styles.readOnly}><Icon name="lock" size={16} /><span>You can view limits here. Only a Super Admin can change them.</span></div>
      )}
      {error && <Feedback tone="error" onDismiss={() => setError('')} action={directoryStatus === 'error' &&
        <button type="button" className="admin-secondary" onClick={() => setRetry((value) => value + 1)}>Retry</button>}>{error}</Feedback>}

      {/* Stat cards, same pattern as the Dashboard */}
      <section className={styles.statsGrid}>
        <div className={`${styles.statCard} ${styles.statTeal}`}>
          <div className={styles.statMain}>
            <div className={styles.statHead}><span className={styles.statIcon}><Icon name="cashier" size={16} /></span><h3>Checkout users</h3></div>
            <div>
              <div className={styles.statValue}>{kpis.count}</div>
              <div className={styles.statMeta}><span className={styles.deltaBlue}>{kpis.storeCount} {kpis.storeCount === 1 ? 'store' : 'stores'}</span></div>
            </div>
          </div>
          <div className={styles.miniChart}>
            <span className={styles.miniCaption}>Checkout users by store</span>
            <div className={styles.splitBar}>
              {storeBreak.map((s, i) => <i key={s.id} style={{ flex: s.count, background: STORE_COLORS[i % STORE_COLORS.length] }} />)}
            </div>
            <ul className={styles.legend}>
              {storeBreak.slice(0, 3).map((s, i) => (
                <li key={s.id}><i style={{ background: STORE_COLORS[i % STORE_COLORS.length] }} /><span>{s.name.replace(' Retail Store', '').replace(' Store', '')}</span><b>{s.count}</b></li>
              ))}
            </ul>
          </div>
        </div>
        {[{title:'Amount limits',count:amountCount,style:styles.statViolet},{title:'Percentage limits',count:checkoutUsers.length-amountCount,style:styles.statGreen}].map(card=>
          <div key={card.title} className={styles.statCard+' '+card.style}>
            <div className={styles.statMain}><div className={styles.statHead}><h3>{card.title}</h3></div>
              <div className={styles.statValue}>{card.count}</div>
              <div className={styles.statMeta}>Checkout users</div>
            </div>
          </div>
        )}
      </section>

      <div className={styles.mainGrid}>
        {/* Checkout users */}
        <section className={styles.listCard}>
          <div className={styles.listHeader}>
            <div>
              <h2>Checkout users <span className={styles.countChip}>{filtered.length}</span></h2>
            </div>
            <div className={styles.toolbarRight}>
              <PillDropdown heading="Store" ariaLabel="Filter by store" icon={<Icon name="store" size={14} />} value={locationFilter} options={[{ value: 'ALL', label: 'All stores' }, ...retailStores.map((l) => ({ value: l.id, label: l.name }))]} onChange={setLocationFilter} />
              <label className={styles.search}>
                <Icon name="search" size={15} />
                <input type="search" placeholder="Search by name, email or code…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search checkout users" />
              </label>
            </div>
          </div>

          {directoryStatus === 'loading' ? <p role="status">Loading checkout users…</p>
            : directoryStatus === 'error' ? <p>Checkout users could not be loaded.</p>
            : filtered.length === 0 ? (
            <div className={styles.empty}>
              <strong>{checkoutUsers.length ? 'No matching users' : 'No checkout users'}</strong>
              <span>{checkoutUsers.length ? 'Try another name or store.' : 'Give a user checkout access in Permissions to manage their discount limit here.'}</span>
              {filtersActive && <button type="button" className={styles.linkButton} onClick={resetFilters}>Clear search</button>}
            </div>
          ) : (
            <>
              <div className={styles.boxHead}><span>User</span><span>Limit</span><span className={styles.hideNarrow}>Last change</span><span /></div>
              <ul className={styles.boxRows}>
                {filtered.map((u) => {
                  const v = numberOf(u);
                  const tier = tierOf(v);
                  const stores = storesOf(u);
                  return (
                    <li key={u.id} className={styles.boxRow} onClick={() => openPerson(u)} onKeyDown={(e) => { if (e.key === 'Enter') openPerson(u); }} tabIndex={0}>
                      <div className={styles.person}>
                        <span className={`${styles.avatar} ${styles.avCashier}`}>{initials(displayName(u))}</span>
                        <div style={{ minWidth: 0 }}>
                          <strong>{displayName(u)}</strong>
                          <small>{roleLabels[u.role] ?? u.role} · {stores[0] || 'No store'}{stores.length > 1 ? ` +${stores.length - 1}` : ''}</small>
                        </div>
                      </div>
                      <div className={styles.limitCell}>
                        <span className={`${styles.bigPct} ${STATUS_CLASS[tier]}`}>{labelOf(u)}</span>
                        <div>
                          <small>{v ? 'Maximum per bill' : 'Full price only'}</small>
                        </div>
                      </div>
                      <div className={`${styles.lastChange} ${styles.hideNarrow}`} title={u.lastReason}>
                        <b>{u.lastUpdated || '—'}</b>
                        <span>{u.lastReason || 'No changes yet'}</span>
                      </div>
                      <div className={styles.actions} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} data-row-menu>
                        <button type="button" className={`${styles.ghostButton} ${styles.smallButton}`} onClick={() => openPerson(u)}>
                          {canManage ? <><Icon name="edit" size={13} /> Change</> : 'View'}
                        </button>
                        {rowMenu(u)}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>

        {/* Side column */}
        <div className={styles.sideCol}>
          <section className={styles.sideCard}>
            <div className={styles.sideHead}>
              <div><h2>Recent changes</h2><p>Every change is saved with a reason.</p></div>
              <button type="button" className={`${styles.primaryButton} ${styles.smallButton}`} onClick={() => setHistoryOpen(true)}>View all</button>
            </div>
            {recent.length ? (
              <ul className={styles.changeList}>
                {recent.map((h) => {
                  return (
                    <li key={h.id}>
                      <span className={styles.changeIcon}><Icon name="edit" size={15} /></span>
                      <div style={{ minWidth: 0 }}>
                        <div className={styles.changeTop}><strong>{h.name}</strong><b>{h.from} <ArrowRight size="1em" className="inline-icon" aria-hidden="true" /> {h.to}</b></div>
                        <span title={h.reason}>{h.reason}</span>
                        <small>{h.when}</small>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className={styles.noHistory}>No changes yet.</p>
            )}
          </section>

          <section className={styles.sideCard}>
            <div className={styles.sideHead}><div><h2>How it works</h2><p>Checked by the till when a sale is finished.</p></div></div>
            <ul className={styles.rules}>
              <li><i><Icon name="receipt" size={15} /></i><div><strong>One limit per bill</strong><span>All discounts on a bill together must stay within it.</span></div></li>
              <li><i><Icon name="split" size={15} /></i><div><strong>Item or bill discount</strong><span>A bill can use one kind, not both.</span></div></li>
              <li><i><Icon name="lock" size={15} /></i><div><strong>Over the limit is blocked</strong><span>The till stops the sale straight away.</span></div></li>
            </ul>
          </section>
        </div>
      </div>

      {/* User limit panel */}
      {viewing && (() => {
        const current = numberOf(viewing);
        const tier = tierOf(current);
        const next = Number(newLimit);
        const changed = newLimit !== '' && Number.isFinite(next) && (next !== current || percent !== (viewing.discountLimitAmount == null));
        const personHistory = history.filter((h) => h.userId === viewing.id);
        const stores = storesOf(viewing);
        return (
          <Drawer
            label={`Discount limit for ${displayName(viewing)}`}
            onClose={closePerson}
            head={<>
              <span className={`${styles.avatar} ${styles.avCashier}`}>{initials(displayName(viewing))}</span>
              <div><h2>{displayName(viewing)}</h2><p>{roleLabels[viewing.role] ?? viewing.role} · {viewing.employeeCode || viewing.email}</p></div>
            </>}
            footer={canManage ? (
              <>
                <button type="button" className={styles.ghostButton} onClick={closePerson}>Cancel</button>
                <button type="submit" form="limit-form" className={styles.primaryButton} disabled={saving || !changed || reason.trim().length < 3}>{saving ? 'Saving…' : 'Save change'}</button>
              </>
            ) : (
              <><small><Icon name="lock" size={14} /> View only</small><button type="button" className={styles.primaryButton} onClick={closePerson}>Close</button></>
            )}
          >
            <div className={`${styles.hero} ${TIER_CLASS[tier]}`}>
              <div className={styles.heroValue}>{labelOf(viewing)}</div>
              <div className={styles.heroText}><span>Current limit per bill</span>
              </div>
            </div>

            {canManage ? (
              <form id="limit-form" className={styles.section} onSubmit={submitPerson} style={{ gap: 20 }}>
                <DiscountField value={newLimit} percent={percent} currency={currencyOf(viewing)} disabled={saving}
                  change={(mode,v)=>{setPercent(mode); setNewLimit(v); setFormError('');}}/>
                {changed && (
                  <div className={styles.change}>
                    <b>{labelOf(viewing)}</b><span className={styles.arrow}><ArrowRight size="1em" className="inline-icon" aria-hidden="true" /></span><b className={percent !== (viewing.discountLimitAmount == null) ? '' : next > current ? styles.up : styles.down}>{display(next,percent,currencyOf(viewing))}</b>

                  </div>
                )}
                <label className={styles.field}>
                  <span>Reason for the change <em>required, saved in the history</em></span>
                  <textarea value={reason} maxLength={500} placeholder="e.g. Assigned a higher checkout limit" onChange={(e) => { setReason(e.target.value); setFormError(''); }} />
                </label>
                <div className={styles.reasonChips}>
                  {REASON_CHIPS.map((r) => <button key={r} type="button" onClick={() => setReason(r)}>{r}</button>)}
                </div>

                {formError && <p className={styles.error}><Icon name="alert" size={15} /> {formError}</p>}
              </form>
            ) : (
              <div className={styles.infoBox}><Icon name="lock" size={16} /><span>Only a Super Admin can change discount limits.</span></div>
            )}

            <div className={styles.section}>
              <p className={styles.sectionLabel}>Details</p>
              <div className={styles.details}>
                <div><small>Email</small><b title={viewing.email}>{viewing.email}</b></div>
                <div><small>Status</small><b>{viewing.isActive ? 'Active' : 'Inactive'}</b></div>
                <div><small>Store</small><b title={stores.join(', ')}>{stores.join(', ') || 'No store'}</b></div>
                <div><small>Last changed</small><b>{viewing.lastUpdated || '—'}</b></div>
              </div>
            </div>

            <div className={styles.section}>
              <p className={styles.sectionLabel}>History</p>
              {personHistory.length ? (
                <ul className={styles.history}>
                  {personHistory.map((h) => (
                    <li key={h.id}>
                      <span className={styles.historyIcon}><Icon name="history" size={15} /></span>
                      <div style={{ minWidth: 0 }}><strong>{h.reason}</strong><span>{h.when}{h.by ? ` · by ${h.by}` : ''}</span></div>
                      <div className={styles.delta}><b>{h.from} <ArrowRight size="1em" className="inline-icon" aria-hidden="true" /> {h.to}</b></div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.noHistory}>{viewing.lastReason ? `Last note: “${viewing.lastReason}”` : 'No changes recorded yet.'}</p>
              )}
            </div>
          </Drawer>
        );
      })()}

      {/* Set for all checkout users panel */}
      {bulkOpen && (
        <Drawer
          label="Set a limit for checkout users"
          onClose={closeBulk}
          head={<><span className={styles.headIcon}><Icon name="layers" /></span><div><h2>Set for all checkout users</h2><p>Apply the same limit to all checkout users or to those assigned to one store.</p></div></>}
          footer={<>
            <button type="button" className={styles.ghostButton} onClick={closeBulk}>Cancel</button>
            <button type="submit" form="bulk-form" className={styles.primaryButton} disabled={saving || bulkTargets.length === 0}>{saving ? 'Saving…' : `Apply to ${bulkTargets.length} ${bulkTargets.length === 1 ? 'user' : 'users'}`}</button>
          </>}
        >
          <form id="bulk-form" className={styles.section} onSubmit={submitBulk} style={{ gap: 20 }}>
            <div className={styles.section}>
              <p className={styles.sectionLabel}>Choose stores</p>
              <div className={styles.roleChoices}>
                {[{ id: 'ALL', name: 'All stores' }, ...retailStores].map((s) => (
                  <button key={s.id} type="button" className={`${styles.roleChoice} ${bulkStore === s.id ? styles.roleChoiceOn : ''}`} onClick={() => { setBulkStore(s.id); setFormError(''); }} aria-pressed={bulkStore === s.id}>
                    <strong>{s.name}</strong>
                    <small>{storeUserCount(s.id)} {storeUserCount(s.id) === 1 ? 'user' : 'users'}</small>
                  </button>
                ))}
              </div>
            </div>
            <DiscountField value={bulkInput} percent={percent} currency={currencyOf()} disabled={saving}
              change={(mode,v)=>{setPercent(mode); setBulkInput(v); setFormError('');}}/>
            <label className={styles.field}>
              <span>Reason <em>required, saved for each user</em></span>
              <textarea value={bulkReason} maxLength={500} onChange={(e) => { setBulkReason(e.target.value); setFormError(''); }} />
            </label>
            <div className={styles.section}>
              <p className={styles.sectionLabel}>Who will change</p>
              {bulkTargets.length ? (
                <div className={styles.affected}>
                  {bulkTargets.map((u) => {
                    const from = numberOf(u);
                    const same = bulkInput !== '' && from === bulkValue && percent === (u.discountLimitAmount == null);
                    return (
                      <div key={u.id}>
                        <span>{displayName(u)} <small>· {storesOf(u)[0] || 'No store'}</small></span>
                        <small>{same ? `Already ${labelOf(u)}` : <>{labelOf(u)} <ArrowRight size="1em" className="inline-icon" aria-hidden="true" /> {bulkInput === '' ? '…' : display(bulkValue,percent,currencyOf(u))}</>}</small>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className={styles.noHistory}>There are no checkout users in this store.</p>
              )}
            </div>
            {formError && <p className={styles.error}><Icon name="alert" size={15} /> {formError}</p>}
          </form>
        </Drawer>
      )}

      {/* Change history panel */}
      {historyOpen && (
        <Drawer
          label="Change history"
          onClose={closeHistory}
          head={<><span className={styles.headIcon}><Icon name="history" /></span><div><h2>Change history</h2><p>Every limit change, newest first. Changes can&apos;t be edited or deleted.</p></div></>}
          footer={<button type="button" className={styles.primaryButton} onClick={closeHistory}>Close</button>}
        >
          <div className={styles.infoBox}><Icon name="info" size={16} /><span>For each change the system keeps the old limit, the new limit, who made it, when, and the reason.</span></div>
          {history.length ? (
            <ul className={styles.history}>
              {history.map((h) => (
                <li key={h.id}>
                  <span className={`${styles.avatar} ${styles.avCashier}`}>{initials(h.name)}</span>
                  <div style={{ minWidth: 0 }}><strong>{h.name}</strong><span title={h.reason}>{h.reason}</span></div>
                  <div className={styles.delta}><b>{h.from} <ArrowRight size="1em" className="inline-icon" aria-hidden="true" /> {h.to}</b><em>{h.when}</em></div>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.noHistory}>No changes made in this session yet. Older changes are kept in the server&apos;s audit log.</p>
          )}
        </Drawer>
      )}

      {toast && <Feedback toast tone="success">{toast}</Feedback>}
    </div>
  );
}
