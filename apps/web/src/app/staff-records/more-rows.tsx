import { useState, type ReactNode } from 'react';

export function MoreRows<T>({items, children, label, batch=8}:{
  items: readonly T[]; children:(item:T,index:number)=>ReactNode; label:string; batch?:number;
}) {
  const [shown,setShown]=useState(batch);
  return <>
    {items.slice(0,shown).map(children)}
    {shown<items.length && <button type="button" className="admin-secondary"
      onClick={()=>setShown(n=>n+batch)}>Show more {label} ({items.length-shown} left)</button>}
  </>;
}
