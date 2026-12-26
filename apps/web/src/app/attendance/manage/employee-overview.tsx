'use client';
import {useEffect,useMemo,useState} from 'react';
import {Pencil,X,ChevronLeft,ChevronRight} from 'lucide-react';
import {getStoredSession} from '@/lib/auth';
import styles from './oversight.module.css';

const API = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/+$/, '');

export async function attendanceRequest<T>(route: string, signal?: AbortSignal, body?: object): Promise<T> {
  const token = getStoredSession()?.accessToken;
  if (!token) throw new Error('Sign in again to access attendance.');
  const response = await fetch(API + route, {
    cache: 'no-store', signal,
    method: body ? 'PATCH' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const { data, message } = await response.json();
  if (!response.ok) throw new Error(message || 'Could not load attendance.');
  return data;
}

export type ReportEntry = {
  scheduled: boolean; leave?:boolean; missed: boolean;
  date: string; clockInAt: string | null; clockOutAt: string | null;
  targetStartTime: string | null; isLate: boolean; workMinutes: number; breakMinutes?: number; overtimeMinutes?: number; earlyMinutes?: number;
};
export type AttendanceRow = {
  employee: { id: string; name: string; employeeCode: string };
  scheduled: boolean; leave?:boolean;
  status: 'NOT_STARTED' | 'WORKING' | 'COMPLETED';
  workMinutes?: number;
  breakMinutes?: number;
  earlyMinutes?: number;
  overtimeMinutes?: number;
  onBreak?: boolean;
  clockInId: string | null;
  clockOutId: string | null;
  clockInAt: string | null;
  clockOutAt: string | null;
  isLate: boolean;
  targetStartTime: string | null;
  targetEndTime?: string | null;
  clockInCorrectionReason: string | null;
  clockOutCorrectionReason: string | null;
};

/** One calendar day of attendance for one employee. */
export type DayStatus = 'ontime' | 'late' | 'absent' | 'leave' | 'off' | 'pending' | 'future';
export type DayRecord = {
  date: string; // YYYY-MM-DD
  scheduled?: boolean;
  status: DayStatus;
  inMin: number | null; // minutes after local midnight
  outMin: number | null;
  workMin: number;
  breakMin?: number;
  earlyMin?: number;
  overtimeMin?: number;
  lateBy: number;
  corrected?: boolean;
};

export type Employee = { id: string; name: string; employeeCode: string; role: string; locationId: string };

export const TIMEZONE = 'Asia/Kolkata';

// ---------- time helpers ----------
export const localParts = (d: Date, timezone = TIMEZONE) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')) };
};
export const minutesOf = (iso: string | null, timezone: string) => iso ? localParts(new Date(iso), timezone).minutes : null;
export const hhmmToMin = (v: string | null) => {
  if (!v) return null;
  const [h, m] = v.split(':').map(Number);
  return h * 60 + (m || 0);
};
export const fmtMin = (m: number | null) => {
  if (m === null) return '—';
  const h = Math.floor(m / 60) % 24;
  const mm = String(m % 60).padStart(2, '0');
  return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
};
export const fmtDur = (m: number) => (m <= 0 ? '—' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`);
export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const dayOfWeek = (iso: string) => (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7; // Mon=0 … Sun=6
export const prettyDate = (iso: string, opts: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IN', { ...opts, timeZone: 'UTC' });
export const initials = (name: string) => name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/** Today's record from a live attendance row. */
export function recordFromLive(row: AttendanceRow | undefined, today: string, targetMin: number | null, timezone: string): DayRecord {
  if (!row || !row.clockInAt) return { date: today, scheduled: row?.scheduled, status: row?.leave?'leave':row?.scheduled ? 'pending' : 'off', inMin: null, outMin: null, workMin: 0, lateBy: 0 };
  const inMin = minutesOf(row.clockInAt, timezone);
  const outMin = minutesOf(row.clockOutAt, timezone);
  const endMs = row.clockOutAt ? new Date(row.clockOutAt).getTime() : Date.now();
  const workMin = Math.max(0, Math.round((endMs - new Date(row.clockInAt).getTime()) / 60000));
  const lateBy = row.isLate && inMin !== null && targetMin !== null ? Math.max(1, inMin - targetMin) : 0;
  return { date: today, scheduled: row.scheduled, status: row.isLate ? 'late' : 'ontime', inMin, outMin, workMin: row.workMinutes ?? workMin, breakMin: row.breakMinutes, earlyMin: row.earlyMinutes, overtimeMin: row.overtimeMinutes, lateBy, corrected: !!(row.clockInCorrectionReason || row.clockOutCorrectionReason) };
}

export const STATUS_LABEL: Record<DayStatus, string> = {
  ontime: 'On time', late: 'Late', leave:'Approved leave', absent: 'Missed duty', off: 'Not rostered', pending: 'Not clocked in', future: '',
};


export function reportDay(entry:ReportEntry,timezone:string):DayRecord{
      const inMin = minutesOf(entry.clockInAt, timezone);
      const target = hhmmToMin(entry.targetStartTime);
      return {
        date: entry.date, scheduled: entry.scheduled, status: entry.leave?'leave':entry.missed ? 'absent' : !entry.clockInAt ? 'pending' : entry.isLate ? 'late' : 'ontime',
        inMin, outMin: minutesOf(entry.clockOutAt, timezone), workMin: entry.workMinutes, breakMin: entry.breakMinutes, earlyMin: entry.earlyMinutes, overtimeMin: entry.overtimeMinutes,
        lateBy: entry.isLate && target !== null && inMin !== null ? Math.max(1, inMin - target) : 0,
      };

}
export function EmployeeHeader({name,subtitle,close}:{name:string;subtitle:string;close:()=>void}){
  return <div className={styles.drawerHead}>
    <span className={styles.avatar+' '+styles.avatarLg+' '+styles.av0}>{initials(name)}</span>
    <div><h2 id="emp-title">{name}</h2><p>{subtitle}</p></div>
    <button type="button" className={styles.closeButton} onClick={close} aria-label="Close"><X size={16}/></button>
  </div>
}
type Overview={period?:{from:string;to:string};today:string;timezone:string;entries:ReportEntry[];targetStartTime:string|null};
type Props={route:string;live?:AttendanceRow|null;onCorrect?:(row:AttendanceRow,type:'IN'|'OUT')=>void};
export function AttendanceOverview({route,live,onCorrect}:Props){
  const [data,setData]=useState<Overview>();
  const [error,setError]=useState('');
  useEffect(()=>{
    const c=new AbortController();
    setData(undefined);setError('');
    attendanceRequest<Overview>(route,c.signal).then(v=>{if(!c.signal.aborted)setData(v)})
      .catch(e=>{if(!c.signal.aborted)setError(e.message)});
    return ()=>c.abort();
  },[route]);
  if(!data)return <div className={styles.drawerBody} role="status">{error||'Loading attendance…'}</div>;
  const {today,timezone,entries}=data;
  const targetMin=hhmmToMin(data.targetStartTime);
  const history=entries.filter(e=>e.date!==today||!live).map(e=>reportDay(e,timezone));
  if(live || !history.some(d=>d.date===today)) history.push(recordFromLive(live??undefined,today,targetMin,timezone));
  return <Performance period={data.period} {...{today,history,targetMin,live,onCorrect}}/>;
}
function Performance({period,today,history,targetMin,live,onCorrect}:Omit<Props,'route'>&{period?:Overview['period'];today:string;history:DayRecord[];targetMin:number|null}){
  const [range, setRange] = useState<7 | 30 | 90 | 182>(7);
  const [week,setWeek]=useState(0);
  const weekStart=addDays(period?.from??addDays(today,-dayOfWeek(today)),week*7);
  const end=addDays(weekStart,6);
  const weekEnd=period && period.to<end ? period.to : end;
  const startDate=range===7?weekStart:addDays(today,1-range);
  const endDate=range===7?weekEnd:today;
  const byDate = useMemo(() => new Map(history.map((r) => [r.date, r])), [history]);

  // Keep both partial weeks when the rolling window ends before Sunday.
  const weeks = dayOfWeek(today)===6 ? 26 : 27;
  const gridStart = addDays(today, -dayOfWeek(today) - (weeks - 1) * 7);
  const columns = Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, d) => {
    const date = addDays(gridStart, w * 7 + d);
    return date > today || date < addDays(today,-181) ? { date, status: 'future' as DayStatus, inMin: null, outMin: null, workMin: 0, lateBy: 0 } : byDate.get(date) ?? { date, status: 'off' as DayStatus, inMin: null, outMin: null, workMin: 0, lateBy: 0 };
  }));
  // Label the first week of each month; drop the opening partial month if the next label is too close
  const monthLabels = columns.map((col, i) => {
    const first = col[0].date;
    const prev = i ? columns[i - 1][0].date : '';
    return !prev || first.slice(5, 7) !== prev.slice(5, 7) ? prettyDate(first, { month: 'short' }) : '';
  });
  const nextLabel = monthLabels.findIndex((m, i) => i > 0 && m);
  if (nextLabel > 0 && nextLabel < 3) monthLabels[0] = '';

  const recent = history.filter((r) => r.date >= startDate && r.date <= endDate && r.status !== 'off' && r.status !== 'future');
  const presentRecs = recent.filter((r) => r.inMin !== null);
  const lateDays = recent.filter((r) => r.status === 'late').length;
  const absentDays = recent.filter((r) => r.status === 'absent').length;
  const attendanceRate = recent.filter((r) => r.status !== 'pending' && r.status !== 'leave').length ? Math.round((presentRecs.length / recent.filter((r) => r.status !== 'pending' && r.status !== 'leave').length) * 100) : 0;
  const onTimeRate = presentRecs.length ? Math.round(((presentRecs.length - lateDays) / presentRecs.length) * 100) : 0;
  const avgIn = presentRecs.length ? Math.round(presentRecs.reduce((s, r) => s + (r.inMin ?? 0), 0) / presentRecs.length) : null;
  const avgWork = presentRecs.length ? Math.round(presentRecs.reduce((s, r) => s + r.workMin, 0) / presentRecs.length) : 0;
  let streak = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const r = recent[i];
    if (r.status === 'leave' || r.status === 'off' || r.status === 'pending') continue;
    if (r.status === 'ontime') streak++; else break;
  }
  const lastDays = [...recent].reverse();
  const [limit,setLimit]=useState(8);
  const todayRec = byDate.get(today);

  const cellShade = (r: DayRecord) => (r.status === 'ontime' ? (r.workMin >= 8 * 60 ? styles.g3 : r.workMin >= 7.5 * 60 ? styles.g2 : styles.g1) : '');

  const working=live ? live.status==='WORKING' : todayRec?.inMin!=null && todayRec.outMin==null;
  return (
        <div className={styles.drawerBody}>
          {/* Today */}
          <div className={styles.todayCard}>
            <div><small>Today</small><b>{todayRec ? (STATUS_LABEL[todayRec.status] || '—') : '—'}{todayRec?.status === 'late' ? ` · ${todayRec.lateBy} min` : ''}</b></div>
            <div><small>Clock in</small><b>{fmtMin(todayRec?.inMin ?? null)}</b></div>
            <div><small>Clock out</small><b>{working ? 'Working' : fmtMin(todayRec?.outMin ?? null)}</b></div>
            <div><small>Worked</small><b>{fmtDur(todayRec?.workMin ?? 0)}</b></div>
            {live?.clockInAt && onCorrect && (
              <div className={styles.todayActions}>
                <button type="button" className={styles.linkButton} onClick={() => onCorrect(live, 'IN')}><Pencil size={13} /> Fix clock-in</button>
                {live.clockOutAt && <button type="button" className={styles.linkButton} onClick={() => onCorrect(live, 'OUT')}><Pencil size={13} /> Fix clock-out</button>}
              </div>
            )}
          </div>

          {/* Stats */}
          <div className={styles.statsHead}>
            <h3>Performance</h3>
            <div className={styles.segmented} role="group" aria-label="Stats range">
              {([7, 30, 90, 182] as const).map((d) => <button key={d} type="button" aria-pressed={range===d} className={range === d ? styles.segOn : ''} onClick={() => {setRange(d);setLimit(8)}}>{d===7?'Week':d === 182 ? '6 mo' : `${d} days`}</button>)}
            </div>
          </div>
          {range===7&&<div className={styles.week}>
            {period&&period.to>addDays(period.from,6)&&<button type="button" disabled={!week} aria-label="Previous pay week" onClick={()=>setWeek(n=>n-1)}><ChevronLeft size={16}/></button>}
            <span>{prettyDate(weekStart,{day:'numeric',month:'short'})} – {prettyDate(weekEnd,{day:'numeric',month:'short',year:'numeric'})}</span>
            <strong>{fmtDur(recent.reduce((n,r)=>n+r.workMin,0))} worked</strong>
            {period&&period.to>addDays(period.from,6)&&<button type="button" disabled={weekEnd>=period.to} aria-label="Next pay week" onClick={()=>setWeek(n=>n+1)}><ChevronRight size={16}/></button>}
          </div>}
          <div className={styles.stats}>
            <div className={styles.statBig}>
              <svg viewBox="0 0 64 64" className={styles.ring} aria-hidden="true">
                <circle cx="32" cy="32" r="26" className={styles.ringTrack} />
                <circle cx="32" cy="32" r="26" className={styles.ringFill} strokeDasharray={`${(attendanceRate / 100) * 163.4} 163.4`} />
              </svg>
              <span><b>{attendanceRate}%</b><small>attendance</small></span>
            </div>
            <div><small>On time</small><b className={styles.okText}>{onTimeRate}%</b></div>
            <div><small>Late days</small><b className={lateDays ? styles.lateText : ''}>{lateDays}</b></div>
            <div><small>Missed duties</small><b className={absentDays ? styles.absentText : ''}>{absentDays}</b></div>
            <div><small>Avg clock-in</small><b>{fmtMin(avgIn)}</b></div>
            <div><small>Avg day</small><b>{fmtDur(avgWork)}</b></div>
            <div><small>On-time streak</small><b>{streak} day{streak === 1 ? '' : 's'}</b></div>
          </div>

          {/* GitHub-style attendance grid */}
          <div className={styles.gridCard}>
            <div className={styles.gridHead}><h3>Last 6 months</h3><small>Each square is one day · hover for details</small></div>
            <div className={styles.contrib}>
              <div className={styles.dayLabels}><span /><span>Mon</span><span /><span>Wed</span><span /><span>Fri</span><span /></div>
              <div className={styles.weeks}>
                <div className={styles.months}>{monthLabels.map((m, i) => <span key={i}>{m}</span>)}</div>
                <div className={styles.cells}>
                  {columns.map((col, w) => (
                    <div key={w} className={styles.col}>
                      {col.map((r) => (
                        <i
                          key={r.date}
                          className={`${styles.cell} ${styles[`cell_${r.status}`]} ${cellShade(r)} ${r.date === today ? styles.cellToday : ''}`}
                          title={r.status === 'future' ? '' : `${prettyDate(r.date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${STATUS_LABEL[r.status]}${r.status === 'late' ? ` by ${r.lateBy} min` : ''}${r.inMin !== null ? ` · ${fmtMin(r.inMin)} – ${r.outMin !== null ? fmtMin(r.outMin) : 'working'} (${fmtDur(r.workMin)})` : ''}`}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className={styles.gridLegend}>
              <span>On time</span><i className={`${styles.cell} ${styles.cell_ontime} ${styles.g1}`} /><i className={`${styles.cell} ${styles.cell_ontime} ${styles.g2}`} /><i className={`${styles.cell} ${styles.cell_ontime} ${styles.g3}`} />
              <span>Late</span><i className={`${styles.cell} ${styles.cell_late}`} />
              <span>Missed duty</span><i className={`${styles.cell} ${styles.cell_absent}`} />
              <span>Leave</span><i className={`${styles.cell} ${styles.cell_leave}`} />
              <span>Not rostered</span><i className={`${styles.cell} ${styles.cell_off}`} />
            </div>
            <p className={styles.gridNote}>Darker green means a longer working day. {targetMin===null?'No shift start is set.':'Shift starts at '+fmtMin(targetMin)+'.'}</p>
          </div>

          {/* Recent days */}
          <div className={styles.recent}>
            <h3>{range===7?'Days this week':'Recent days'}</h3>{!lastDays.length&&<p>No shifts in this period.</p>}
            {lastDays.slice(0,limit).map((r) => (
              <div key={r.date} className={styles.recentRow}>
                <span className={`${styles.dot} ${styles[`cell_${r.status}`]}`} />
                <span className={styles.recentDate}>{r.date === today ? 'Today' : prettyDate(r.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                <span className={styles.recentTimes}>{r.inMin !== null ? `${fmtMin(r.inMin)} – ${r.date === today && working ? 'now' : fmtMin(r.outMin)}` : STATUS_LABEL[r.status]}</span>
                <span className={styles.recentDur}>{fmtDur(r.workMin)}</span>
                <span className={`${styles.miniPill} ${styles[`mp_${r.status}`]}`}>{r.status === 'late' ? `+${r.lateBy}m` : STATUS_LABEL[r.status]}</span>
              </div>
            ))}
            {limit<lastDays.length&&<button className="admin-secondary" onClick={()=>setLimit(n=>n+14)}>Show more days ({lastDays.length-limit} left)</button>}
          </div>
        </div>
  );
}
