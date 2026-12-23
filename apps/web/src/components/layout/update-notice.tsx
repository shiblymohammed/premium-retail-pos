'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { connectUpdates } from '@/lib/live-updates';

// Default to deferring updates on editors. Only explicitly safe screens can offer a reload.
function canApply(path:string){
  if(!navigator.onLine || document.hidden || location.pathname!==path) return false;
  if(document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"], [data-update-blocked="true"]')) return false;
  if(path==='/pos-terminal') return !!document.querySelector('[data-checkout-idle="true"]');
  return ['/dashboard','/reports'].includes(path) && !!document.querySelector('.drive-main-canvas main, .drive-main-canvas [aria-label="Report category"]');
}

export function UpdateNotice({token,path}:{token:string;path:string}){
  const [available,setAvailable]=useState(false);
  const [safe,setSafe]=useState(false);
  useEffect(()=>connectUpdates(token),[token]);
  useEffect(()=>{
    if(available) return;
    let pending=false, last=0;
    const controller=new AbortController();
    async function check(){
      if(pending || document.hidden || !navigator.onLine || Date.now()-last<15_000) return;
      pending=true;
      last=Date.now();
      try {
        const response=await fetch('/pos-version',{cache:'no-store',signal:controller.signal});
        if(!response.ok) return;
        const {version}=await response.json();
        if(typeof version==='string' && version && version!==process.env.POS_BUILD_ID) setAvailable(true);
      } catch { /* Retry after reconnect or on the next check. */ }
      finally {pending=false;}
    }
    void check();
    const timer=window.setInterval(check,120_000);
    window.addEventListener('focus',check);
    window.addEventListener('online',check);
    document.addEventListener('visibilitychange',check);
    return ()=>{
      controller.abort(); clearInterval(timer);
      window.removeEventListener('focus',check);
      window.removeEventListener('online',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[available]);
  useEffect(()=>{
    if(!available) return;
    const verify=()=>setSafe(canApply(path));
    verify();
    const observer=new MutationObserver(verify);
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','data-update-blocked','data-checkout-idle']});
    window.addEventListener('online',verify);
    window.addEventListener('offline',verify);
    document.addEventListener('visibilitychange',verify);
    return ()=>{
      observer.disconnect();
      window.removeEventListener('online',verify);
      window.removeEventListener('offline',verify);
      document.removeEventListener('visibilitychange',verify);
    };
  },[available,path]);
  if(!available) return null;
  return <aside className="pos-update-notice" role="status">
    <strong>Update available</strong>
    {safe?<button type="button" className="admin-primary" onClick={()=>{
      if(canApply(path)) window.location.reload();
      else setSafe(false);
    }}><RefreshCw size={15}/> Reload to update</button>:
      <span>{path==='/pos-terminal'?'Finish checkout and sync sales first.':'Save your work, then open Overview to update.'}</span>}
  </aside>;
}
