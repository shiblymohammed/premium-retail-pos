import { getStoredSession } from '@/lib/auth';

const BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/+$/, '');

export async function deactivateStaff(userId: string) {
  const token = getStoredSession()?.accessToken;
  if (!token) throw new Error('Sign in again to archive staff.');
  const response = await fetch(`${BASE}/users/${userId}/deactivate`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || 'Could not archive this staff account.');
  }
}

export async function staffRequest<T>(path: string, signal?: AbortSignal, body?: object, method = body ? 'POST' : 'GET'): Promise<T> {
  const token = getStoredSession()?.accessToken;
  if (!token) throw new Error('Sign in again to access staff records.');
  const response = await fetch(BASE + '/staff-records' + path, {
    method, signal, cache: 'no-store',
    headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.message || 'Could not load staff records.');
  return payload.data;
}

export type PayrollRow = {
  id: string; period: string; currency: string; base: string; allowances: string; bonus: string;
  overtimePay: string; attendanceDeduction: string;
  attendanceBasis?: {
    overtimeMinutes: number; lateDays: number; absences: string[]; manualRecovery?: string;
    scheduledDates?: string[]; overtimeHourlyRate?: string; lateDayDeduction?: string; absentDayDeduction?: string;
    revision?: string; approvedAt?:string;addedLoan?:string|null;gross:string;recovery:string;net:string;worked:number;base:string;due:string; minutes:number; hours:string; paid:string[]; unpaid:string[];
    input:{choices?:import('./pay-drawer').Choice[];account:string;bankDate:string;reference:string;note:string}; earnings:string; overpayment:string;
    settings:{mode:string;rate:string};
  } | null;
  deductions: string; advanceRecovery: string; net: string; paidAt: string | null; paymentReference: string | null;
};

const payFields = {
  base: 'Basic pay',
  allowances: 'Allowances',
  bonus: 'Bonus',
  overtimePay: 'Overtime pay',
  attendanceDeduction: 'Attendance deduction',
  deductions: 'Deductions',
  advanceRecovery: 'Advance or loan recovery',
} as const;

export function payrollBreakdown(record: PayrollRow) {
  const b=record.attendanceBasis;
  if(b?.approvedAt){
    const fmt=(v:string)=>money(v,record.currency);
    const rows:Array<[string,string]>=[
      [b.settings.mode==='FIXED'?'Weekly rate':'Hourly rate',fmt(b.settings.rate)],
      ['Hours worked',(b.minutes/60).toFixed(2)],['Payable hours',b.hours],
      ['Paid leave',String(b.paid.length)],['Unpaid leave',String(b.unpaid.length)],['Missed shifts',String(b.absences.length)],
      ['Basic pay',fmt(record.base)],['Allowances',fmt(record.allowances)],['Bonus',fmt(record.bonus)],
      ['Loan deductions',fmt(record.advanceRecovery)],['After loan deductions',fmt(b.earnings)],['Account Pay',fmt(b.input.account)]];
    if(+b.input.account) rows.push(['Bank payment',b.input.bankDate+' · '+b.input.reference]);
    if(+b.overpayment) rows.push(['Added to loan',fmt(b.overpayment)]);
    if(b.input.note) rows.push(['Adjustment reason',b.input.note]);
    return rows;
  }
  const legacyRecovery = Number(record.attendanceBasis?.manualRecovery ?? 0);
  const rows: Array<[string, string]> = Object.entries(payFields).map(([field, label]) => {
    const key = field as keyof typeof payFields;
    const value = key === 'advanceRecovery' ? Number(record.advanceRecovery) - legacyRecovery : record[key];
    return [label, money(value ?? 0, record.currency)];
  });
  if (legacyRecovery > 0) rows.push(['Historical unallocated deduction', money(legacyRecovery, record.currency)]);
  return rows;
}

export function money(value: string | number, currency: string) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(Number(value));
}
