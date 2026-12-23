import styles from './account-fields.module.css';

export function DiscountField({percent, value, change, currency, disabled}:{
  percent:boolean; value:string; change:(percent:boolean,value:string)=>void; currency?:string; disabled?:boolean;
}) {
  return <div className={styles.limit}>
    <label>Limit type
      <select disabled={disabled} value={percent?'percent':'amount'} onChange={e=>change(e.target.value==='percent','')}>
        <option value="amount">Amount</option><option value="percent">Percentage</option>
      </select>
    </label>
    <label>Maximum discount {percent?'(%)':currency ? '('+currency+')':'per bill'}
      <input type="number" required inputMode="decimal" step="0.01" min="0" max={percent?100:9999999999.99}
        placeholder="0.00" disabled={disabled} value={value} onChange={e=>change(percent,e.target.value)}/>
    </label>
  </div>;
}
