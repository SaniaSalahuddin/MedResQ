import {useEffect,useMemo,useState} from 'react';import {api} from './api.js';import {usePrefs} from './prefs.jsx';
const nm=s=>String(s||'').replaceAll('_',' ');
const dur=s=>s==null?'—':s<90?Math.round(s)+' s':(s/60).toFixed(1)+' min';
const dt=d=>new Date(d).toLocaleString([], {day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
const TERM=['COMPLETED','REJECTED','CANCELLED','TIMED_OUT','FALSE_ALARM'];
const COL={COMPLETED:'#16a34a',CANCELLED:'#64748b',REJECTED:'#e5283c',TIMED_OUT:'#f59e0b',FALSE_ALARM:'#a855f7'};
const K=({l,v,s})=><div className="kpi"><small>{l}</small><b>{v}</b>{s&&<span>{s}</span>}</div>;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const Bars=({d,lab})=>{const mx=Math.max(1,...d),w=300/d.length;return <svg viewBox="0 0 300 122" className="bars">{d.map((v,i)=><g key={i}><rect x={i*w+2} y={100-v/mx*88} width={w-4} height={Math.max(v/mx*88,v?3:1)} rx="3" fill={v?'#2563eb':'#cbd5e1'} opacity={v?1:.5}><title>{lab(i)}: {v}</title></rect>
  {v>0&&<text x={i*w+w/2} y={96-v/mx*88} fontSize="8" textAnchor="middle" fill="currentColor">{v}</text>}{i%(d.length>10?4:1)===0&&<text x={i*w+w/2} y="114" fontSize="8" textAnchor="middle" fill="#8b96b8">{lab(i)}</text>}</g>)}</svg>};
export default function Reports({onLocate}){
  const {t}=usePrefs();
  const [items,setItems]=useState([]),[m,setM]=useState(null),[q,setQ]=useState(''),[st,setSt]=useState('ALL'),[pr,setPr]=useState('ALL'),[d,setD]=useState(null),[err,setErr]=useState('');
  const load=async()=>{try{const [i,x]=await Promise.all([api('/incidents?limit=500'),api('/metrics')]);setItems(o=>same(o,i.items)?o:i.items);setM(o=>same(o,x)?o:x);setErr('')}catch(e){setErr(e.message)}};
  useEffect(()=>{load();const t=setInterval(load,30000);return()=>clearInterval(t)},[]);
  const rows=useMemo(()=>items.filter(x=>(st==='ALL'||(st==='ACTIVE'?!TERM.includes(x.status):x.status===st))&&(pr==='ALL'||x.priority===pr)&&
    (!q||[x._id,x.reporter?.name,x.reporter?.phone,x.location?.address,x.ai?.woundType,x.externalId].join(' ').toLowerCase().includes(q.toLowerCase()))),[items,q,st,pr]);
  const by=m?.incidents?.byStatus||{},tm=m?.timingSeconds||{},w=m?.webhooks||{},total=m?.incidents?.total||0;
  const hours=useMemo(()=>{const a=Array(24).fill(0),n=Date.now();items.forEach(x=>{const h=Math.floor((n-new Date(x.createdAt))/36e5);if(h>=0&&h<24)a[23-h]++});return a},[items]);
  const days=useMemo(()=>{const a=Array(7).fill(0),n=Date.now();items.forEach(x=>{const k=Math.floor((n-new Date(x.createdAt))/864e5);if(k>=0&&k<7)a[6-k]++});return a},[items]);
  const prio=['P1','P2','P3'].map(p=>[p,items.filter(x=>x.priority===p).length]);
  const sev=['Severe','Moderate','Mild'].map(s=>[s,items.filter(x=>x.ai?.severity===s).length]);
  const csv=()=>{const h=['id','externalId','created','reporter','phone','address','lat','lng','victims','priority','severity','wound','status'];
    const r=rows.map(x=>[x._id,x.externalId||'',x.createdAt,x.reporter?.name||'',x.reporter?.phone||'',x.location?.address||'',x.location?.lat,x.location?.lng,x.victimCount,x.priority,x.ai?.severity||'',x.ai?.woundType||'',x.status]);
    const b=new Blob([[h,...r].map(l=>l.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\n')],{type:'text/csv'});
    const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='resq-incidents.csv';a.click()};
  const open=async id=>setD(await api('/incidents/'+id));
  return <div className="rep">
    <div className="rhead"><div><h2>{t('Reports and records')}</h2><p>{t('Every incident is stored in the database with its full status history.')} {err&&<b style={{color:'#e5283c'}}>{err}</b>}</p></div><div className="acts"><button className="btn s g" onClick={load}>{t('Refresh')}</button><button className="btn s b" onClick={csv}>{t('Export CSV')} ({rows.length})</button></div></div>
    <div className="kpis">
      <K l={t("TOTAL INCIDENTS")} v={total}/><K l={t("COMPLETED")} v={by.COMPLETED||0} s={total?Math.round((by.COMPLETED||0)/total*100)+'% of all':''}/>
      <K l={t("ACTIVE NOW")} v={items.filter(x=>!TERM.includes(x.status)).length}/><K l={t("ACCEPT TIME")} v={dur(tm.avgReceiveToAccept)} s="received to accepted"/>
      <K l={t("DISPATCH TIME")} v={dur(tm.avgAcceptToAssign)} s="accepted to assigned"/><K l={t("TO SCENE")} v={dur(tm.avgSubmitToArrivalAtScene)} s="report to arrival"/>
      <K l={t("TO HOSPITAL")} v={dur(tm.avgSubmitToArrivalAtHospital)} s="report to hospital"/><K l={t("ETA ERROR")} v={dur(m?.etaAbsoluteErrorSeconds?.mean)} s={(m?.etaAbsoluteErrorSeconds?.samples||0)+' samples'}/>
      <K l={t("ALERTS DELIVERED")} v={w.deliveryRatePct!=null?w.deliveryRatePct+'%':'—'} s={`${w.delivered||0}/${w.total||0} webhooks, ${w.deadLettered||0} failed`}/><K l={t("ESCALATIONS")} v={m?.escalations??0}/></div>
    <div className="charts">
      <div className="box"><h3>{t('By status')}</h3>{Object.entries(by).map(([k,v])=><div className="br" key={k}><span>{nm(k)}</span><div><i style={{width:v/Math.max(1,...Object.values(by))*100+'%',background:COL[k]||'#2563eb'}}/></div><b>{v}</b></div>)}{!total&&<p className="mu">—</p>}</div>
      <div className="box"><h3>{t('Incidents per hour (last 24h)')}</h3><Bars d={hours} lab={i=>new Date(Date.now()-(23-i)*36e5).getHours()+'h'}/></div>
      <div className="box"><h3>{t('Incidents per day (last 7 days)')}</h3><Bars d={days} lab={i=>new Date(Date.now()-(6-i)*864e5).toLocaleDateString([],{weekday:'short'})}/></div>
      <div className="box"><h3>{t('By priority')}</h3>{prio.map(([k,v])=><div className="br" key={k}><span>{k}</span><div><i style={{width:v/Math.max(1,items.length)*100+'%',background:k==='P1'?'#e5283c':k==='P2'?'#f59e0b':'#16a34a'}}/></div><b>{v}</b></div>)}
        <h3 style={{marginTop:14}}>{t('By AI severity')}</h3>{sev.map(([k,v])=><div className="br" key={k}><span>{k}</span><div><i style={{width:v/Math.max(1,items.length)*100+'%',background:'#2563eb'}}/></div><b>{v}</b></div>)}</div></div>
    <div className="box"><div className="filters"><input placeholder={t("Search name, phone, address, case ID")} value={q} onChange={e=>setQ(e.target.value)}/>
      <select value={st} onChange={e=>setSt(e.target.value)}>{['ALL','ACTIVE','COMPLETED','CANCELLED','REJECTED','TIMED_OUT','FALSE_ALARM'].map(s=><option key={s} value={s}>{t(nm(s))}</option>)}</select>
      <select value={pr} onChange={e=>setPr(e.target.value)}>{['ALL','P1','P2','P3'].map(s=><option key={s}>{s}</option>)}</select></div>
      <div className="tw"><table><thead><tr><th>{t('Time')}</th><th>{t('Case')}</th><th>{t('Reporter')}</th><th>{t('Location')}</th><th>{t('Priority')}</th><th>{t('AI')}</th><th>{t('Victims')}</th><th>{t('Status')}</th></tr></thead>
        <tbody>{rows.map(x=><tr key={x._id} onClick={()=>open(x._id)}><td>{dt(x.createdAt)}</td><td className="mono">{String(x._id).slice(-6).toUpperCase()}</td><td>{x.reporter?.name||'—'}<br/><span className="mu">{x.reporter?.phone}</span></td>
          <td>{x.location?.address||`${x.location?.lat?.toFixed(4)}, ${x.location?.lng?.toFixed(4)}`}</td><td><span className={'tag '+x.priority}>{x.priority}</span></td><td>{x.ai?.woundType||'—'}<br/><span className="mu">{x.ai?.severity||''}</span></td><td>{x.victimCount}</td><td><span className="tag">{t(nm(x.status))}</span></td></tr>)}
          {!rows.length&&<tr><td colSpan="8" className="mu" style={{textAlign:'center',padding:24}}>{t('No matching records.')}</td></tr>}</tbody></table></div></div>
    {d&&<div className="drw"><div className="row"><b>Case {String(d._id).slice(-6).toUpperCase()}</b><button className="btn s g" onClick={()=>setD(null)}>{t('Close')}</button></div>
      <div className="row"><span className={'tag '+d.priority}>{d.priority}</span><span className="tag">{nm(d.status)}</span></div>
      <div className="mu">{d.reporter?.name} · {d.reporter?.phone}<br/>{d.location?.address} ({d.location?.lat}, {d.location?.lng})<br/>Created {dt(d.createdAt)}{d.externalId&&' · MedResQ ID '+d.externalId}</div>
      <div className="st" style={{textAlign:'left'}}><b style={{fontSize:'.9rem'}}>AI report</b><div className="mu">{d.ai?.woundType||'—'} · {d.ai?.severity||'—'}{d.ai?.confidence!=null&&` (${Math.round(d.ai.confidence*100)}%)`}{d.ai?.bleeding&&` · ${d.ai.bleeding}`}<br/>{d.victimCount} victim(s) · {d.consciousness}{d.ai?.transcript&&<><br/><b>Voice{d.ai?.detectedLanguage?` (${d.ai.detectedLanguage})`:''}:</b> <span dir="auto">{d.ai.transcript}</span></>}{d.ai?.transcriptEn&&<><br/><b>English:</b> {d.ai.transcriptEn}</>}</div></div>
      {d.dispatch&&<div className="st" style={{textAlign:'left'}}><b style={{fontSize:'.9rem'}}>Dispatch</b><div className="mu">Ambulance {d.dispatch.ambulance?.callSign}<br/>Hospital {d.dispatch.hospital?.name||'—'}<br/>Predicted ETA {dur(d.dispatch.predictedEtaSeconds)}<br/>Route source {d.dispatch.routeSource}</div></div>}
      {d.media?.imageUrl&&<img src={d.media.imageUrl} alt="Scene" style={{width:'100%',borderRadius:10}} onError={e=>e.target.style.display='none'}/>}
      <b style={{fontSize:'.9rem'}}>{t('Timeline')}</b><div className="tl">{(d.events||[]).map((e,i)=><div key={i}><b>{nm(e.status)}</b> <span className="mu">{new Date(e.at).toLocaleTimeString()} · {e.actor}</span><br/><span className="mu">{e.note}</span></div>)}</div>
      <button className="btn s b" onClick={()=>onLocate(d._id)}>{t('Show on live map')}</button></div>}
  </div>}
