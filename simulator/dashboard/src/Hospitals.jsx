import {useEffect,useState} from 'react';import {api} from './api.js';import {usePrefs} from './prefs.jsx';
export default function Hospitals({onLocate}){
  const {t}=usePrefs(),[h,setH]=useState([]);
  useEffect(()=>{const l=()=>api('/hospitals').then(r=>setH(r.items)).catch(()=>{});l();const i=setInterval(l,5000);return()=>clearInterval(i)},[]);
  const tot=h.reduce((a,x)=>a+(x.totalBeds||0),0),av=h.reduce((a,x)=>a+(x.availableBeds||0),0),occ=tot?Math.round((tot-av)/tot*100):0;
  return <div className="rep"><div className="rhead"><div><h2>{t('Hospital capacity')}</h2><p>{t('Updates every few seconds.')} {t('Bed numbers are simulated estimates, not live hospital data.')}</p></div></div>
    <div className="kpis"><div className="kpi"><small>{t('TOTAL BEDS')}</small><b>{tot}</b></div><div className="kpi"><small>{t('BEDS AVAILABLE')}</small><b>{av}</b></div><div className="kpi"><small>{t('OCCUPANCY')}</small><b>{occ}%</b></div></div>
    <div className="hgrid">{h.map(x=>{const p=x.totalBeds?Math.round((x.totalBeds-x.availableBeds)/x.totalBeds*100):0,c=p>85?'#e5283c':p>60?'#f59e0b':'#16a34a';
      return <div className="hc" key={x._id}><div className="row"><b>{x.name}</b><span className="tag" style={{background:c,color:'#fff'}}>{x.availableBeds} {t('beds free')}</span></div>
        <div className="bar"><i style={{width:p+'%',background:c}}/></div><div className="mu">{x.totalBeds} {t('TOTAL BEDS').toLowerCase()} · {p}% {t('OCCUPANCY').toLowerCase()}</div>
        <div className="chips">{(x.specialties||[]).map(s=><span key={s} className="tag">{s}</span>)}</div>
        <button className="btn s b" onClick={()=>onLocate(x.lat,x.lng)}>{t('Show on map')}</button></div>})}</div></div>}
