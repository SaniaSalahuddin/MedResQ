import {useEffect,useState} from 'react';import {api} from './api.js';import {usePrefs} from './prefs.jsx';
const C={AVAILABLE:'#16a34a',BUSY:'#e5283c',BROKEN_DOWN:'#64748b'};
export default function Fleet({onLocate}){
  const {t}=usePrefs(),[a,setA]=useState([]);
  useEffect(()=>{const l=()=>api('/ambulances').then(r=>setA(r.items)).catch(()=>{});l();const i=setInterval(l,3000);return()=>clearInterval(i)},[]);
  const n=s=>a.filter(x=>x.status===s).length;
  return <div className="rep"><div className="rhead"><div><h2>{t('Fleet status')}</h2><p>{t('Updates every few seconds.')}</p></div></div>
    <div className="kpis"><div className="kpi"><small>{t('TOTAL')}</small><b>{a.length}</b></div><div className="kpi"><small>{t('AVAILABLE')}</small><b style={{color:C.AVAILABLE}}>{n('AVAILABLE')}</b></div>
      <div className="kpi"><small>{t('BUSY')}</small><b style={{color:C.BUSY}}>{n('BUSY')}</b></div><div className="kpi"><small>{t('BROKEN DOWN')}</small><b>{n('BROKEN_DOWN')}</b></div></div>
    <div className="hgrid">{a.map(x=>{const c=C[x.status]||'#64748b';return <div className={'hc fc'+(x.status==='BUSY'?' busyc':'')} style={{'--c':c}} key={x._id||x.callSign}>
      <div className="row"><b>{x.callSign}</b><span className="tag" style={{background:c,color:'#fff'}}>{t(String(x.status).replaceAll('_',' '))}</span></div>
      <div className="mu">{Number(x.lat).toFixed(4)}, {Number(x.lng).toFixed(4)}</div>
      <button className="btn s b" onClick={()=>onLocate(x.callSign)}>{t('Locate')}</button></div>})}</div></div>}
