export const API=import.meta.env.VITE_API_URL||'http://localhost:5001';
export const DEV_KEY=import.meta.env.VITE_DEV_API_KEY||'medresq-dev-key';
let tok=null;export const setToken=t=>tok=t;
export async function api(p,o={}){
  const r=await fetch(API+'/api/v1'+p,{...o,headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{}),...(o.headers||{})}});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.message||r.statusText);return j}
export const post=(p,b)=>api(p,{method:'POST',body:JSON.stringify(b||{})});
