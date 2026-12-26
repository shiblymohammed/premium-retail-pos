import { Banknote, CalendarDays, Clock3, Landmark, Wallet, ReceiptText } from 'lucide-react';
import { money, payrollBreakdown, type PayrollRow } from './records-api';
import s from './records.module.css';

export function payDate(day:string) {
  return new Date(day.slice(0,10)+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
}
export function periodLabel(period:string) {
  const dates=period.split(' – ');
  return dates.length===2 ? dates.map(payDate).join(' – ') : period;
}

export function Lines({values}:{values:[string,string|number][]}){
  return <dl className={s.lines}>{values.map(([key,value])=>
    <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
}

type Figures={
  gross:string; recovery:string; net:string; minutes:number; hours:string; paid:string[];
  unpaid:string[]; absences:string[]; scheduledDates:string[]; worked:number; base:string;
  earnings:string; due:string;
};
export function PaySummary({result:r,currency,account,bonus,allowances,rate,reference,note,paid=false}:{
  result:Figures;currency:string;account:string;bonus:string;allowances:string;
  rate:string;reference:string;note:string;paid?:boolean;
}){
  const fmt=(n:number|string)=>money(n,currency);
  const negative=+r.net<0;
  const totals=[
    {label:'Gross pay',value:r.gross,icon:Wallet},
    {label:'Loan deductions',value:r.recovery,icon:ReceiptText},
    {label:'Account Pay',value:account,icon:Landmark},
    {label:negative?'Overpayment':paid?'Cash paid':'Cash payable',value:Math.abs(+r.net),icon:Banknote}
  ];
  return <>
    <div className={s.tiles}>{totals.map(({label,value,icon:Icon})=>
      <article key={label} data-warning={negative&&label==='Overpayment'}>
        <Icon size={20}/><div>{label}<strong>{fmt(value)}</strong></div>
      </article>)}</div>
    <div className={s.split}>
      <section className={s.sheet}>
        <h3><Clock3/>Attendance</h3>
        <Lines values={[
          ['Days worked',r.worked+' · '+r.scheduledDates.length+' scheduled'],
          ['Hours worked',(r.minutes/60).toFixed(2)],['Payable hours',r.hours],
          ['Paid leave days',r.paid.length],['Unpaid leave days',r.unpaid.length],
          ['Missed shifts',r.absences.length?r.absences.map(payDate).join(', '):'None']
        ]}/>
      </section>
      <section className={s.sheet}>
        <h3><Wallet/>Pay breakdown</h3>
        <Lines values={[
          ['Basic pay',fmt(r.base)],['Allowances',fmt(allowances)],['Bonus',fmt(bonus)],
          ['Loan deductions',(+r.recovery?'− ':'')+fmt(r.recovery)],
          ['After loan deductions',fmt(r.earnings)],['Account Pay',(+account?'− ':'')+fmt(account)],
          [paid?'Cash paid':'Cash payable',fmt(Math.max(0,+r.net))]
        ]}/>
      </section>
    </div>
    <div className={s.meta}><span><CalendarDays/>{rate}</span>
      {+account>0&&<span><Landmark/>{reference}</span>}
      {+r.due!==+r.recovery&&<span>Installments due · {fmt(r.due)}</span>}
      {note&&<span>Adjustment · {note}</span>}
    </div>
  </>;
}

export function RecordSummary({row}:{row:PayrollRow}){
  const b=row.attendanceBasis;
  if(!b?.approvedAt||!b.scheduledDates)return <Lines values={[...payrollBreakdown(row),['Net pay',money(row.net,row.currency)]]}/>;
  return <>
    <PaySummary result={{...b,scheduledDates:b.scheduledDates}} currency={row.currency} account={b.input.account}
      allowances={row.allowances} bonus={row.bonus} paid={!!row.paidAt}
      rate={money(b.settings.rate,row.currency)+(b.settings.mode==='FIXED'?' per week':' per hour')}
      reference={b.input.bankDate+' · '+b.input.reference} note={b.input.note}/>
    {+b.overpayment>0&&<div className={s.warning}>Added to loan · {money(b.overpayment,row.currency)}</div>}
    {row.paidAt&&<div className={s.meta}><span>Payment reference <b>{row.paymentReference}</b></span></div>}
  </>;
}
