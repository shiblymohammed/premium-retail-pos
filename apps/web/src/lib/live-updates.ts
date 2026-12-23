import { useEffect, useRef } from 'react';

import { AUTH_CHANGE_EVENT, getStoredSession, type AuthSession } from './auth';

// Editors may outlive an access token. Keep their credentials current without resetting state.
export function useSessionRenewal(update:(session:AuthSession)=>void){
  const handle=useRef(update);
  useEffect(()=>{handle.current=update;});
  useEffect(()=>{
    const id=getStoredSession()?.user.id;
    const renewed=(event:Event)=>{
      const session=(event as CustomEvent<AuthSession|null>).detail;
      if(session && id && session.user.id===id) handle.current(session);
    };
    window.addEventListener(AUTH_CHANGE_EVENT,renewed);
    return ()=>window.removeEventListener(AUTH_CHANGE_EVENT,renewed);
  },[]);
}

const API = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/+$/, '');
const eventName='pos:refresh-data';
type Topic='stock'|'audits'|'transfers'|'team'|'drawer'|'inbox'|'all';

// Only screens with a safe data loader subscribe. Never navigate, remount or submit a form.
export function useLiveRefresh(topics:Topic[], refresh:()=>void, blocked=false) {
  const latest=useRef({topics,refresh,blocked});
  const pending=useRef(false);
  useEffect(()=>{
    latest.current={topics,refresh,blocked};
    if(!blocked && pending.current && !document.hidden) {
      pending.current=false;
      refresh();
    }
  });
  useEffect(()=>{
    const receive=(event:Event)=>{
      const changes=(event as CustomEvent<Set<Topic>>).detail;
      const current=latest.current;
      if(!changes.has('all') && !current.topics.some(topic=>changes.has(topic))) return;
      pending.current=current.blocked || document.hidden;
      if(!pending.current) current.refresh();
    };
    window.addEventListener(eventName,receive);
    return ()=>window.removeEventListener(eventName,receive);
  },[]);
}

export function connectUpdates(token:string) {
  let stopped=false, connected=false, retried=false;
  let stream:AbortController|undefined;
  let reconnect=0, flush=0, watchdog=0, failures=0, last=0;
  const changes=new Set<Topic>();
  function schedule(topic:Topic){
    changes.add(topic);
    if(flush || document.hidden || !navigator.onLine) return;
    // Merge bursts of writes into one revalidation, including focus + visibility events.
    flush=window.setTimeout(()=>{
      flush=0;
      if(document.hidden || !navigator.onLine) return;
      window.dispatchEvent(new CustomEvent(eventName,{detail:new Set(changes)}));
      changes.clear();
      last=Date.now();
    },Math.max(350,5000-(Date.now()-last)));
  }
  async function open(){
    if(stopped || stream || document.hidden || !navigator.onLine) return;
    const controller=new AbortController();
    stream=controller;
    const arm=()=>{
      clearTimeout(watchdog);
      watchdog=window.setTimeout(()=>controller.abort(),50_000);
    };
    arm();
    try {
      // EventSource cannot set an Authorization header. Keep the token out of URLs.
      const response=await fetch(API+'/updates/stream',{
        headers:{Authorization:'Bearer '+token,Accept:'text/event-stream'},
        signal:controller.signal,cache:'no-store'
      });
      if(!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) return;
      const reader=response.body.getReader();
      const decoder=new TextDecoder();
      let buffer='';
      while(!controller.signal.aborted){
        const {done,value}=await reader.read();
        if(done || controller.signal.aborted) break;
        buffer+=decoder.decode(value,{stream:true});
        const lines=buffer.split('\n');
        buffer=lines.pop()||'';
        for(const line of lines){
          if(!line.startsWith('data:')) continue;
          arm();
          const data=line.slice(5).trim();
          if(data==='ready'){
            connected=true;
            failures=0;
            if(retried) schedule('all');
          } else if(['stock','transfers','audits','team','drawer','inbox'].includes(data)){
            schedule(data as Topic);
          }
        }
      }
    } catch { /* Offline and rolling restarts use the same bounded retry below. */ }
    finally {
      clearTimeout(watchdog);
      connected=false;
      stream=undefined;
      retried=true;
      if(!stopped && !document.hidden && navigator.onLine){
        reconnect=window.setTimeout(open,Math.min(60_000,2000*2**Math.min(failures++,5))+Math.random()*1000);
      }
    }
  }
  function resume(){
    if(document.hidden || !navigator.onLine){
      clearTimeout(reconnect);
      stream?.abort();
      return;
    }
    if(!stream){clearTimeout(reconnect); void open();}
    schedule('all');
  }
  void open();
  const fallback=window.setInterval(()=>{if(!connected && !document.hidden) schedule('all');},60_000);
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('focus',resume);
  window.addEventListener('online',resume);
  window.addEventListener('offline',resume);
  return ()=>{
    stopped=true;
    stream?.abort();
    clearTimeout(watchdog);clearTimeout(reconnect);clearTimeout(flush);clearInterval(fallback);
    document.removeEventListener('visibilitychange',resume);
    window.removeEventListener('focus',resume);
    window.removeEventListener('online',resume);
    window.removeEventListener('offline',resume);
  };
}
