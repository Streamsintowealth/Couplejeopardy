import { firebaseConfig } from './firebase-config.js';
const SDK='https://www.gstatic.com/firebasejs/10.14.1/';
const $=id=>document.getElementById(id);
const setText=(id,t)=>{$(id).textContent=t;};
const nonce=()=>Array.from(crypto.getRandomValues(new Uint8Array(12)),v=>v.toString(16).padStart(2,'0')).join('');
const teamKey=i=>'t'+i;
const errorText=e=>e?.code ? `${e.code}: ${e.message}` : String(e?.message||e);
let connectionPromise;
async function connect(){
 if(connectionPromise)return connectionPromise;
 connectionPromise=(async()=>{
  if(!firebaseConfig.apiKey||firebaseConfig.apiKey.includes('PASTE_')||!firebaseConfig.databaseURL||firebaseConfig.databaseURL.includes('YOUR_'))throw Error('Firebase is not configured. Edit firebase-config.js and upload it to GitHub.');
  const [app,auth,db]=await Promise.all([import(SDK+'firebase-app.js'),import(SDK+'firebase-auth.js'),import(SDK+'firebase-database.js')]);
  const instance=app.initializeApp(firebaseConfig);const a=auth.getAuth(instance);
  // Separate tabs in different browser profiles/devices receive their own anonymous identity.
  await auth.setPersistence(a,auth.browserSessionPersistence);
  await a.authStateReady();const user=a.currentUser||(await auth.signInAnonymously(a)).user;
  const database=db.getDatabase(instance);let online=false,offset=0;
  db.onValue(db.ref(database,'.info/connected'),s=>{online=s.val()===true;});
  db.onValue(db.ref(database,'.info/serverTimeOffset'),s=>{offset=Number(s.val())||0;});
  return {db,database,uid:user.uid,online:()=>online,now:()=>Date.now()+offset,ref:path=>db.ref(database,path)};
 })().catch(e=>{connectionPromise=null;throw e;});return connectionPromise;
}
const waitOnline=async c=>{for(let i=0;i<100&&!c.online();i++)await new Promise(r=>setTimeout(r,100));if(!c.online())throw Error('Firebase is not connected. Check your database URL and internet connection.');};
const roomPath=code=>'jeopardyRooms/'+code;
function gateClosed(){return {id:nonce(),status:'closed',expiresAt:0};}
export function setupHost(game){
 let c=null,code=null,roomRef=null,unsubscribe=null,phase='idle',expected=null,clock=null,room=null,lastNames='',creating=false,closed=false;
 const status=t=>setText('wirelessStatus',t);
 const clueStatus=t=>setText('wirelessClueStatus',t);
 const active=()=>!!roomRef;
 function stopWatch(){clearInterval(clock);clock=null;}
 function renderLobby(){
  $('wirelessLobby').hidden=!active();$('createRoom').disabled=creating||active();$('endRoom').disabled=!active();
  const names=game.names();const joined=room?.members||{};setText('wirelessMembers',names.map((n,i)=>`${n}: ${joined[teamKey(i)]?'joined':'waiting'}`).join('  •  '));
 }
 function syncNames(){if(!active())return;const names=Object.fromEntries(game.names().map((n,i)=>[teamKey(i),n]));const serialized=JSON.stringify(names);if(serialized===lastNames)return;lastNames=serialized;c.db.set(c.ref(roomPath(code)+'/teams'),names).catch(e=>{lastNames='';status(errorText(e));});}
 function decorate(){
  $('wirelessClue').hidden=!active()||!game.normalClue();
  $('rearmBuzz').disabled=!active()||!game.canArm()||phase==='waiting';
  if(active()&&game.normalClue()&&(phase==='waiting'||phase==='expired')){
   $('correct').disabled=true;$('incorrect').disabled=true;$('pause').disabled=true;
   setText('respondingTeam','Waiting for first buzz…');setText('transferLabel','Phones are open. Host may also select a team manually.');
   for(const [i,b] of Array.from($('answerTeams').children).entries()){b.disabled=game.attempted().includes(i);b.classList.remove('selected');}
  }
  if(active()){$('plus').disabled=true;$('minus').disabled=true;}
 }
 function closeGate(){stopWatch();expected=null;phase='idle';clueStatus('Buzzers locked');if(active())c.db.set(c.ref(roomPath(code)+'/gate'),gateClosed()).catch(e=>status(errorText(e)));}
 function choose(i){if(!['waiting','expired'].includes(phase)||!game.canArm()||game.attempted().includes(i))return;closeGate();clueStatus(game.names()[i]+' selected by host');game.respond(i);}
 function arm(){
  if(!active()||!game.canArm())return false;
  if(!c.online()){clueStatus('Firebase disconnected. Select a team manually or close the room.');phase='expired';expected=null;game.wait();decorate();return true;}
  stopWatch();phase='waiting';expected=nonce();const id=expected;
  const eligible=Object.fromEntries(game.names().map((_,i)=>[teamKey(i),!game.attempted().includes(i)]).filter(x=>x[1]));
  const expiresAt=c.now()+20000;
  game.wait();clueStatus('Opening buzzers…');decorate();
  c.db.set(c.ref(roomPath(code)+'/gate'),{id,status:'open',eligible,expiresAt}).then(()=>{if(expected===id&&phase==='waiting')clueStatus('BUZZ NOW • 20-second window');}).catch(e=>{if(expected===id){stopWatch();expected=null;phase='expired';clueStatus('Could not open buzzers: '+errorText(e));decorate();}});
  clock=setInterval(()=>{if(expected!==id||phase!=='waiting')return;const left=Math.max(0,Math.ceil((expiresAt-c.now())/1000));setText('clock',left+'s');$('bar').style.width=(left/20*100)+'%';if(!left){stopWatch();clueStatus('Buzz window expired. Reopen buzzers or select a team manually.');phase='expired';game.expire();decorate();}},200);
  return true;
 }
 function onRoom(snap){
  if(!active())return;room=snap.val();if(!room){status('Room no longer exists. End this room and create another.');return;}
  renderLobby();const g=room.gate;const w=g?.winner;
  if(!['waiting','expired'].includes(phase)||!expected||g?.id!==expected||!w||w.round!==expected)return;
  const i=Number(w.team.slice(1));if(!Number.isInteger(i)||!game.canArm()||game.attempted().includes(i)||!game.names()[i])return;
  stopWatch();expected=null;phase='answered';clueStatus('FIRST BUZZ: '+game.names()[i]);game.respond(i);game.buzzSound();decorate();
 }
 function resetLocal(){stopWatch();unsubscribe?.();unsubscribe=null;roomRef=null;code=null;room=null;expected=null;phase='idle';lastNames='';$('wirelessLobby').hidden=true;game.refresh();renderLobby();decorate();}
 $('createRoom').onclick=async()=>{
  if(active()||creating)return;creating=true;renderLobby();status('Connecting to Firebase…');
  try{c=await connect();await waitOnline(c);const next=nonce();const ref=c.ref(roomPath(next));const teams=Object.fromEntries(game.names().map((n,i)=>[teamKey(i),n]));await c.db.set(ref,{host:c.uid,teams,gate:gateClosed(),createdAt:c.db.serverTimestamp()});code=next;roomRef=ref;lastNames=JSON.stringify(teams);closed=false;
   const join=new URL('./buzzer.html',location.href);join.searchParams.set('room',code);$('joinLink').href=join.href;setText('joinLink',join.href);setText('roomCode',code);$('qr').replaceChildren();
   try{if(window.QRCode)new window.QRCode($('qr'),{text:join.href,width:150,height:150,correctLevel:window.QRCode.CorrectLevel.M});else setText('qr','QR unavailable; use the join link.');}catch{setText('qr','Use the join link instead.');}
   unsubscribe=c.db.onValue(ref,onRoom,e=>status(errorText(e)));status('Room live. Phones can join.');game.refresh();
  }catch(e){status(errorText(e));}finally{creating=false;renderLobby();}
 };
 $('copyJoin').onclick=async()=>{try{await navigator.clipboard.writeText($('joinLink').href);status('Join link copied.');}catch{status('Copy the join link manually.');}};
 $('endRoom').onclick=async()=>{if(!active()||!confirm('End this room and disconnect all phones?'))return;const ref=roomRef;closeGate();try{await c.db.remove(ref);resetLocal();status('Room ended. Manual play is available.');}catch(e){status('Could not end room: '+errorText(e));}};
 $('rearmBuzz').onclick=()=>arm();
 const monitor=setInterval(()=>{if(active()&&!c.online()){if(!closed){closed=true;status('Connection lost. Phones cannot buzz until Firebase reconnects.');}}else if(active()&&closed){closed=false;status('Connected again. Reopen buzzers if needed.');}},1000);
 renderLobby();status('Ready to create a room.');
 return {active,waiting:()=>phase==='waiting'||phase==='expired',arm,choose,closeGate,syncNames,decorate};
}
export async function setupPhone(){
 const message=t=>setText('phoneStatus',t);const code=new URLSearchParams(location.search).get('room')||'';
 if(!/^[a-f0-9]{24}$/.test(code)){message('Invalid room link. Scan the host’s QR code or ask for a new link.');return;}
 let c,room=null,selected=null,busy=false,joining=false,chosenRound=null;const buzz=$('buzz');
 function draw(){
  const g=room?.gate,w=g?.winner;const connected=c?.online();const eligible=!!selected&&!!g?.eligible?.[selected];const available=!!connected&&g?.status==='open'&&g.expiresAt>c.now()&&eligible&&!w&&!busy&&chosenRound!==g.id;
  buzz.disabled=!available; $('phoneTeams').hidden=!!selected; $('phoneBuzzArea').hidden=!selected;
  if(!room){message('Room ended or not found. Ask the host for a new link.');return;}
  if(!connected){message('Reconnecting…');return;}
  if(!selected){message('Choose your team. One phone per team.');return;}
  setText('phoneTeamName',room.teams?.[selected]||'Your team');
  if(busy){message('Sending your buzz…');buzz.textContent='WAIT';}
  else if(w&&g.status==='open'){message(w.team===selected?'YOU BUZZED FIRST!':(room.teams?.[w.team]||'Another team')+' buzzed first.');buzz.textContent=w.team===selected?'FIRST!':'LOCKED';}
  else if(available){message('Buzzers open — tap now!');buzz.textContent='BUZZ!';}
  else{message(g?.status==='open'&&g.expiresAt>c.now()&&!eligible?'Your team cannot buzz on this clue.':'Waiting for the host…');buzz.textContent='LOCKED';}
 }
 function teams(){const list=$('phoneTeams');list.replaceChildren();if(!room?.teams)return;for(const [key,name] of Object.entries(room.teams)){const b=document.createElement('button');const owner=room.members?.[key];b.textContent=name+(owner&&owner!==c.uid?' • taken':'');b.disabled=joining||!!owner&&owner!==c.uid;b.onclick=async()=>{if(joining||selected)return;joining=true;teams();try{await c.db.set(c.ref(roomPath(code)+'/members/'+key),c.uid);selected=key;draw();}catch(e){message('Team unavailable. Choose another team. '+errorText(e));}finally{joining=false;teams();}};list.append(b);}}
 try{message('Connecting…');c=await connect();await waitOnline(c);c.db.onValue(c.ref(roomPath(code)),s=>{room=s.val();if(room){if(selected&&room.members?.[selected]!==c.uid)selected=null;if(!selected&&!joining)selected=Object.keys(room.members||{}).find(k=>room.members[k]===c.uid)||null;teams();}draw();},e=>message(errorText(e)));}
 catch(e){message(errorText(e));return;}
 buzz.onclick=async()=>{if(buzz.disabled||!room?.gate||!selected)return;const round=room.gate.id;busy=true;chosenRound=round;draw();try{await c.db.set(c.ref(roomPath(code)+'/gate/winner'),{uid:c.uid,team:selected,round});}catch(e){/* A simultaneous earlier buzz, expired gate or stale round is rejected by the server. */}finally{busy=false;draw();}};
 setInterval(draw,250);
}
