import {control,current,commit,status} from './app.js';
import {closureAffected,copy} from './domain.js';
let preview=null;
function update(){
  const s=current(),select=control('closure-venue'),old=select.value;
  select.replaceChildren();
  for(const v of s?.program.venues??[]){const option=document.createElement('option');option.value=v.id;option.textContent=v.name;select.append(option)}
  if([...select.options].some(o=>o.value===old))select.value=old;
  control('preview-closure').disabled=!s;control('apply-closure').disabled=!preview;
  if(!preview)control('closure-preview').textContent=s?.closure?'Active closure: '+s.closure.venueId+' day '+s.closure.day+' · '+s.closure.start+'–'+s.closure.end:'No closure preview.';
}
function discard(){preview=null;update()}
for(const id of ['closure-venue','closure-day','closure-start','closure-end'])control(id).addEventListener('input',discard);
control('preview-closure').onclick=()=>{
  const s=current();if(!s)return;
  const closure={venueId:control('closure-venue').value,day:Number(control('closure-day').value),start:Number(control('closure-start').value),end:Number(control('closure-end').value)};
  const d=s.program.days.find(x=>x.day===closure.day);
  if(!d||!Number.isInteger(closure.start)||!Number.isInteger(closure.end)||closure.start<d.start||closure.end>d.end||closure.start>=closure.end||!s.program.venues.some(v=>v.id===closure.venueId)){
    discard();status('Invalid venue closure interval.',true);return;
  }
  const affected=closureAffected(s.program,s.placements,closure);
  preview={closure,affected};
  control('closure-preview').textContent=affected.length?'Affected sessions: '+affected.map(s=>s.title+' ('+s.id+')'+(s.locked?' [locked]':'')).join(' · '):'No affected sessions.';
  control('apply-closure').disabled=false;
  status(affected.some(s=>s.locked)?'Locked session would be affected. This revision cannot apply.':'Preview ready: '+affected.length+' affected.',affected.some(s=>s.locked));
};
control('apply-closure').onclick=()=>{
  const s=current();if(!preview||!s)return;
  const affected=closureAffected(s.program,s.placements,preview.closure);
  if(affected.some(s=>s.locked)){discard();status('Cannot apply a closure affecting a locked session.',true);return}
  const placements={...s.placements};for(const affectedSession of affected)placements[affectedSession.id]=null;
  const next={...s,placements,closure:preview.closure,originalPublished:s.originalPublished??copy(s.published)};
  preview=null;commit(next,'Closure committed. Repair '+affected.length+' affected sessions in the draft.');update();
};
control('discard-closure').onclick=()=>{discard();status('Closure preview discarded. Draft unchanged.')};
document.addEventListener('programme-change',()=>{preview=null;update()});
update();
