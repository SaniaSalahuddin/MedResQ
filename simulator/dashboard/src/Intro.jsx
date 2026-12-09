import {useState} from 'react';import {post,API} from './api.js';import {usePrefs} from './prefs.jsx';import {unlockAudio} from './sound.js';
const rnd=s=>()=>(s=(s*16807)%2147483647)/2147483647;
function Sky({seed,min,max,fill,lit,cls}){const r=rnd(seed),b=[],w=[];let x=0;
  while(x<1200){const bw=42+r()*72,h=min+r()*(max-min);b.push(<rect key={x} x={x} y={300-h} width={bw} height={h} fill={fill}/>);
    if(lit)for(let k=0;k<5;k++)if(r()<.5)w.push(<rect key={x+'w'+k} x={x+8+r()*(bw-22)} y={300-h+12+r()*(h-34)} width="5" height="7" rx="1" fill="#ffd27a" opacity={.3+r()*.5}/>);x+=bw+r()*10}
  return <svg className={'sky '+cls} viewBox="0 0 1200 300" preserveAspectRatio="xMinYMax slice">{b}{w}</svg>}
const Wheel=({cx})=><g><circle cx={cx} cy="196" r="42" fill="#0a0f1d"/><g className="spin"><circle cx={cx} cy="196" r="33" fill="#161d33"/><circle cx={cx} cy="196" r="17" fill="#cdd5ea"/>
  {[0,60,120].map(a=><rect key={a} x={cx-1.5} y="180" width="3" height="32" fill="#8b97b8" transform={`rotate(${a} ${cx} 196)`}/>)}<circle cx={cx} cy="196" r="5" fill="#161d33"/></g></g>;
function Ambulance(){return <svg viewBox="-280 0 840 250" className="ambsvg" aria-hidden="true">
  <defs><linearGradient id="beam" x1="1" x2="0"><stop offset="0" stopColor="#fff3cf" stopOpacity=".55"/><stop offset="1" stopColor="#fff3cf" stopOpacity="0"/></linearGradient>
    <linearGradient id="bd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffffff"/><stop offset="1" stopColor="#dfe5f5"/></linearGradient></defs>
  <path d="M44 124 L-270 60 V205 Z" fill="url(#beam)"/>
  <ellipse cx="290" cy="240" rx="260" ry="9" fill="#000" opacity=".4"/>
  <circle className="gl r" cx="195" cy="30" r="38" fill="#ff2a3f"/><circle className="gl b" cx="240" cy="30" r="38" fill="#2f8dff"/>
  <g className="bob">
    <rect x="150" y="40" width="380" height="152" rx="18" fill="url(#bd)"/>
    <path d="M152 60 H102 Q90 60 82 72 L46 128 Q40 136 40 146 V192 H152 Z" fill="url(#bd)"/>
    <path d="M140 74 H106 Q99 74 95 80 L68 124 H140 Z" fill="#172443"/><path d="M140 74 H118 L92 124 H110 Z" fill="#fff" opacity=".12"/>
    <rect x="40" y="140" width="490" height="16" fill="#e5283c"/><rect x="40" y="156" width="490" height="3" fill="#b81c2d"/>
    <rect x="318" y="82" width="52" height="16" rx="2" fill="#e5283c"/><rect x="336" y="64" width="16" height="52" rx="2" fill="#e5283c" transform="translate(-0,0)"/>
    <path d="M507 52 V190" stroke="#c4cde3" strokeWidth="2"/><rect x="486" y="118" width="14" height="5" rx="2" fill="#aab4cf"/>
    <rect x="168" y="26" width="102" height="14" rx="6" fill="#26324d"/><rect x="173" y="29" width="44" height="8" rx="3" className="lb r"/><rect x="221" y="29" width="44" height="8" rx="3" className="lb b"/>
    <rect x="34" y="176" width="24" height="16" rx="4" fill="#9aa6c3"/><rect x="40" y="116" width="12" height="16" rx="3" fill="#fff6d6"/>
    <text x="240" y="132" fontSize="15" fontWeight="800" fill="#e5283c" letterSpacing="3" fontFamily="Sora,sans-serif">AMBULANCE</text></g>
  <Wheel cx="120"/><Wheel cx="440"/></svg>}
export default function Intro({onAuth,onGone}){
  const {t,lang,setLang}=usePrefs(),[err,setErr]=useState(''),[out,setOut]=useState(false),[busy,setBusy]=useState(false);
  async function submit(e){e.preventDefault();setErr('');setBusy(true);unlockAudio();const f=new FormData(e.target);
    try{const r=await post('/auth/login',{username:f.get('u'),password:f.get('p')});setOut(true);onAuth(r.token);setTimeout(onGone,1300)}
    catch(x){setBusy(false);setErr(x.message==='Failed to fetch'?`Cannot reach ${API} — is the backend running?`:x.message)}}
  return <div id="intro" className={out?'out':''}>
    <button type="button" className="langsw" onClick={()=>setLang(lang==='ur'?'en':'ur')}>{lang==='ur'?'English':'اردو'}</button><i className="orb r"/><i className="orb b"/><i className="gridbg"/>
    <div className="copy">
      <div className="logo"><svg viewBox="0 0 28 28" width="34" height="34"><rect width="28" height="28" rx="8" fill="#e5283c"/><path d="M11.5 6h5v5.5H22v5h-5.5V22h-5v-5.5H6v-5h5.5z" fill="#fff"/></svg><b>ResQ</b><em>SIM</em></div>
      <h1><span>{t('Every second counts.')}</span><span>{t('Dispatch with confidence.')}</span></h1>
      <p>{t('Live ambulance tracking, AI-assisted triage and hospital pre-alerts in one control room.')}</p>
      <form className="login" onSubmit={submit}>
        <label>{t('Dispatcher sign in')}</label>
        <input name="u" defaultValue="dispatcher" placeholder="Username" autoComplete="username"/>
        <input name="p" type="password" defaultValue="dispatch123" placeholder="Password" autoComplete="current-password"/>
        <button className="btn" disabled={busy}>{t(busy?'Signing in…':'Enter control room')}</button><div id="err">{err}</div>
      </form></div>
    <div className="skyw"><Sky cls="far" seed={7} min={50} max={150} fill="#1b1245"/><Sky cls="near" seed={21} min={80} max={210} fill="#120c30" lit/></div>
    <div className="road"/>
    <div className="go"><div className="stage"><div className="spill"/><i className="sl a"/><i className="sl b"/><i className="sl c"/><Ambulance/></div></div>
  </div>}
