'use client';

import {MoreRows} from '../staff-records/more-rows';
import { RecordSummary, periodLabel } from '../staff-records/pay-summary';
import { Download, Wallet, CalendarDays, ChevronDown, BadgeCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { downloadPdf } from '@/lib/report-download';
import { Feedback } from '@/components/ui/feedback';
import { money, payrollBreakdown, staffRequest, type PayrollRow } from '../staff-records/records-api';
import styles from '../staff-records/records.module.css';

type PayHistory = { firstName: string; lastName: string; employeeCode: string; location: { name: string; company:{currency:string} }; loans:{id:string;kind:string;amount:string;repayments:{amount:string;paymentDate:string}[]}[]; payroll: PayrollRow[] };
export default function MyPayslipsPage() {
  const [history, setHistory] = useState<PayHistory | null>();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void staffRequest<PayHistory | null>('/me/payroll', controller.signal).then((data) => {
      setHistory(data);
      setSelected(data?.payroll[0]?.id ?? '');
    }).catch((error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);
  const record = history?.payroll.find((row) => row.id === selected);
  const finalLabel=record?.attendanceBasis?.approvedAt?'Cash payable':'Net pay';
  const breakdown = record ? payrollBreakdown(record) : [];
  return <main className={`app-page ${styles.page}`}>
    <header className={styles.top}><h1>My payslips</h1></header>
    {error && <Feedback tone="error">{error}</Feedback>}
    {!error && history === undefined && <p role="status">Loading payslips…</p>}
    {!error && history !== undefined && !record && <p>No paid payslips are available.</p>}
    {history && record && <>
      <div className={styles.fields}><label>Pay period<select value={selected} onChange={(e) => setSelected(e.target.value)}>
        {history.payroll.map((row) => <option key={row.id} value={row.id}>{periodLabel(row.period)}</option>)}
      </select></label></div>
      <article className={`${styles.panel} ${styles.payslip}`}>
        <header className={styles.top}><div><h2 className={styles.heading}><CalendarDays/>{periodLabel(record.period)} <span className={styles.badge} data-status="PAID"><BadgeCheck size={15}/>Paid</span></h2><p>{history.firstName} {history.lastName} · {history.employeeCode} · {history.location.name}</p></div>
          <button className={`admin-secondary ${styles.printButton}`} onClick={() => downloadPdf(
            `Payslip ${record.period}`, `${history.firstName} ${history.lastName} · ${history.employeeCode} · ${history.location.name}`,
            [...breakdown.map(([label]) => label), finalLabel, 'Payment reference'],
            [[...breakdown.map(([, value]) => value), money(record.net, record.currency), record.paymentReference]],
            `payslip-${record.period}.pdf`,
          )}><Download size={16}/>Download PDF</button>
        </header>
        <RecordSummary row={record}/>
      </article>
    </>}
    {!!history?.loans?.length&&<section className={styles.panel}><h2 className={styles.heading}><Wallet/>Loans and advances</h2>
      <MoreRows items={history.loans} label="loans">{loan=>{
        const fmt=(n:number|string)=>money(n,history.location.company.currency);
        const paid=loan.repayments.reduce((n,r)=>n+Math.round(+r.amount*100),0);
        return <details key={loan.id} className={styles.period}>
          <summary>{loan.kind==='LOAN'?'Loan':'Advance'}<span className={styles.amount}>{fmt((Math.round(+loan.amount*100)-paid)/100)} outstanding</span><ChevronDown size={18}/></summary>
          <progress className={styles.progress} aria-label="Repaid" value={paid} max={Math.round(+loan.amount*100)}/>
          <p>Total {fmt(loan.amount)} · Repaid {fmt(paid/100)}</p>
          <MoreRows items={loan.repayments} label="repayments">{(r,i)=><p className={styles.actionBar} key={i}>{new Date(r.paymentDate).toLocaleDateString()} · {fmt(r.amount)}</p>}</MoreRows>
        </details>
      }}</MoreRows>
    </section>}
  </main>;
}
