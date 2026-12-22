const integer = (x, lo = 0, hi = 1440) => Number.isInteger(x) && x >= lo && x <= hi;
const str = x => typeof x === 'string' && x.trim().length > 0;
const strings = x => Array.isArray(x) && x.every(str) && new Set(x).size === x.length;
const bool = x => typeof x === 'boolean';
const win = x => x && [1,2].includes(x.day) && integer(x.start) && integer(x.end) && x.end > x.start;
const unique = xs => Array.isArray(xs) && xs.every(x => x && str(x.id)) && new Set(xs.map(x=>x.id)).size === xs.length;
export function copy(x) { return JSON.parse(JSON.stringify(x)); }

export function initial(program) { return Object.fromEntries(program.sessions.map(s => [s.id, copy(s.placement)])); }

export function readProgram(raw) {
  let p;
  try { p = JSON.parse(raw); } catch { throw Error('Invalid JSON document.'); }
  if (!p || p.schema !== 1 || !str(p.title) || !Array.isArray(p.days) || p.days.length !== 2 || !p.days.every(d => win(d) && str(d.label)) || new Set(p.days.map(d=>d.day)).size !== 2)
    throw Error('Invalid programme header or days.');
  if (![p.venues, p.presenters, p.sessions].every(unique)) throw Error('Malformed or duplicate venue, presenter or session IDs.');
  for (const v of p.venues) if (!str(v.name) || !integer(v.capacity,1,1e6) || !bool(v.accessible) || !strings(v.equipment) || !Array.isArray(v.availability) || !v.availability.every(win)) throw Error('Malformed venue '+v.id);
  for (const x of p.presenters) if (!str(x.name) || !Array.isArray(x.availability) || !x.availability.every(win)) throw Error('Malformed presenter '+x.id);
  for (const s of p.sessions) {
    if (!str(s.title) || !integer(s.duration,1) || !integer(s.setup) || !integer(s.teardown) || !integer(s.attendance,1,1e6) ||
      !bool(s.accessible) || !bool(s.mandatory) || !bool(s.locked) || !strings(s.equipment) || !strings(s.presenters) ||
      s.presenters.some(id => !p.presenters.some(x => x.id === id)) || (s.locked && !s.placement))
      throw Error('Malformed session or unknown presenter '+s.id);
    if (s.placement !== null && (!s.placement || !str(s.placement.venueId) || ![1,2].includes(s.placement.day) || !integer(s.placement.start)))
      throw Error('Invalid initial placement for '+s.id);
  }
  const violations = verify(p, initial(p), null, false);
  if (violations.length) throw Error('Invalid initial programme: '+violations[0]);
  return p;
}
const fits = (windows,d,a,b) => windows.some(w=>w.day===d && a>=w.start && b<=w.end);
const intersects = (a,b,c,d) => Math.max(a,c) < Math.min(b,d);
export const same = (a,b) => a===null || b===null ? a===b : !!a && !!b && a.day===b.day && a.start===b.start && a.venueId===b.venueId;
export function locationIssues(p,s,x,closure) {
  if (!x || ![1,2].includes(x.day) || !Number.isInteger(x.start)) return ['Malformed placement'];
  const v=p.venues.find(r=>r.id===x.venueId), d=p.days.find(r=>r.day===x.day);
  if (!v || !d) return ['Unknown venue or day'];
  const low=x.start-s.setup, high=x.start+s.duration+s.teardown;
  const errors=[];
  if(x.start%15 || low<d.start || high>d.end) errors.push('Time grid or day boundary');
  if(v.capacity<s.attendance) errors.push('Venue capacity');
  if(s.accessible&&!v.accessible) errors.push('Venue accessibility');
  if(s.equipment.some(e=>!v.equipment.includes(e))) errors.push('Required equipment');
  if(!fits(v.availability,x.day,low,high)) errors.push('Venue availability');
  if(closure&&closure.venueId===x.venueId&&closure.day===x.day&&intersects(low,high,closure.start,closure.end)) errors.push('Venue closure');
  for (const id of s.presenters) {
    const presenter=p.presenters.find(a=>a.id===id);
    if(!presenter||!fits(presenter.availability,x.day,x.start,x.start+s.duration)) errors.push('Presenter availability: '+(presenter?.name??id));
  }
  return errors;
}
export function collisions(a,x,b,y) {
  if(!x||!y||x.day!==y.day) return [];
  const errors=[];
  if(x.venueId===y.venueId&&intersects(x.start-a.setup,x.start+a.duration+a.teardown,y.start-b.setup,y.start+b.duration+b.teardown))
    errors.push('Room conflict including setup and teardown with '+b.title);
  if(a.presenters.some(id=>b.presenters.includes(id))&&intersects(x.start,x.start+a.duration,y.start,y.start+b.duration))
    errors.push('Presenter conflict with '+b.title);
  return errors;
}
export function verify(p,rows,closure=null,complete=false) {
  const issues=[];
  for (const s of p.sessions) {
    const x=rows[s.id];
    if(s.locked&&!same(x,s.placement)) issues.push('Locked session: '+s.title);
    if(!x){if(complete&&s.mandatory)issues.push('Unplaced mandatory session: '+s.title);continue}
    issues.push(...locationIssues(p,s,x,closure).map(e=>s.title+': '+e));
    for(const other of p.sessions) if(other.id>s.id&&rows[other.id]) issues.push(...collisions(s,x,other,rows[other.id]));
  }
  return issues;
}
export function legalPlaces(p,s,closure) {
  const options=[];
  for(const d of p.days)for(const v of p.venues)for(let start=Math.ceil(d.start/15)*15;start<d.end;start+=15) {
    const x={venueId:v.id,day:d.day,start};
    if(locationIssues(p,s,x,closure).length===0)options.push(x);
  }
  return options;
}
/** Discover the affected move chain through overlapping reservations. Never displace a locked session. */
export function repair(p,current,id,closure) {
  const s=p.sessions.find(s=>s.id===id);
  if(!s||s.locked) return {rows:null, reason:'Locked session cannot be moved.'};
  const options=new Map();
  const places=s=> {
    if(!options.has(s.id))options.set(s.id,legalPlaces(p,s,closure));
    return options.get(s.id);
  };
  function search(rows,todo,moved,placed) {
    if(!todo.length)return verify(p,rows,closure).length?null:rows;
    const item=p.sessions.find(x=>x.id===todo[0]);
    for(const candidate of places(item)){
      const blockers=p.sessions.filter(other=>other.id!==item.id&&collisions(item,candidate,other,rows[other.id]).length);
      if(blockers.some(b=>b.locked||placed.has(b.id)))continue;
      const moving=new Set([...moved,...blockers.map(x=>x.id)]);
      if(moving.size>3)continue;
      const next={...rows,[item.id]:candidate};
      for(const b of blockers)next[b.id]=null;
      const solved=search(next,[...new Set([...todo.slice(1),...blockers.map(x=>x.id)])],moving,new Set([...placed,item.id]));
      if(solved)return solved;
    }
    return null;
  }
  const rows=search({...current,[id]:null},[id],new Set([id]),new Set());
  if(rows)return {rows,reason:''};
  const why=places(s).length?'Every legal placement conflicts with a locked or non-repairable set of sessions.':'No venue/time meets the session’s capacity, equipment, accessibility and availability requirements.';
  return {rows:null,reason:'No feasible repair in the 15-minute grid with at most two additional unlocked moves. Bounded search exhausted. '+why};
}
export function closureAffected(p,rows,closure){
  return p.sessions.filter(s=>{const x=rows[s.id];return x&&x.venueId===closure.venueId&&x.day===closure.day&&intersects(x.start-s.setup,x.start+s.duration+s.teardown,closure.start,closure.end)});
}
