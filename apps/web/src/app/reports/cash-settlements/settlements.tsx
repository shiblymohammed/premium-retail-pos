import { InfoHint } from '@/components/ui/info-hint';
import styles from './settlements.module.css';

export type Settlement = {
  id: string;
  location: string;
  operator: string;
  currency: string;
  timezone?: string;
  cadence: string;
  period: string;
  closedAt: string;
  systemAmount: string | null;
  netDeposit: string | null;
  expenseTotal:string;
  expenses?:{createdAt:string; amount:string;description:string;category:string;receipt?:string;voidedAt?:string;voidReason?:string;reviewer?:string}[];
  openingCashPlaced: boolean | null;
  cashBreakdown: { denomination: number; count: number }[] | null;
  expectedCash: string;
  countedCash: string;
  expectedCard: string;
  countedCard: string;
  cashDifference: string;
  cardDifference: string;
};

export function settlementFields(row:Settlement) {
  return [row.location,row.operator,row.closedAt,row.currency,row.period,row.systemAmount??'—',row.expenseTotal??'0.00',row.expectedCash,
    row.countedCash,row.cashDifference,row.netDeposit??'—',row.expectedCard,row.countedCard,row.cardDifference,
    row.openingCashPlaced==null?'—':row.openingCashPlaced?'Yes':'No'];
}

function money(value:string|null,currency:string){
  return value==null?'—':new Intl.NumberFormat('en-IN',{style:'currency',currency}).format(Number(value));
}

function Overview({rows,currency}:{rows:Settlement[];currency:string}){
  const sum=(field:'expenseTotal'|'netDeposit'|'systemAmount'|'expectedCash'|'countedCash'|'expectedCard'|'countedCard')=>{
    const values=rows.map(r=>r[field]).filter(v=>v!=null);
    return values.length?values.reduce((total,value)=>total+Math.round(Number(value)*100),0)/100:null;
  };
  const show=(value:number|null)=>money(value==null?null:String(value),currency);
  const compared=[
    ['Cash expected',sum('expectedCash')],['Cash counted',sum('countedCash')],
    ['Card expected',sum('expectedCard')],['Card counted',sum('countedCard')]
  ] as const;
  const scale=Math.max(1,...compared.map(([,value])=>Math.abs(value??0)));
  const errors=rows.filter(r=>Number(r.cashDifference)||Number(r.cardDifference)).length;
  return <section className={styles.overview}>
    <article><b>Net deposit · {currency}</b><strong>{show(sum('netDeposit'))}</strong>
      <small>System amount · {show(sum('systemAmount'))}</small>
      <small>{rows.filter(r=>r.systemAmount!=null).length} of {rows.length} drawers reported a system amount</small>
    </article>
    <article><b>Store expenses</b><strong>{show(sum('expenseTotal'))}</strong>
      <small>{rows.reduce((n,row)=>n+(row.expenses?.filter(e=>!e.voidedAt).length??0),0)} recorded · Voids excluded</small>
    </article>
    <article><b>Drawer reconciliation</b><strong>{rows.length-errors} / {rows.length}</strong>
      <small>Balanced · {errors} with differences</small>
      <div className={styles.track}><i style={{width:100*(1-errors/rows.length)+'%'}}/></div>
    </article>
    <article>{compared.map(([label,value],index)=><div className={styles.bar} key={label}>
      <span>{label}</span><div className={styles.track}><i style={{width:100*Math.abs(value??0)/scale+'%',background:Number(value)<0?'#c34124':index%2?'#208668':'#8399c0'}}/></div>
      <b>{show(value)}</b></div>)}</article>
  </section>;
}

export function Settlements({rows}:{rows:Settlement[]}) {
  const groups = rows.reduce((result, row) => {
    const key = `${row.cadence} · ${row.period}`;
    const group = result.get(key) ?? [];
    group.push(row);
    result.set(key, group);
    return result;
  }, new Map<string, Settlement[]>());

  return <section className={styles.page}>
    <header><h2>Cash settlements</h2>
      <InfoHint label="About net deposit">Net deposit = system amount − counted card. Store expenses reduce expected cash only. Cash excludes the opening float. A dash means the amount was unavailable and excluded from totals.</InfoHint>
    </header>
    {!rows.length && <p>No matching closed drawers for this period.</p>}
    {[...new Set(rows.map(r=>r.currency))].map(currency=><Overview key={currency} currency={currency} rows={rows.filter(r=>r.currency===currency)}/>)}
    {[...groups.entries()].map(([group, entries]) => <section key={group} className={styles.period}>
      <h2>{group}</h2>
      <div className={styles.tableScroll} role="region" aria-label={`Cash settlements for ${group}`} tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Drawer</th>{['System amount','Store expenses','Cash','Card','Net deposit'].map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>{entries.map((row) => <tr key={row.id}>
            <th scope="row">{row.location}<small>{row.operator} · {new Date(row.closedAt).toLocaleString(undefined, { timeZone: row.timezone })}</small>
              {row.openingCashPlaced != null && <small>Float returned · {row.openingCashPlaced ? 'Yes' : 'No'}</small>}
              {!!row.expenses?.length && <details className={styles.expenses}><summary>Expense history ({row.expenses.length})</summary>
                {row.expenses.map((e,i)=><div key={i}><b>{e.category} · {money(e.amount,row.currency)}{e.voidedAt?' · Voided':''}</b>
                  <small>{e.description}{e.receipt?' · '+e.receipt:''}</small>
                  <small>{new Date(e.createdAt).toLocaleString(undefined,{timeZone:row.timezone})}</small>
                  {e.voidedAt&&<small>Voided by {e.reviewer} · {new Date(e.voidedAt).toLocaleString(undefined,{timeZone:row.timezone})} · {e.voidReason}</small>}
                </div>)}</details>}
              {row.cashBreakdown && <details><summary>Cash count including float</summary>{row.cashBreakdown.filter(r => r.count).map(r => <small key={r.denomination}>{r.count} × {money(String(r.denomination/100), row.currency)}</small>)}</details>}</th>
            <td data-label="System amount">{money(row.systemAmount,row.currency)}</td>
            <td data-label="Store expenses"><b>{money(row.expenseTotal??'0',row.currency)}</b></td>
            {(['Cash','Card'] as const).map(kind=>{
              const difference=kind==='Cash'?row.cashDifference:row.cardDifference;
              return <td key={kind} data-label={kind}>
                <b>{money(row[`counted${kind}`],row.currency)}</b> counted
                <small>{money(row[`expected${kind}`],row.currency)} expected</small>
                <span className={Number(difference)<0?styles.shortage:Number(difference)>0?styles.over:styles.match}>
                  {Number(difference)?'Difference '+money(difference,row.currency):'Balanced'}
                </span>
              </td>;
            })}
            <td data-label="Net deposit"><b>{money(row.netDeposit,row.currency)}</b></td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>)}
  </section>;
}
