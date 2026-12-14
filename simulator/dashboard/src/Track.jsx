import {useEffect,useRef,useState} from 'react';import L from 'leaflet';import 'leaflet/dist/leaflet.css';import {io} from 'socket.io-client';
import {API} from './api.js';import {usePrefs} from './prefs.jsx';import {AMB_SVG} from './icons.js';
const fmt=s=>s==null?'--:--':String(Math.floor(s/60)).padStart(2,'0')+':'+String(Math.round(s%60)).padStart(2,'0');
const STEP=['RECEIVED','ASSIGNED','TO_SCENE','AT_SCENE','TO_HOSPITAL','DONE'];
export default function Track({id,token}){
  const {t,lang,setLang,theme,setTheme}=usePrefs(),el=useRef(),M=useRef({}),[status,setStatus]=useState('RECEIVED'),[live,setLive]=useState(null),[conn,setConn]=useState(false),[call,setCall]=useState('');
  useEffect(()=>{
    const m=M.current;m.map=L.map(el.current,{zoomControl:false}).setView([32.0836,72.6711],14);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(m.map);
    const s=io(API,{auth:{incidentId:id,trackingToken:token}});
    s.on('subscribed',()=>setConn(true));s.on('disconnect',()=>setConn(false));
    s.on('incident:status',e=>setStatus(e.status));
    s.on('dispatch:assigned',e=>{if(e.status)setStatus(e.status);setCall(e.callSign||'');setLive(o=>({...o,eta:e.etaSeconds,pct:e.leg==='TO_HOSPITAL'?0:(e.progressPct??o?.pct??0),phase:e.phase||o?.phase}));if(e.route?.length>1){if(m.route)m.map.removeLayer(m.route);m.route=L.polyline(e.route,{color:'#2f8dff',weight:5,dashArray:'12 10'}).addTo(m.map);m.map.fitBounds(m.route.getBounds(),{padding:[60,60]})}});
    s.on('ambulance:position',e=>{if(e.status)setStatus(e.status);setCall(e.callSign||'');setLive({eta:e.etaSeconds,pct:e.progressPct,phase:e.phase,dwell:e.dwellRemainingS});
      if(!m.amb)m.amb=L.marker([e.lat,e.lng],{icon:L.divIcon({className:'amb busy',html:'<div>'+AMB_SVG+'</div>',iconSize:[24,44]}),zIndexOffset:1000}).addTo(m.map);
      const from=m.amb.getLatLng(),to=L.latLng(e.lat,e.lng),start=performance.now(),duration=900;
      if(m.moveFrame)cancelAnimationFrame(m.moveFrame);
      const move=now=>{const k=Math.min((now-start)/duration,1),ease=k*k*(3-2*k);m.amb.setLatLng([from.lat+(to.lat-from.lat)*ease,from.lng+(to.lng-from.lng)*ease]);if(k<1)m.moveFrame=requestAnimationFrame(move)};
      m.moveFrame=requestAnimationFrame(move);
      const d=m.amb.getElement()?.firstChild;if(d)d.style.transform=`rotate(${e.heading||0}deg)`;m.map.panTo([e.lat,e.lng],{animate:true,duration:.9})});
    return()=>{s.close();m.map.remove()}},[]);
  const ph=live?.phase,closed=['REJECTED','CANCELLED','FALSE_ALARM','TIMED_OUT'].includes(status);
  let idx=0,title='Your report was received',sub='A dispatcher is reviewing your case.';
  if(['AMBULANCE_ASSIGNED','EN_ROUTE_TO_SCENE'].includes(status)||ph==='TO_SCENE'){idx=2;title='Help is on the way';sub='Stay where you are and keep your phone nearby.'}
  if(status==='ARRIVED_AT_SCENE'||ph==='AT_SCENE'){idx=3;title='Ambulance has arrived';sub=''}
  if(status==='TRANSPORTING'||ph==='TO_HOSPITAL'){idx=4;title='Patient is being taken to hospital';sub=''}
  if(['ARRIVED_AT_HOSPITAL','COMPLETED'].includes(status)||ph==='AT_HOSPITAL'){idx=5;title='Arrived at hospital';sub=''}
  if(closed){idx=0;title='Case closed';sub=status.replaceAll('_',' ')}
  if(idx===0&&!closed&&status==='ACCEPTED')sub='Waiting for an ambulance to be assigned.';
  return <div className="trk"><div ref={el} id="tmap"/>
    <div className="tbar"><b>ResQ · {t('Live tracking')}</b><span className="mu">{conn?'● LIVE':t('Connecting…')}</span>
      <span style={{marginInlineStart:'auto',display:'flex',gap:6}}><button className="tbtn" onClick={()=>setLang(lang==='ur'?'en':'ur')}>{lang==='ur'?'EN':'اردو'}</button><button className="tbtn" onClick={()=>setTheme(theme==='dark'?'light':'dark')}>{t(theme==='dark'?'Light':'Dark')}</button></span></div>
    <div className="sheet"><div className="steps">{STEP.map((_,i)=><i key={i} className={i<=idx&&!closed?'d':''}/>)}</div>
      <h2>{t(title)}</h2>{sub&&<p className="mu">{t(sub)}</p>}
      {idx>=2&&idx<5&&!closed&&<div className="row"><div><small>{t('Arriving in')}</small><div className="eta">{fmt(live?.eta)}</div></div><div style={{textAlign:'end'}}><small>{t('Ambulance')}</small><div className="eta sm">{call||'—'}</div></div></div>}
      <a className="btn call" href="tel:1122">{t('Call 1122')}</a><p className="mu small">{t('This is a simulation. For a real emergency call 1122.')}</p></div></div>}
