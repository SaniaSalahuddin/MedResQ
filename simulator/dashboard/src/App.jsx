import {useEffect,useState} from 'react';import Intro from './Intro.jsx';import Dashboard from './Dashboard.jsx';import Track from './Track.jsx';
import {setToken} from './api.js';import {PrefsProvider,usePrefs} from './prefs.jsx';
function Shell(){
  const {t}=usePrefs(),[token,setT]=useState(null),[gone,setGone]=useState(false),[h,setH]=useState(location.hash);
  useEffect(()=>{const f=()=>setH(location.hash);addEventListener('hashchange',f);return()=>removeEventListener('hashchange',f)},[]);
  const m=h.match(/^#\/track\/([^/]+)\/([^/]+)/);if(m)return <Track id={m[1]} token={m[2]}/>;
  return <>
    {token&&<Dashboard token={token}/>}
    {!gone&&<Intro onAuth={x=>{setToken(x);window.__resqToken=x;setT(x)}} onGone={()=>setGone(true)}/>}
    <div className="ft">© OpenStreetMap contributors (ODbL) · Esri · ResQ-Sim — simulation, not a real emergency service</div>
  </>}
export default function App(){return <PrefsProvider><Shell/></PrefsProvider>}
