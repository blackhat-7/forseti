import {copy, initial, readProgram, same, verify, repair} from './domain.js';
const KEY='programme-studio-v1';
export const control=id=>document.querySelector('[data-testid="'+id+'"]');
const $=id=>document.getElementById(id);
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const fmt=n=>Number.isFinite(n)?String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0'):'—';
let state;
let history=[];
try {
  const stored=JSON.parse(localStorage.getItem(KEY)||'null');
  state=stored?.state??null;history=Array.isArray(stored?.history)?stored.history:[];
}catch{state=null}
let proposed=null;
export const current=()=>state;
function save(){localStorage.setItem(KEY,JSON.stringify({state,history:history.slice(-12)}))}
export function status(text,error=false){
  const el=control('status');el.textContent=text;el.className='status '+(error?'error':'success');
}
function clearRepair(){
  proposed=null;control('repair-preview').textContent='No repair preview.';
  control('apply-repair').disabled=true;
}
export function commit(next,msg){
  if(state)history.push(copy(state));
  state=copy(next);save();clearRepair();render();status(msg);
}
function option(value,text){return '<option value="'+esc(value)+'">'+esc(text)+'</option>'}
function updateControls(){
  const old=control('session').value, venue=control('venue').value,d=control('day').value,t=control('start').value;
  const p=state?.program;
  control('session').innerHTML=p?p.sessions.map(s=>option(s.id,s.title+(s.locked?' · locked':''))).join(''):'<option value="">No programme</option>';
  control('venue').innerHTML=p?p.venues.map(v=>option(v.id,v.name)).join(''):'<option value="">No venue</option>';
  control('day').innerHTML=p?p.days.map(x=>option(x.day,x.label)).join(''):'<option value="1">Saturday</option><option value="2">Sunday</option>';
  if(p?.sessions.some(s=>s.id===old))control('session').value=old;
  if(p?.venues.some(v=>v.id===venue))control('venue').value=venue;
  if(p?.days.some(x=>String(x.day)===d))control('day').value=d;
  if(t)control('start').value=t;
  for(const name of ['session','venue','day','start','place','unplace','repair','publish','export'])control(name).disabled=!p;
  control('apply-repair').disabled=!proposed;
  control('undo').disabled=!history.length;
  updateInfo(false);
}
function updateInfo(setPlacement=true){
  const s=state?.program.sessions.find(x=>x.id===control('session').value), x=s&&state.placements[s.id];
  $('session-info').textContent=s?`${s.duration} min · setup ${s.setup} / teardown ${s.teardown} min\n${s.attendance} guests · ${s.accessible?'Accessible venue required':'Any accessibility'}\nEquipment: ${s.equipment.join(', ')||'none'}\n${s.locked?'Locked placement':s.mandatory?'Mandatory session':'Optional session'}\n${x?state.program.venues.find(v=>v.id===x.venueId)?.name+' · '+state.program.days.find(d=>d.day===x.day)?.label+' · '+fmt(x.start):'Currently unplaced'}`:'Choose a session to see its requirements.';
  if(s&&x&&setPlacement){control('venue').value=x.venueId;control('day').value=String(x.day);control('start').value=String(x.start)}
  $('clock').textContent=fmt(Number(control('start').value))+' · selected time';
  for(const name of ['place','unplace','repair'])control(name).disabled=!s; // let the user see the reason a locked move is invalid.
}
function metric(value,label){return '<div class="metric"><strong>'+esc(value)+'</strong><span>'+esc(label)+'</span></div>'}
function timeline(){
  if(!state){
    $('schedule-content').innerHTML='<div class="empty"><strong>Your programme starts here.</strong>Load an existing plan or open the example to see sessions and the timetable.</div>';
    return;
  }
  const p=state.program, query=$('filter').value.toLowerCase();
  const venue=id=>p.venues.find(v=>v.id===id)?.name??id;
  const matched=s=>!query||(s.title+' '+(state.placements[s.id]?venue(state.placements[s.id].venueId):'unplaced')+' '+s.id).toLowerCase().includes(query);
  const row=s=>{
    const x=state.placements[s.id], who=s.presenters.map(id=>p.presenters.find(j=>j.id===id)?.name??id).join(', ');
    const tag=s.locked?'Locked':x?venue(x.venueId):s.mandatory?'Unplaced':'Optional';
    return '<article class="slot" data-session="'+esc(s.id)+'"><time>'+esc(x?fmt(x.start):'—')+'</time><div><strong>'+esc(s.title)+'</strong><small>'+esc(who)+' · '+s.duration+' min</small></div><span class="tag '+(!x?'unplaced':s.locked?'locked':'')+'">'+esc(tag)+'</span></article>';
  };
  const sections=p.days.map(d=>{
    const rows=p.sessions.filter(s=>state.placements[s.id]?.day===d.day&&matched(s)).sort((a,b)=>state.placements[a.id].start-state.placements[b.id].start||a.title.localeCompare(b.title));
    return '<h3 class="day-title">'+esc(d.label)+'</h3>'+(rows.length?rows.map(row).join(''):'<p class="muted">No matching sessions.</p>');
  });
  const unplaced=p.sessions.filter(s=>!state.placements[s.id]&&matched(s));
  sections.push('<h3 class="day-title">Unplaced sessions</h3>'+(unplaced.length?unplaced.map(row).join(''):'<p class="muted">All sessions placed.</p>'));
  $('schedule-content').innerHTML=sections.join('');
}
export function render(){
  const p=state?.program;
  $('title').textContent=p?.title??'Build the weekend';
  const rows=p?.sessions??[], placed=rows.filter(s=>state.placements[s.id]).length, required=rows.filter(s=>s.mandatory&&!state.placements[s.id]).length;
  $('summary').textContent=p?`${p.venues.length} venues · ${p.presenters.length} presenters · ${rows.length} sessions`:'Bring in a festival programme to start planning.';
  $('counts').innerHTML=metric(rows.length,'Total sessions')+metric(placed,'Placed')+metric(required,'Mandatory remaining');
  $('publication').textContent=!state?.published?'No publication':state?.originalPublished?'Revision workspace':'Accepted programme';
  updateControls();timeline();document.dispatchEvent(new Event('programme-change'));
}
function importProgram(){
  try{
    const p=readProgram(control('import-json').value);
    history=[];state={schema:1,program:p,placements:initial(p),published:null};
    save();clearRepair();render();status('Imported '+p.title+'.');
  }catch(error){status(error.message,true)}
}
control('import-program').onclick=importProgram;
$('demo').onclick=async()=>{
  try{const data=await fetch('programme.json');if(!data.ok)throw Error('Example unavailable.');
    control('import-json').value=await data.text();importProgram()}
  catch(error){status(error.message,true)}
};
control('session').onchange=()=>{clearRepair(); updateInfo()};
for(const c of ['venue','day','start']) control(c).addEventListener('input',()=>{$('clock').textContent=fmt(Number(control('start').value))+' · selected time'});
$('filter').oninput=timeline;
control('place').onclick=()=>{
  if(!state)return;
  const id=control('session').value, s=state.program.sessions.find(s=>s.id===id);
  if(!s)return;
  if(s.locked){status('Locked session cannot move.',true);return}
  const start=Number(control('start').value);
  if(!control('start').value||!Number.isInteger(start)){status('Choose an integer time on the 15-minute grid.',true);return}
  const next={...state,placements:{...state.placements,[id]:{venueId:control('venue').value,day:Number(control('day').value),start}}};
  const errors=verify(next.program,next.placements,next.closure,false);
  if(errors.length){status(errors.join(' · '),true);return}
  commit(next,'Placement saved: '+s.title+'.');
};
control('unplace').onclick=()=>{
  if(!state)return;
  const s=state.program.sessions.find(s=>s.id===control('session').value);
  if(!s)return;
  if(s.locked){status('Locked session cannot be unplaced.',true);return}
  if(!state.placements[s.id]){status('Session already unplaced.');return}
  commit({...state,placements:{...state.placements,[s.id]:null}},'Session unplaced: '+s.title+'.');
};
control('undo').onclick=()=>{
  if(!history.length){status('No change to undo.',true);return}
  const previous=history.pop();
  // Undo restores draft decisions. Accepted publications and the first contingency baseline are enduring records.
  state={...previous,published:state.published,originalPublished:state.originalPublished??previous.originalPublished};
  save();clearRepair();render();status('Previous draft restored.');
};
control('repair').onclick=()=>{
  if(!state)return;
  clearRepair();
  const id=control('session').value,s=state.program.sessions.find(x=>x.id===id);
  if(!s)return;
  const answer=repair(state.program,state.placements,id,state.closure);
  if(!answer.rows){control('repair-preview').textContent=answer.reason;status(answer.reason,true);return}
  proposed=answer.rows;
  const changed=state.program.sessions.filter(s=>!same(state.placements[s.id],answer.rows[s.id]));
  const describe=x=>x?state.program.venues.find(v=>v.id===x.venueId)?.name+', '+state.program.days.find(d=>d.day===x.day)?.label+' at '+fmt(x.start):'Unplaced';
  const lines=changed.map(s=>'<div class="repair-line"><strong>'+esc(s.title)+' ('+esc(s.id)+')</strong><div class="muted">Before: '+esc(describe(state.placements[s.id]))+'</div><div>After: <span data-testid="repair-destination-'+esc(s.id)+'">'+esc(describe(answer.rows[s.id]))+'</span></div></div>');
  control('repair-preview').innerHTML=lines.length?'<strong>Proposed changes · '+changed.length+' sessions</strong>'+lines.join('')+'<p class="muted">All other placements stay as they are.</p>': 'Selected session already has a feasible placement.';
  control('apply-repair').disabled=false;status('Preview ready. Review the proposed changes before applying.');
};
control('apply-repair').onclick=()=>{
  if(!state||!proposed)return;
  const errors=verify(state.program,proposed,state.closure);
  if(errors.length){status(errors[0],true);clearRepair();return}
  commit({...state,placements:proposed},'Repair applied to draft.');
};
control('publish').onclick=()=>{
  if(!state)return;
  const errors=verify(state.program,state.placements,state.closure,true);
  if(errors.length){status('Cannot publish: '+errors.join(' · '),true);return}
  state={...state,published:copy(state.placements)};
  save();clearRepair();render();status('Programme published successfully.');
};
control('export').onclick=()=>{if(state){control('export-json').value=JSON.stringify(control('closure-venue')?{...state,closure:state.closure??null,originalPublished:state.originalPublished??null}:state,null,2);status('Current state ready to copy.')}};
render();
