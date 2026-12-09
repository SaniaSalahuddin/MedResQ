let ctx;
const get=()=>ctx||(ctx=new (window.AudioContext||window.webkitAudioContext)());
export const unlockAudio=()=>{try{get().resume()}catch{}};
export function alarm(level){try{const c=get();c.resume();const n=level==='P1'?8:2,t0=c.currentTime;
  for(let i=0;i<n;i++){const o=c.createOscillator(),g=c.createGain(),t=t0+i*.24;o.type='triangle';o.frequency.value=i%2?660:900;
    g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.3,t+.03);g.gain.linearRampToValueAtTime(0,t+.22);o.connect(g);g.connect(c.destination);o.start(t);o.stop(t+.24)}}catch{}}
