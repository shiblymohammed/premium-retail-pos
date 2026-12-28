'use client';

import { useAccess } from '@/lib/permissions';
import {Preview,useCosts} from '../costing/costs';
import {getStoredSession} from '@/lib/auth';
import { stockQuantity } from '@/lib/stock-quantity';
import { useRef, useState, type FormEvent } from 'react';
import { PackageCheck } from 'lucide-react';
import { AdminModal } from '@/components/admin';
import { outstandingLines, type Order } from '../trade/purchase-data';
import { Feedback } from '@/components/ui/feedback';
import styles from './products.module.css';

export type StockLocation = { id: string; name: string; type: string; isActive?:boolean; company?:{currency?:string} };
export type StockVariant = { variantId: string; name: string; variant: string; sku: string; unitsPerCarton: number; baseUnit?: string };
export type IntakeMode = 'opening' | 'supplier';

type Line = { unitCost?:string; variantId: string; cartons: number; looseBaseUnits: number };

export function StockIntake({ mode, apiBase, token, locations, initialLocation, variants, onCancel, onSaved, purchaseOrder }: {
  purchaseOrder?: Order;
  mode: IntakeMode;
  apiBase: string;
  token: string;
  locations: StockLocation[];
  initialLocation: string;
  variants: StockVariant[];
  onCancel: () => void;
  onSaved: (message: string, destination:string) => void;
}) {
  const supplierReceipt = mode === 'supplier';
  const {can,loading}=useAccess(token);
  const canPay=!loading && can('purchasing.payments',['SUPER_ADMIN','ADMIN'].includes(getStoredSession()?.user.role??''));
  const [amountPaid,setPaid]=useState('');
  const [paymentReference,setReference]=useState('');
  const [locationId, setLocationId] = useState(locations.find((location) => location.name === initialLocation)?.id ?? (locations.length === 1 ? locations[0].id : ''));
  const {result:preview}=useCosts(supplierReceipt && locationId && getStoredSession()?.user.role==='SUPER_ADMIN'?token:'',locationId,0,'',true);
  const direct=supplierReceipt && !purchaseOrder;
  const title=direct?'New purchase':supplierReceipt?'Receive goods':'Import opening stock';
  const [supplierName, setSupplierName] = useState(purchaseOrder?.supplierName ?? '');
  const [receiptNumber, setReceiptNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [query, setQuery] = useState('');
  const [lines, setLines] = useState<Line[]>(() => purchaseOrder ? receiptLines(purchaseOrder) : []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<{ body: string; key: string } | null>(null);
  const activeOrder = purchaseOrder;
  const currency=locations.find(l=>l.id===locationId)?.company?.currency??preview?.currency??'';
  const remaining = new Map(activeOrder ? outstandingLines(activeOrder).map((line) => [line.variantId, line.remaining]) : []);
  const intakeVariants: StockVariant[] = activeOrder ? activeOrder.lines.map(({ variantId, variant }) => ({
    variantId, sku: variant.sku, name: variant.product.name, baseUnit: variant.product.baseUnit,
    unitsPerCarton: variant.product.unitsPerCarton ?? variants.find((item) => item.variantId === variantId)?.unitsPerCarton ?? 1,
    variant: '',
  })) : variants;
  const cents=direct?lines.reduce((sum,line)=>{
    const variant=variants.find(v=>v.variantId===line.variantId);
    return sum+(line.cartons*(variant?.unitsPerCarton??1)+line.looseBaseUnits)*Math.round(Number(line.unitCost||0)*100);
  },0):0;
  const outstanding=cents-Math.round(Number(amountPaid)*100);
  const formId = 'stock-intake-form';

  const selected = new Set(lines.map((line) => line.variantId));
  const term = query.trim().toLowerCase();
  const results = term ? variants.filter((variant) => !selected.has(variant.variantId) && `${variant.name} ${variant.variant} ${variant.sku}`.toLowerCase().includes(term)).slice(0, 8) : [];

  function setQuantity(variantId: string, field: 'cartons' | 'looseBaseUnits', value: string) {
    const quantity = Number(value);
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 2147483647) return;
    setLines((current) => current.map((line) => line.variantId === variantId ? { ...line, [field]: quantity } : line));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const converted = lines.map((line) => ({
      ...line,
      quantityBaseUnits: line.cartons * (intakeVariants.find((variant) => variant.variantId === line.variantId)?.unitsPerCarton ?? 1) + line.looseBaseUnits,
    })).filter((line) => !activeOrder || line.quantityBaseUnits > 0);
    if (!locationId || !converted.length || converted.some((line) => line.quantityBaseUnits < 1 || line.quantityBaseUnits > 2147483647)) {
      setError('Select a location and enter a positive quantity for each product.');
      return;
    }
    if(supplierReceipt&&!activeOrder&&converted.some(l=>!l.unitCost)){
      setError('Enter each supplier price per base unit.'); return;
    }
    const excess = activeOrder && converted.find((line) => line.quantityBaseUnits > (remaining.get(line.variantId) ?? 0));
    if (excess) {
      const item = intakeVariants.find((variant) => variant.variantId === excess.variantId);
      const outstanding = remaining.get(excess.variantId) ?? 0;
      setError(`${item?.name ?? 'Product'} has only ${outstanding} ${item?.baseUnit ?? 'unit'}${outstanding === 1 ? '' : 's'} left on this order.`);
      return;
    }
    const body = JSON.stringify({
      locationId, notes: notes.trim() || undefined,
      ...(supplierReceipt ? {
        supplierName: supplierName.trim(), receiptNumber: receiptNumber.trim(),
        ...(direct && canPay && Number(amountPaid)>0 && {amountPaid,paymentReference:paymentReference.trim()||undefined}),
        ...(activeOrder && { purchaseOrderId: activeOrder.id }),
        lines: converted.map(({ variantId, cartons, looseBaseUnits, unitCost }) => ({ variantId, cartons, looseBaseUnits, unitCost })),
      } : { lines: converted.map(({ variantId, quantityBaseUnits }) => ({ variantId, quantityBaseUnits })) }),
    });
    if (pending.current?.body !== body) pending.current = { body, key: crypto.randomUUID() };
    setSaving(true);
    setError('');
    try {
      const response = await fetch(`${apiBase}${supplierReceipt ? '/receiving/receipts' : '/inventory/opening-stock/import'}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': pending.current.key },
        body,
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || 'Stock could not be recorded.');
      onSaved(supplierReceipt ? `Goods receipt ${receiptNumber.trim()} recorded. Inventory updated.` : 'Opening stock recorded. Inventory updated.',locationId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Stock could not be recorded.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <AdminModal isOpen title={title} badgeIcon={<PackageCheck size={20} aria-hidden="true" />} maxWidth="680px"
      subtitle={activeOrder ? `Purchase order ${activeOrder.number} · ${activeOrder.supplierName}` : supplierReceipt ? 'For goods already delivered. Saving adds them to stock.' : 'Record initial quantities at one location.'}
      onClose={() => { if (!saving) onCancel(); }} footer={<>
        <button type="button" className="admin-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" form={formId} className="admin-primary"
          disabled={saving || !locationId || !lines.some((line) => line.cartons > 0 || line.looseBaseUnits > 0)}>
          {saving ? 'Saving…' : direct ? 'Confirm purchase & receive' : supplierReceipt ? 'Record goods receipt' : 'Record stock'}
        </button>
      </>}>
      <form id={formId} onSubmit={save}>
        <fieldset disabled={saving} className={styles.intakeFields}>
          <label className={styles.formGroup}>Stock location
            <select autoFocus required disabled={!!purchaseOrder} className={styles.modalInput} value={locationId} onChange={(event) => { setLocationId(event.target.value); setPaid('');setReference('');setError(''); }}>
              <option value="">Select a location</option>
              {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
          {supplierReceipt && <div className={styles.formRow}>
            <label className={styles.formGroup}>Supplier<input className={styles.modalInput} required readOnly={!!activeOrder} maxLength={200} value={supplierName} onChange={(event) => setSupplierName(event.target.value)} /></label>
            <label className={styles.formGroup}>Delivery receipt number
              <input className={styles.modalInput} required placeholder="Unique for this delivery" maxLength={100} value={receiptNumber} onChange={(event) => setReceiptNumber(event.target.value)} />
            </label>
          </div>}
          {!activeOrder && <>
            <label className={styles.formGroup}>Find a product to add
              <input type="search" className={styles.modalInput} placeholder="Product name or SKU" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            {!!term && <div className={styles.intakeResults}>
              {results.length ? results.map((variant) => <button type="button" key={variant.variantId} className="admin-secondary" onClick={() => {
                setLines((current) => [...current, { variantId: variant.variantId, cartons: 0, looseBaseUnits: 0 }]);
                setQuery('');
              }}>{variant.name} · {variant.sku}</button>) : <p>No matching products to add.</p>}
            </div>}
          </>}
          {activeOrder && <p className={styles.intakeHint}>Enter only the quantities delivered. Leave other items at zero.</p>}
          {lines.map((line) => {
            const variant = intakeVariants.find((item) => item.variantId === line.variantId);
            if (!variant) return null;
            return <fieldset key={line.variantId} className={styles.intakeLine}>
              <legend>{variant.name} · {variant.sku}</legend>
              {activeOrder && <p className={styles.intakeRemaining}>Remaining <strong>{stockQuantity(remaining.get(line.variantId) ?? 0, variant.baseUnit ?? 'unit', variant.unitsPerCarton)}</strong></p>}
              {variant.unitsPerCarton > 1 && <label className={styles.formGroup}>Cartons ({variant.unitsPerCarton} each)
                <input type="number" min="0" step="1" className={styles.modalInput} value={line.cartons} onChange={(event) => setQuantity(line.variantId, 'cartons', event.target.value)} />
              </label>}
              <label className={styles.formGroup}>{variant.unitsPerCarton > 1 ? 'Loose units' : 'Units'}
                <input type="number" min="0" step="1" className={styles.modalInput} value={line.looseBaseUnits} onChange={(event) => setQuantity(line.variantId, 'looseBaseUnits', event.target.value)} />
              </label>
              {supplierReceipt && <label className={styles.formGroup}>Cost / {variant.baseUnit||'unit'} {activeOrder?.currency??currency}
                <input required type="number" className={styles.modalInput} min="0" step="0.01" max="9999999999.99" readOnly={!!activeOrder} value={activeOrder?.lines.find(l=>l.variantId===line.variantId)?.unitCost??line.unitCost??''} onChange={e=>{const unitCost=e.target.value;setLines(old=>old.map(item=>item.variantId===line.variantId?{...item,unitCost}:item))}}/>
              </label>}
              {!activeOrder && <button type="button" className="admin-secondary" aria-label={`Remove ${variant.sku}`} onClick={() => setLines((current) => current.filter((item) => item.variantId !== line.variantId))}>Remove</button>}
              {supplierReceipt && <Preview data={preview} id={line.variantId} quantity={line.cartons*variant.unitsPerCarton+line.looseBaseUnits} price={activeOrder?.lines.find(l=>l.variantId===line.variantId)?.unitCost??line.unitCost??''}/>}
            </fieldset>;
          })}
          {direct && lines.length>0 && <section className={styles.purchaseSummary}>
            <header><b>Supplier payment · {currency}</b><span>{outstanding<0?'Overpayment':!cents?'Enter quantities':outstanding===0?'Paid in full':Number(amountPaid)>0?'Partly paid':'Unpaid'}</span></header>
            <div className={styles.paymentTotals} aria-live="polite">
              <div>Invoice total<strong>{(cents/100).toFixed(2)}</strong></div>
              <div>Paid to supplier<strong>{Number(amountPaid).toFixed(2)}</strong></div>
              <div>Still owed<strong>{(outstanding/100).toFixed(2)}</strong></div>
            </div>
            {canPay && <>
              <label className={styles.formGroup}>Amount paid now<input className={styles.modalInput} type="number" min="0" max={cents/100} step="0.01" placeholder="0.00" value={amountPaid} onChange={e=>setPaid(e.target.value)}/></label>
              <label className={styles.formGroup}>Payment reference<input className={styles.modalInput} disabled={!Number(amountPaid)} value={paymentReference} maxLength={100} placeholder="Optional" onChange={e=>setReference(e.target.value)}/></label>
            </>}
          </section>}
          <label className={styles.formGroup}>Notes (optional)
            <textarea rows={2} maxLength={500} className={styles.modalInput} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </label>
        </fieldset>
        {error && <Feedback tone="error">{error}</Feedback>}
      </form>
    </AdminModal>
  );
}

function receiptLines(order: Order): Line[] {
  return outstandingLines(order).map(({ variantId }) => ({ variantId, cartons: 0, looseBaseUnits: 0 }));
}
