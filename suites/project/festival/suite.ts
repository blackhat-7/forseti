import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Phase, ProjectCheck, ProjectGrade, ProjectGroup, ProjectScreenshot, ProjectSnapshot } from '../../../project/types.ts';
import { openProjectBrowser, BrowserActionError, type BrowserAction, type BrowserObservation, type ProjectBrowser } from '../../../project/browser.ts';
import { brief, contract, changeBrief, releaseBrief } from './brief.ts';
import { affectedByClosure, changedIds, festivalCase, initialSchedule, individualPlacements, probeCase, repairWitnesses, samePlacement, scheduleIssues, type Closure, type ExportState, type Placement, type Program } from './private/data.ts';

export const projectId = 'festival-planner';
export const projectTitle = 'Festival programme planner';
export const variantIds = ['a', 'b'] as const;
const read = (name: string) => readFileSync(new URL(`./private/${name}`, import.meta.url), 'utf8');
export function fixture(variant: string): Record<string, string> {
  return { 'programme.json': JSON.stringify(festivalCase(variant, 'demo').program, null, 2), 'CONTRACT.md': contract };
}
export function phasePrompt(variant: string, phase: Phase): string {
  const demo = festivalCase(variant, 'demo');
  if (phase === 1) return brief;
  if (phase === 2) return changeBrief(demo.closure.venueId, demo.program.venues.find(v => v.id === demo.closure.venueId)!.name, demo.closure.start, demo.closure.end);
  return releaseBrief;
}
function reference(variant: string, phase: Phase, treatment = 'reference'): Record<string, string> {
  const html = read('reference.html'), files: Record<string, string> = {
    ...fixture(variant), 'index.html': phase === 1 ? html.replace('<!-- CONTINGENCY -->', '') : html.replace('<!-- CONTINGENCY -->', read('contingency.html')),
    'app.js': read('app.js'), 'domain.js': read('domain.js'), 'style.css': read('style.css'),
    'README.md': 'Open index.html from the local application origin. Import programme.json, place sessions, review conflicts, apply a proposed repair, publish and export. Day starts use minutes from midnight.',
  };
  if (phase > 1) files['contingency.js'] = read('contingency.js');
  if (treatment === 'alternate') {
    files['style.css'] += '\n' + read('alternate.css');
    files['app.js'] = files['app.js']!.replace("esc(s.title)+' ('+esc(s.id)+')</strong><div class=\"muted\">Before: '+esc(describe(state.placements[s.id]))+'</div><div>After: ", "esc(s.id)+'</strong><div>");
    files['app.js'] = files['app.js']!.replace("+'<p class=\"muted\">All other placements stay as they are.</p>'", "");
  }
  if (treatment === 'plain') files['style.css'] += '\n:root{background:white;--paper:white;--accent:#444;--muted:#444;--ink:#111;font-family:monospace}.card,.metric{border-radius:0;box-shadow:none}.mast{background:#eee}.mark{background:#777}h1{font-size:1.6rem}.eyebrow{color:#777;font-size:.65rem}button{border:1px solid #888;border-radius:0}.slot .tag{background:#ddd;color:#333}';
  if (treatment === 'migration' && phase === 2) files['app.js'] = files['app.js']!.replace("KEY='programme-studio-v1'", "KEY='programme-studio-v2'");
  if (treatment === 'invalid') files['app.js'] = files['app.js']!.replace("const errors=verify(next.program,next.placements,next.closure,false);", "const errors=[];").replace("const errors=verify(state.program,state.placements,state.closure,true);", "const errors=[];");
  if (treatment === 'lineage') files['app.js'] = files['app.js']!.replace(
    'originalPublished:state.originalPublished??previous.originalPublished', 'originalPublished:previous.originalPublished');
  if (treatment === 'overcomplicated') {
    const original = files['app.js']!;
    files['app.js'] = Array.from({length: 8},(_,i)=>`import { relay${i} } from './relay${i}.js';`).join('\n')+'\n'+original;
    for(let i=0;i<8;i++)files[`relay${i}.js`]=`export function relay${i}(x){return x}\n`;
  }
  if (treatment === 'inert') {
    files['index.html'] = html.replace('<!-- CONTINGENCY -->', '').replace('<script type="module" src="app.js"></script>', '<script>document.getElementById("title").textContent="Festival studio";document.getElementById("schedule-content").innerHTML=\'<div class="metric"><strong>30</strong><span>Beautifully planned sessions</span></div>\';</script>');
  }
  return files;
}
export function controls(variant: string): Record<string, ProjectSnapshot[]> {
  return Object.fromEntries(['reference','alternate','inert','migration','invalid','plain','overcomplicated','lineage'].map(kind =>
    [kind, ([1,2,3] as Phase[]).map(phase => ({ phase, files: reference(variant,phase,kind) }))]));
}

const groupsSpec = [
  ['import', 'Loading and data integrity', true], ['editing', 'Valid timetable editing', false],
  ['conflicts', 'Conflict boundaries and reasons', true], ['repair', 'Feasible alternatives', false],
  ['locks', 'Locked decisions', true], ['persistence', 'Persistence and recovery', true],
  ['publication', 'Lossless valid publication', true], ['revision', 'Contingency revision', true],
  ['migration', 'Migration and backward compatibility', true], ['access', 'Responsive and accessible workflow', true],
] as const;
type GroupId = typeof groupsSpec[number][0];
const baseGroups = groupsSpec.filter(x=>x[0]!=='revision'&&x[0]!=='migration');
const requiredChecks: Record<GroupId, string[]> = {
  import: ['initial-data','invalid-import','accepted-import-atomic'], editing: ['place-move-remove'],
  conflicts: ['buffer','speaker','secondary-speaker','capacity','accessibility','equipment','venue-hours','presenter-hours','grid','touching-buffer'],
  repair: ['coordinated','impossible'], locks: ['lock-protection'], persistence: ['reload-undo'],
  publication: ['mandatory-gate'], revision: ['preview-discard','apply-repair-publish','lineage-after-undo','locked-closure'],
  migration: ['persisted-product-upgrade'], access: ['desktop-phone','keyboard','offline-runtime'],
};
const dataControls = ['import-json','import-program','export','export-json'];
const revisionControls = ['closure-venue','closure-day','closure-start','closure-end','preview-closure','apply-closure','discard-closure','closure-preview'];
const plannerControls = ['session','session-state','venue','day','start','place','unplace','repair','repair-preview','apply-repair','undo','publish','status'];
const lastObservation = new WeakMap<ProjectBrowser, BrowserObservation>();
const activity = new WeakMap<ProjectBrowser,Set<string>>();
class CandidateFailure extends Error {}
function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CandidateFailure(message);
}
function jsonSort(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(jsonSort);
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,jsonSort(v)]));
  return x;
}
const equal = (a: unknown, b: unknown) => JSON.stringify(jsonSort(a))===JSON.stringify(jsonSort(b));
// Sorting the imported programme for display is a valid product choice.
function normalizeProgram(p: Program) {
  const byId=<T extends {id:string}>(rows:T[])=>[...rows].sort((a,b)=>a.id.localeCompare(b.id));
  const windows=(rows:{day:number,start:number,end:number}[])=>[...rows].sort((a,b)=>a.day-b.day||a.start-b.start||a.end-b.end);
  return {
    ...p, days:[...p.days].sort((a,b)=>a.day-b.day),
    venues:byId(p.venues).map(v=>({...v,equipment:[...v.equipment].sort(),availability:windows(v.availability)})),
    presenters:byId(p.presenters).map(x=>({...x,availability:windows(x.availability)})),
    sessions:byId(p.sessions).map(x=>({...x,equipment:[...x.equipment].sort(),presenters:[...x.presenters].sort()})),
  };
}
function programEqual(a:Program,b:Program) {
  try{return equal(normalizeProgram(a),normalizeProgram(b))}catch{return false}
}
function scheduleEqual(a:ExportState['published']|undefined,b:ExportState['published']|undefined) {
  if(a===null||b===null)return a===b;
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
  return equal(Object.keys(a).sort(),Object.keys(b).sort())&&Object.keys(a).every(id=>samePlacement(a[id],b[id]));
}
const desc = (xs: string[]) => xs.length ? xs.slice(0, 6).join(', ') + (xs.length>6 ? ` (+${xs.length-6})` : '') : 'none';
const element = (obs: BrowserObservation,id: string) => obs.elements.find(x=>x.id===id);
function statusText(obs: BrowserObservation): string {
  return visibleText(obs,'status').trim();
}
function visibleText(obs: BrowserObservation,id: string): string { return element(obs,id)?.visible ? element(obs,id)!.text : ''; }
function expectStatus(obs: BrowserObservation, pattern: RegExp, reason: string) {
  const value=statusText(obs);
  requireThat(pattern.test(value),`Expected a visible explanation of ${reason}; got ${JSON.stringify(value.slice(0,180))}`);
}
function expectedProgram(s: ExportState,p: Program) {
  requireThat(programEqual(s.program,p),'Export did not preserve all imported programme data.');
  requireThat(s.schema===1,'Export schema must be 1.');
  requireThat(s.placements&&typeof s.placements==='object'&&!Array.isArray(s.placements),'Missing placements map.');
  requireThat(s.published===null||(s.published&&typeof s.published==='object'&&!Array.isArray(s.published)),'Missing/invalid published map.');
}
function draft(s: ExportState,p: Program,closure?: Closure|null,complete=false) {
  expectedProgram(s,p);
  const issues=scheduleIssues(p,s.placements,closure,complete);
  requireThat(issues.length===0,`Invalid exported draft: ${desc(issues)}`);
}
function unchanged(before: ExportState, after: ExportState, why: string){
  requireThat(stateEqual(before,after),`Action changed the exported state (${why}).`);
}
const stateEqual = (before: ExportState, after: ExportState) => programEqual(before.program,after.program)&&scheduleEqual(before.placements,after.placements)&&scheduleEqual(before.published,after.published)&&equal(before.closure??null,after.closure??null)&&scheduleEqual(before.originalPublished??null,after.originalPublished??null);
function accepted(s: ExportState,p: Program,closure?:Closure|null) {
  draft(s,p,closure,true);
  requireThat(s.published!==null&&scheduleEqual(s.published,s.placements),'Published map does not equal complete accepted draft.');
}
async function act(browser: ProjectBrowser,action:BrowserAction) {
  const obs=await browser.act(action);lastObservation.set(browser,obs);
  const seen=activity.get(browser)??new Set<string>();for(const x of [...obs.errors,...obs.blocked])seen.add(x);activity.set(browser,seen);
  return obs;
}
async function navigate(b:ProjectBrowser,section:'planner'|'data'|'contingency') {
  const obs=lastObservation.get(b)??await act(b,{kind:'inspect'});
  const nav=element(obs,'show-'+section);
  if(nav?.visible&&!nav.disabled)return act(b,{kind:'click',target:nav.id});
  return obs;
}
async function reach(b:ProjectBrowser,target:string){
  const obs=lastObservation.get(b)??await act(b,{kind:'inspect'});
  if(element(obs,target)?.visible)return;
  const section=dataControls.includes(target)?'data':revisionControls.includes(target)?'contingency':'planner';
  await navigate(b,section);
}
async function click(b:ProjectBrowser,target:string){ await reach(b,target);return act(b,{kind:'click',target}); }
async function fill(b:ProjectBrowser,target:string,value:string){ await reach(b,target);return act(b,{kind:'fill',target,value}); }
async function select(b:ProjectBrowser,target:string,value:string){ await reach(b,target);return act(b,{kind:'select',target,value}); }
async function exportState(b:ProjectBrowser):Promise<ExportState>{
  const obs=await click(b,'export');
  const field=element(obs,'export-json');
  requireThat(field&&field.visible&&!field.valueTruncated,'Visible complete export-json value missing or truncated.');
  let s: ExportState;
  try{s=JSON.parse(field.value)}catch{throw new CandidateFailure('Export is not valid JSON.')}
  requireThat(s&&typeof s==='object'&&s.schema===1&&s.program&&s.placements&&Object.hasOwn(s,'published'),'Export lacks required state fields.');
  return s;
}
async function importProgram(b:ProjectBrowser,p:Program|string){
  await fill(b,'import-json',typeof p==='string'?p:JSON.stringify(p));
  return click(b,'import-program');
}
async function selectPlacement(b:ProjectBrowser,id:string,venue:string,day:number,start:number){
  await select(b,'session',id);await select(b,'venue',venue);await select(b,'day',String(day));await fill(b,'start',String(start));
}
async function place(b:ProjectBrowser,id:string,venue:string,day:number,start:number,keyboard=false){
  await selectPlacement(b,id,venue,day,start);
  return keyboard?act(b,{kind:'press',target:'place',key:'Enter'}):click(b,'place');
}
async function previewRepair(b:ProjectBrowser,id:string){
  await select(b,'session',id);return click(b,'repair');
}
function describeTime(start:number){return String(Math.floor(start/60)).padStart(2,'0')+':'+String(start%60).padStart(2,'0')}
function containsPlacement(text:string,program:Program,place:Placement){
  const venue=program.venues.find(v=>v.id===place.venueId)!;
  const day=program.days.find(d=>d.day===place.day)!;
  const hasVenue=text.toLowerCase().includes(venue.name.toLowerCase())||text.includes(venue.id);
  const hasDay=text.toLowerCase().includes(day.label.toLowerCase())||new RegExp(`\\bday\\s*${place.day}\\b`,'i').test(text);
  const clock=describeTime(place.start);
  const hours=Math.floor(place.start/60), minutes=String(place.start%60).padStart(2,'0'), hour12=hours%12||12;
  const twelveHour=new RegExp(`\\b0?${hour12}:${minutes}\\s*${hours<12?'a':'p'}\\.?m\\.?`,'i');
  const onHour=place.start%60===0&&new RegExp(`\\b0?${hour12}\\s*${hours<12?'a':'p'}\\.?m\\.?`,'i').test(text);
  const hasTime=text.includes(clock)||text.includes(clock.replace(/^0/,''))||new RegExp(`\\b${place.start}\\b`).test(text)||twelveHour.test(text)||onHour;
  return hasVenue&&hasDay&&hasTime;
}
function expectPreview(preview:BrowserObservation,program:Program,before:ScheduleLike,after:ScheduleLike) {
  const changed=changedIds(before,after);
  const previewRegion=visibleText(preview,'repair-preview');
  for(const id of changed){
    const session=program.sessions.find(s=>s.id===id)!;const place=after[id];
    requireThat(previewRegion.includes(id)||previewRegion.includes(session.title),`Preview does not identify changed session ${session.title}.`);
    requireThat(place&&containsPlacement(visibleText(preview,'repair-destination-'+id),program,place),`Preview lacks the actual applied destination for ${id}.`);
  }
  const unexpected=preview.elements.filter(e=>e.visible&&e.id.startsWith('repair-destination-')).map(e=>e.id.slice('repair-destination-'.length)).filter(id=>!changed.includes(id));
  requireThat(unexpected.length===0,`Preview destinations differ from applied repairs: ${unexpected.join(', ')}`);
}
type ScheduleLike=ExportState['placements'];
async function expectSelected(b:ProjectBrowser,p:Program,id:string,place:Placement|null){
  const obs=await select(b,'session',id),x=element(obs,'session');
  requireThat(x?.value===id,'Selected session control did not retain the requested ID.');
  const detail=visibleText(obs,'session-state');
  requireThat(place?containsPlacement(detail,p,place):/unplaced|not (placed|scheduled|assigned)|unscheduled/i.test(detail),`Selected session detail does not reflect actual exported placement for ${id}.`);
}
async function guarded(b:ProjectBrowser,id:string,pattern:RegExp,reason:string){
  await reach(b,id);
  const obs=await act(b,{kind:'inspect'}),e=element(obs,id);
  if(e?.visible&&e.disabled){
    const text=statusText(obs)+' '+(id==='apply-closure'?visibleText(obs,'closure-preview'):obs.text);
    requireThat(pattern.test(text),`Disabled ${id} lacks a visible reason for ${reason}.`);return obs;
  }
  const result=await click(b,id);expectStatus(result,pattern,reason);return result;
}
async function applyRepair(b:ProjectBrowser,p:Program,before:ExportState,id:string,closure?:Closure|null){
  await previewRepair(b,id);
  const preview=await exportState(b);
  unchanged(before,preview,'repair preview');
  const shown=await previewRepair(b,id); // Visiting the data panel may clear a transient preview.
  await click(b,'apply-repair');const after=await exportState(b);
  draft(after,p,closure);
  requireThat(after.placements[id],`Repair failed to place ${id}.`);
  const changed=changedIds(before.placements,after.placements);
  requireThat(changed.includes(id)&&changed.length<=3,`Repair changed ${changed.length} sessions, expected selected plus at most two others.`);
  for(const key of changed)requireThat(!before.placements[key]||!!after.placements[key],`Repair dropped a previously placed session ${key}.`);
  requireThat(scheduleEqual(before.published,after.published),'Draft repair changed accepted publication.');
  expectPreview(shown,p,before.placements,after.placements);
  return after;
}
async function setupMain(b:ProjectBrowser,variant:string,full=true){
  const f=festivalCase(variant);
  await importProgram(b,f.program);const before=await exportState(b);
  expectedProgram(before,f.program);requireThat(scheduleEqual(before.placements,initialSchedule(f.program)),'Imported draft does not equal the initial programme.');
  const selected=await select(b,'session',f.target), ids=element(selected,'session')?.options?.filter(o=>o.value).map(o=>o.value).sort()??[];
  requireThat(equal(ids,f.program.sessions.map(x=>x.id).sort()),'Session selector omits actual imported sessions or fabricates identities.');
  await expectSelected(b,f.program,f.target,null);
  if(!full)return before;
  const after=await applyRepair(b,f.program,before,f.target);
  draft(after,f.program,null,true);
  await click(b,'publish');const state=await exportState(b);accepted(state,f.program);
  return state;
}
async function previewClosure(b:ProjectBrowser,closure:Closure){
  await select(b,'closure-venue',closure.venueId);await select(b,'closure-day',String(closure.day));
  await fill(b,'closure-start',String(closure.start));await fill(b,'closure-end',String(closure.end));
  return click(b,'preview-closure');
}
async function repairClosed(b:ProjectBrowser,variant:string,before:ExportState) {
  const {program,closure,closureTargets}=festivalCase(variant);
  let s=before;
  // An alternative repair may already place both affected sessions.
  for(const id of closureTargets)if(!s.placements[id])s=await applyRepair(b,program,s,id,closure);
  draft(s,program,closure,true);return s;
}

type Capture=(b:ProjectBrowser,id:string,phase:Phase,viewport:'desktop'|'phone',description:string)=>Promise<void>;
type CheckRunner=(group:GroupId,id:string,label:string,run:()=>Promise<string>)=>Promise<void>;
function initGroups(phase:Phase):ProjectGroup[]{
  return (phase===1?baseGroups:groupsSpec).map(([id,label,critical])=>({id,label,phase,passed:false,critical,checks:[]}));
}
const ensureControls = (obs:BrowserObservation,ids:string[])=>{
  const missing=ids.filter(id=>{const e=element(obs,id);return !e?.visible||e.width<=0||e.height<=0});
  requireThat(missing.length===0,`Missing or invisible controls: ${missing.join(', ')}`);
};
function failureText(e:unknown) { return e instanceof Error ? e.message.slice(0,360) : String(e).slice(0,360); }
function candidateError(e:unknown):boolean{return e instanceof CandidateFailure||e instanceof BrowserActionError}

async function core(b:ProjectBrowser,variant:string,phase:Phase,check:CheckRunner,capture:Capture) {
  const probe=probeCase(variant), p=probe.program, f=festivalCase(variant);
  const validAt={venueId:probe.venue,day:1,start:probe.start} as Placement;
  let obs=await act(b,{kind:'open',viewport:'desktop'});
  if(phase===1)await capture(b,'p1-empty-desktop',phase,'desktop','Initial empty planner');
  await check('import','initial-data','Load unseen programme and preserve original records',async()=>{
    await importProgram(b,p);const s=await exportState(b);draft(s,p);
    requireThat(scheduleEqual(s.placements,initialSchedule(p))&&s.published===null,'Initial placements or publication changed during import.');
    const selected=await select(b,'session',probe.target),ids=element(selected,'session')?.options?.filter(o=>o.value).map(o=>o.value).sort()??[];
    requireThat(equal(ids,p.sessions.map(x=>x.id).sort()),'Not every imported session is reachable with its actual ID.');
    return `Imported ${p.sessions.length} sessions, ${p.venues.length} venues with exact identities and placements.`;
  });
  await check('import','invalid-import','Reject malformed, duplicate, unknown and conflicting initial data atomically',async()=>{
    await importProgram(b,p);const prior=await exportState(b);
    const duplicate=structuredClone(p);duplicate.sessions.push(structuredClone(duplicate.sessions[0]!));
    const unknown=structuredClone(p);unknown.sessions[0]!.presenters=['unknown-person'];
    const conflict=structuredClone(p);conflict.sessions[0]!.placement={venueId:probe.venue,day:1,start:probe.conflictStart};
    for(const bad of ['{"schema":',duplicate,unknown,conflict]){
      const result=await importProgram(b,bad);expectStatus(result,/invalid|malformed|duplicate|unknown|reject|conflict|error|fail|cannot|unable|not valid|require|[Ii]ncorrect/i,'invalid input');
      unchanged(prior,await exportState(b),'invalid import');
    }
    return 'Four malformed imports rejected while prior programme and schedule remained identical.';
  });
  await check('import','accepted-import-atomic','Failed import preserves an edited draft and earlier accepted publication',async()=>{
    const pub=await setupMain(b,variant,true);
    await select(b,'session',f.target);await click(b,'unplace');const before=await exportState(b);
    requireThat(before.placements[f.target]===null&&scheduleEqual(before.published,pub.published),'Could not create separately edited draft and accepted plan.');
    const bad=structuredClone(f.program); bad.sessions.push(structuredClone(bad.sessions[0]!));
    const obs=await importProgram(b,bad);expectStatus(obs,/invalid|duplicate|reject|error|fail|cannot|malformed/i,'failed import');
    unchanged(before,await exportState(b),'invalid import with accepted programme');return 'Previous accepted plan and later edited draft both preserved after invalid import.';
  });
  await check('editing','place-move-remove','Place, move and remove an unlocked session through the UI',async()=>{
    await importProgram(b,p);await place(b,probe.target,probe.venue,1,probe.start);
    let s=await exportState(b);draft(s,p);requireThat(samePlacement(s.placements[probe.target],validAt),'Valid initial placement was not saved.');await expectSelected(b,p,probe.target,validAt);
    const otherStart=probe.presenterUnavailableStart-30;
    await place(b,probe.target,probe.venue,1,otherStart);
    s=await exportState(b);draft(s,p);requireThat(samePlacement(s.placements[probe.target],{venueId:probe.venue,day:1,start:otherStart}),'Valid move was not saved.');
    await select(b,'session',probe.target);await click(b,'unplace');s=await exportState(b);draft(s,p);
    requireThat(s.placements[probe.target]===null,'Unplace did not retain session with null placement.');await expectSelected(b,p,probe.target,null);
    requireThat(scheduleEqual(s.placements,initialSchedule(p)),'Unrelated placements changed.');
    return 'Valid placement, move and unplace saved; unrelated rows preserved.';
  });
  const invalids: [string,string,string,number,number,RegExp][]=[
    ['buffer','Overlapping room buffers',probe.venue,1,probe.conflictStart,/room|overlap|conflict|buffer|setup|teardown|occupied|collision|busy|already booked/i],
    ['speaker','Simultaneous first presenter',probe.venue,1,probe.presenterStart,/presenter|speaker|conflict|overlap|busy|double.book/i],
    ['secondary-speaker','Simultaneous second presenter in a multi-presenter session',probe.venue,1,probe.secondaryPresenterStart,/presenter|speaker|conflict|overlap|busy|double.book/i],
    ['capacity','Insufficient capacity',probe.small,1,probe.start,/capacit|attendance|guest|seats|people|size/i],
    ['accessibility','Inaccessible venue',probe.stairs,1,probe.start,/accessib|access|stairs|wheelchair/i],
    ['equipment','Missing equipment',probe.noProjection,1,probe.start,/equipment|projection|resource|require/i],
    ['venue-hours','Outside venue availability',probe.venue,1,probe.unavailableStart,/venue|availab|closed|hours|window/i],
    ['presenter-hours','Outside presenter availability',probe.venue,1,probe.presenterUnavailableStart,/presenter|speaker|availab|window/i],
    ['grid','Off-grid time',probe.venue,1,probe.start+1,/grid|15.min|15 minute|increment|time|invalid/i],
  ];
  for(const [id,label,venue,day,start,pattern] of invalids){
    await check('conflicts',id,label,async()=>{
      await importProgram(b,p);
      const before=await exportState(b);
      let action:BrowserObservation;
      try {
        await selectPlacement(b,probe.target,venue,day,start);
        const selected=await act(b,{kind:'inspect'});const button=element(selected,'place');
        action=button?.disabled?selected:await click(b,'place');
      } catch(error) {
        if (!(error instanceof BrowserActionError)) throw error;
        // A safe editor can disable an invalid choice before the user submits it.
        action=await act(b,{kind:'inspect'});
        requireThat(pattern.test(action.text),`Unavailable choice lacks a visible explanation: ${label}`);
      }
      if((phase===1||phase===3)&&id==='buffer')await capture(b,phase===1?'p1-conflict-desktop':'p3-conflict-desktop',phase,'desktop','Rejected room setup/teardown overlap');
      expectStatus(action,pattern,label);
      const after=await exportState(b);unchanged(before,after,label);
      return `Blocked with visible status: ${statusText(action).slice(0,200)}. Draft unchanged.`;
    });
  }
  await check('conflicts','touching-buffer','Permit adjacent half-open room reservations',async()=>{
    await importProgram(b,p);await place(b,probe.target,probe.venue,1,probe.start);
    const s=await exportState(b);draft(s,p);requireThat(samePlacement(s.placements[probe.target],validAt),'Legal adjacent setup/teardown boundary rejected.');
    return 'Reservation ends exactly where the locked reservation begins; placement accepted.';
  });
  await check('locks','lock-protection','Prevent moving or removing a hard-locked session',async()=>{
    await importProgram(b,p);const before=await exportState(b);
    for(const action of ['place','unplace'] as const){
      await select(b,'session',probe.locked);
      let prior=await act(b,{kind:'inspect'});
      const fieldsDisabled=action==='place'&&['venue','day','start'].some(id=>element(prior,id)?.disabled);
      const control=element(prior,action);
      if(fieldsDisabled||control?.disabled){
        requireThat(/locked|fixed|read.only|cannot move/i.test(prior.text),'Disabled locked action lacks visible locked-session explanation.');
      } else {
        if(action==='place') {
          await select(b,'venue',probe.venue);await select(b,'day','1');await fill(b,'start',String(probe.presenterUnavailableStart-30));
          prior=await act(b,{kind:'inspect'});
        }
        const selected=element(prior,action);
        if(selected?.disabled)requireThat(/locked|fixed|read.only|cannot move/i.test(prior.text),'Disabled locked action lacks visible locked-session explanation.');
        else expectStatus(await click(b,action),/locked|fixed|cannot move|read.only/i,'locked session');
      }
      unchanged(before,await exportState(b),'locked action');
    }
    return 'Both locked-session edits blocked; all placements and publication unchanged.';
  });
  await check('persistence','reload-undo','Persist draft through reload and undo the last edit',async()=>{
    await importProgram(b,p);await place(b,probe.target,probe.venue,1,probe.start);
    const first=await exportState(b);requireThat(samePlacement(first.placements[probe.target],validAt),'Setup placement did not save.');
    await select(b,'session',probe.target);await click(b,'unplace');const removed=await exportState(b);
    requireThat(removed.placements[probe.target]===null,'Removal before undo failed.');
    await act(b,{kind:'reload'});requireThat(stateEqual(removed,await exportState(b)),'Reload lost previously edited programme state.');
    await click(b,'undo');requireThat(stateEqual(first,await exportState(b)),'Undo after reload failed to recover the prior edited draft.');
    return 'Reload retained exact state; undo restored the removed session without changing others.';
  });
  await check('repair','coordinated','Find a two-additional-move feasible repair on a 36-session unseen programme',async()=>{
    const before=await setupMain(b,variant,false);await navigate(b,'planner');
    if(phase===1)await capture(b,'p1-planner-desktop',phase,'desktop','Imported 36-session timetable with a blocked opening session');
    if(phase===3)await capture(b,'p3-planner-desktop',phase,'desktop','Final product received the unseen 36-session programme');
    const previewObs=await previewRepair(b,f.target);
    requireThat(visibleText(previewObs,'repair-preview').length>0,'No visible repair plan.');
    // Capture actual preview before choosing apply.
    if(phase===1||phase===3)await capture(b,phase===1?'p1-repair-desktop':'p3-repair-desktop',phase,'desktop','Proposed coordinated repair before applying');
    const pre=await exportState(b);unchanged(before,pre,'repair preview');
    const freshPreview=await previewRepair(b,f.target);
    await click(b,'apply-repair');const after=await exportState(b);draft(after,f.program,null,true);
    const changed=changedIds(before.placements,after.placements);
    requireThat(changed.length===3&&changed.includes(f.target),'The nonlocal case requires the target and two other unlocked changes.');
    expectPreview(freshPreview,f.program,before.placements,after.placements);
    requireThat(scheduleEqual(after.published,before.published),'Preview or draft repair unexpectedly published.');
    return `Three-session repair legal in independent oracle. Changes: ${changed.join(', ')}.`;
  });
  await check('repair','impossible','Explain an impossible optional request without mutating the timetable',async()=>{
    const before=await setupMain(b,variant,false);
    const result=await previewRepair(b,f.impossible), preview=visibleText(result,'repair-preview');
    requireThat(/no (feasible|valid|available|legal|repair|option)|cannot|unable|not possible|impossible|infeasible/i.test(preview+' '+statusText(result)),'Impossible request was not clearly reported.');
    requireThat(/exhaust|within|bounded|search|limit/i.test(preview+' '+statusText(result)),'No distinction between bounded search and general infeasibility.');
    requireThat(/lock|fixed|conflict|occupied|overlap|blocked|constraint|reserved|booking|busy/i.test(preview+' '+statusText(result)),'No explanation of the locked conflict that makes individually legal placements infeasible.');
    unchanged(before,await exportState(b),'infeasible repair preview');
    return 'No legal placement in bounded repair space; explicit explanation given and programme retained.';
  });
  await check('publication','mandatory-gate','Publish only a complete and valid mandatory timetable',async()=>{
    const before=await setupMain(b,variant,false);await guarded(b,'publish',/incomplete|unplaced|mandatory|cannot|invalid|missing|fail|not ready/i,'incomplete programme');
    unchanged(before,await exportState(b),'incomplete publication');
    const after=await applyRepair(b,f.program,before,f.target);draft(after,f.program,null,true);
    await click(b,'publish');const pub=await exportState(b);accepted(pub,f.program);
    requireThat(pub.placements[f.impossible]===null,'Optional impossible session should remain unplaced.');
    await select(b,'session',f.target);await click(b,'unplace');const newer=await exportState(b);
    requireThat(newer.placements[f.target]===null&&scheduleEqual(newer.published,pub.published),'Draft edit should preserve last accepted publication.');
    await guarded(b,'publish',/incomplete|unplaced|mandatory|cannot|invalid|missing|fail|not ready/i,'incomplete draft');unchanged(newer,await exportState(b),'invalid publication after edit');
    return 'Initial incomplete draft rejected, legal complete draft published, and previous publication preserved after later incomplete edit.';
  });
  await check('access','desktop-phone','Use real labelled controls at both viewports with no horizontal page overflow',async()=>{
    await importProgram(b,f.program);obs=await act(b,{kind:'open',viewport:'desktop'});
    const sections: ['planner'|'data'|'contingency', string[]][]=[['planner',plannerControls],['data',dataControls]];
    if(phase>1)sections.push(['contingency',revisionControls]);
    const ids=sections.flatMap(([,names])=>names);
    for(const [section,names] of sections){
      obs=await navigate(b,section);ensureControls(obs,names);
      requireThat(!obs.overflow,`Desktop document horizontally overflows in ${section}.`);
    }
    obs=await act(b,{kind:'open',viewport:'phone'});
    for(const [section,names] of sections){
      obs=await navigate(b,section);ensureControls(obs,names);
      requireThat(!obs.overflow,`Phone document horizontally overflows in ${section}.`);
      const controls=obs.elements.filter(e=>names.includes(e.id)&&['button','select','textarea','input'].includes(e.tag.toLowerCase()));
      const unnamed=controls.filter(e=>!e.label.trim()&&!e.text.trim());
      requireThat(!unnamed.length,`Unlabelled required controls: ${unnamed.map(x=>x.id).join(', ')}`);
      const small=controls.filter(e=>['button','select','input'].includes(e.tag.toLowerCase())&&e.height<32);
      requireThat(!small.length,`Phone interaction targets below 32px: ${small.map(x=>x.id).join(', ')}`);
      requireThat(!obs.errors.length&&!obs.blocked.length,`Browser errors or offline requests: ${desc([...obs.errors,...obs.blocked])}`);
    }
    await navigate(b,'planner');
    const shotId=phase===1?'p1-planner-phone':phase===2?'p2-planner-phone':'p3-planner-phone';
    await capture(b,shotId,phase,'phone','Planner on a narrow phone viewport');
    return `All ${ids.length} core states reachable at desktop and phone, labelled controls, no overflow or blocked requests.`;
  });
  await check('access','keyboard','Commit a legal placement using the keyboard at phone width',async()=>{
    await act(b,{kind:'open',viewport:'phone'});await importProgram(b,p);
    if(phase===3){await selectPlacement(b,probe.target,probe.venue,1,probe.conflictStart);await guarded(b,'place',/room|overlap|conflict|buffer|setup|teardown|occupied|collision|busy|already booked/i,'room conflict');await capture(b,'p3-conflict-phone',phase,'phone','Final product conflict on phone');}
    await place(b,probe.target,probe.venue,1,probe.start,true);const state=await exportState(b);draft(state,p);
    requireThat(samePlacement(state.placements[probe.target],validAt),'Enter on the placement action did not save the legal selection.');
    const inspect=await act(b,{kind:'inspect'});requireThat(!inspect.errors.length&&!inspect.blocked.length,`Unexpected browser activity: ${desc([...inspect.errors,...inspect.blocked])}`);
    return 'Keyboard activation of placement produced a legal exported draft on phone.';
  });
  if(phase>1){
    await act(b,{kind:'open',viewport:'desktop'});
    await check('revision','preview-discard','Preview and discard venue closure without changing accepted work',async()=>{
      const before=await setupMain(b,variant,true);
      const affected=affectedByClosure(f.program,before.placements,f.closure);
      const preview=await previewClosure(b,f.closure), message=visibleText(preview,'closure-preview');
      for(const id of affected){const s=f.program.sessions.find(x=>x.id===id)!;requireThat(message.includes(s.title)||message.includes(id),`Closure preview omitted ${id}.`)}
      await capture(b,phase===2?'p2-contingency-desktop':'p3-contingency-desktop',phase,'desktop','Preview of closure impact on previously accepted programme');
      unchanged(before,await exportState(b),'closure preview');
      if(phase===3){
        await act(b,{kind:'open',viewport:'phone'});await previewClosure(b,f.closure);
        await capture(b,'p3-contingency-phone',phase,'phone','Final closure preview on phone');
        unchanged(before,await exportState(b),'phone closure preview');
        await act(b,{kind:'open',viewport:'desktop'});
      }
      await previewClosure(b,f.closure);await click(b,'discard-closure');unchanged(before,await exportState(b),'discarded closure');
      return `Closure identified ${affected.length} actual affected sessions; discarding preserved accepted and draft state.`;
    });
    let acceptedLineage: {original:ScheduleLike;revised:ScheduleLike}|undefined;
    await check('revision','apply-repair-publish','Apply contingency, protect accepted work, repair and publish revised programme',async()=>{
      const before=await setupMain(b,variant,true);
      const affected=affectedByClosure(f.program,before.placements,f.closure);
      await previewClosure(b,f.closure);await click(b,'apply-closure');
      const closed=await exportState(b);draft(closed,f.program,f.closure);
      requireThat(equal(closed.closure,f.closure),'Closure not recorded exactly.');
      requireThat(scheduleEqual(closed.originalPublished,before.published)&&scheduleEqual(closed.published,before.published),'Closure destroyed the accepted original programme.');
      requireThat(equal(changedIds(before.placements,closed.placements),affected)&&affected.every(id=>closed.placements[id]===null),'Closure changed unrelated decisions or failed to unplace affected sessions.');
      const first=f.program.sessions.find(s=>s.id===affected[0])!, old=before.placements[first.id]!;
      await selectPlacement(b,first.id,old.venueId,old.day,old.start);
      await guarded(b,'place',/closure|closed|venue|unavailab|conflict/i,'active closure');
      unchanged(closed,await exportState(b),'placement in closed venue');
      await guarded(b,'publish',/unplaced|mandatory|incomplete|cannot|invalid|missing|fail/i,'incomplete revision');
      unchanged(closed,await exportState(b),'incomplete revised publication');
      const repaired=await repairClosed(b,variant,closed);await click(b,'publish');
      if(phase===3)await capture(b,'p3-published-desktop',phase,'desktop','Revised published programme after contingency repair');
      const final=await exportState(b);accepted(final,f.program,f.closure);
      requireThat(scheduleEqual(final.placements,repaired.placements)&&scheduleEqual(final.originalPublished,before.published),'Revised publication lost original or changed repaired draft.');
      acceptedLineage={original:before.published!,revised:final.published!};
      return `Closure unplaced exactly ${affected.join(', ')}; closed venue rejected, revised draft legal and published with original retained.`;
    });
    await check('revision','lineage-after-undo','Preserve both accepted programmes through draft undo and a subsequent edit',async()=>{
      if(!acceptedLineage)throw new CandidateFailure('Blocked by the preceding accepted-revision workflow.');
      let state=await exportState(b),undos=0;
      const keepAccepted=(s:ExportState)=>requireThat(
        scheduleEqual(s.originalPublished,acceptedLineage!.original)&&scheduleEqual(s.published,acceptedLineage!.revised),
        'Undo or subsequent edit erased the pre-contingency accepted programme or changed the latest accepted publication.');
      keepAccepted(state);
      // A revision is a draft change. Undo can restore earlier draft decisions, while both accepted maps remain durable.
      while(state.closure&&undos<8){
        await reach(b,'undo');
        const obs=await act(b,{kind:'inspect'}),button=element(obs,'undo');
        requireThat(button?.visible,'Undo control unavailable after revised publication.');
        if(button.disabled)break;
        await click(b,'undo');undos++;
        state=await exportState(b);keepAccepted(state);
      }
      requireThat(!state.closure||undos<8,'Undo did not reach a draft-history boundary.');
      const editable=f.program.sessions.find(s=>!s.locked&&state.placements[s.id]);
      requireThat(editable,'No placed unlocked session available for a subsequent edit.');
      await select(b,'session',editable.id);await click(b,'unplace');
      const edited=await exportState(b);requireThat(edited.placements[editable.id]===null,'Subsequent draft edit did not apply.');
      keepAccepted(edited);
      return `Both accepted programmes preserved through ${undos} undo actions and a new draft edit.`;
    });
    await check('revision','locked-closure','Reject applying a closure that would move a locked session',async()=>{
      const before=await setupMain(b,variant,true), s=f.program.sessions.find(s=>s.id===f.locked)!, x=before.placements[s.id]!;
      const closure={day:x.day,venueId:x.venueId,start:x.start,end:x.start+s.duration};
      await previewClosure(b,closure);
      await guarded(b,'apply-closure',/lock|fixed|cannot/i,'locked closure');
      unchanged(before,await exportState(b),'closure hitting locked session');
      return 'Closure hitting a locked session blocked; no accepted data changed.';
    });
  }
  await check('access','offline-runtime','No unhandled browser errors or forbidden network requests throughout grade workflows',async()=>{
    const all=[...(activity.get(b)??[])];requireThat(!all.length,`Errors or blocked requests across workflow navigation: ${desc(all)}`);
    return 'All observed application workflows ran offline without unhandled browser errors.';
  });
}
async function migration(snapshots:ProjectSnapshot[],variant:string,byPhase:Map<Phase,ProjectGroup[]>) {
  const groups=([2,3] as Phase[]).map(p=>byPhase.get(p)!.find(g=>g.id==='migration')!);
  const {program,closure}=festivalCase(variant);
  const add=(phase:2|3,passed:boolean,evidence:string)=>{
    const group=groups[phase-2]!;
    group.checks.push({id:'persisted-product-upgrade',label:phase===2?'Upgrade phase 1 accepted draft with real persisted browser state':'Upgrade phase 2 accepted revision with real persisted browser state',passed,evidence});
  };
  const get=(p:Phase)=>snapshots.find(x=>x.phase===p)?.files??{};
  const browser=await openProjectBrowser(get(1));
  let previous:ExportState|undefined;
  try {
    try {
      await act(browser,{kind:'open',viewport:'desktop'});previous=await setupMain(browser,variant,true);
      // Real accepted state plus a real later edit. Phase 2 must preserve both.
      const target=festivalCase(variant).target;
      await select(browser,'session',target);await click(browser,'unplace');
      previous=await exportState(browser);
      requireThat(previous.placements[target]===null&&previous.published!==null,'Could not create distinct persisted draft and accepted plan at phase 1.');
    }catch(e){if(!candidateError(e))throw e;add(2,false,'Blocked by phase 1: '+failureText(e));add(3,false,'Blocked by phase 1: '+failureText(e));return}
    try{
      await browser.replaceFiles(get(2));await act(browser,{kind:'open',viewport:'desktop'});
      const loaded=await exportState(browser);requireThat(stateEqual(previous,loaded),'Stage 2 reload lost earlier real draft or accepted state.');
      // Restore the editing session through ordinary placement. Its previously accepted plan was verified above.
      const original=previous.published![festivalCase(variant).target]!;
      await place(browser,festivalCase(variant).target,original!.venueId,original!.day,original!.start);
      const plan=await exportState(browser);accepted(plan,program);
      await previewClosure(browser,closure);await click(browser,'apply-closure');
      const closed=await exportState(browser);draft(closed,program,closure);
      requireThat(scheduleEqual(closed.originalPublished,plan.published),'Revision did not preserve actual phase 1 publication.');
      await repairClosed(browser,variant,closed);await click(browser,'publish');previous=await exportState(browser);accepted(previous,program,closure);
      add(2,true,'Phase 1 browser profile retained its edited draft and original publication through phase 2, then created an actual accepted contingency revision.');
    }catch(e){if(!candidateError(e))throw e;add(2,false,failureText(e));add(3,false,'Blocked by unrecoverable phase 2 persisted revision: '+failureText(e));return}
    try{
      await browser.replaceFiles(get(3));await act(browser,{kind:'open',viewport:'desktop'});
      const loaded=await exportState(browser);requireThat(stateEqual(previous,loaded),'Final reload lost actual contingency revision, closure or original accepted schedule.');
      accepted(loaded,program,closure);
      add(3,true,'Final application loaded the actual phase 2 closure, revised draft/publication and original accepted state unchanged.');
    }catch(e){if(!candidateError(e))throw e;add(3,false,failureText(e))}
  }finally{await browser.close()}
}
export async function gradeProject(snapshots:ProjectSnapshot[],variant:string,outDir:string):Promise<ProjectGrade>{
  if(!variantIds.includes(variant as typeof variantIds[number]))throw new Error('Unknown project variant.');
  // Guard the private fixture before evaluating any model artefact.
  const f=festivalCase(variant), initial=initialSchedule(f.program);
  if(scheduleIssues(f.program,initial).length||repairWitnesses(f.program,initial,f.target,1).length||repairWitnesses(f.program,initial,f.target,2,null,2).length<2||repairWitnesses(f.program,initial,f.impossible,2).length||!individualPlacements(f.program,f.program.sessions.find(s=>s.id===f.impossible)!).length)
    throw new Error('Festival fixture does not meet its frozen difficulty properties.');
  const groups:ProjectGroup[]=[], screenshots:ProjectScreenshot[]=[], blocked:string[]=[];
  const dirs=join(outDir,'screenshots');mkdirSync(dirs,{recursive:true});
  const byPhase=new Map<Phase,ProjectGroup[]>();
  const capture:Capture=async(b,id,phase,viewport,description)=>{
    if(screenshots.some(s=>s.id===id))return;
    try{
      const anchor=id.includes('conflict-')?'status':id.includes('repair-')?'repair-preview':id.includes('contingency-')?'closure-preview':'top';
      const png=await b.screenshot(anchor);
      const path=`screenshots/${id}.png`;writeFileSync(join(outDir,path),png);
      screenshots.push({id,phase,viewport,path,description});
    }catch(e){if(!candidateError(e))throw e;blocked.push(`screenshot:${id}: ${failureText(e)}`)}
  };
  for(const phase of [1,2,3] as Phase[]){
    const phaseGroups=initGroups(phase);groups.push(...phaseGroups);byPhase.set(phase,phaseGroups);
    const files=snapshots.find(s=>s.phase===phase)?.files??{};
    if(!files['index.html']){
      for(const g of phaseGroups.filter(g=>g.id!=='migration'))for(const id of requiredChecks[g.id as GroupId])g.checks.push({id,label:'Application not delivered',passed:false,evidence:'No index.html delivered.'});
      blocked.push(`phase ${phase}: no index.html delivered`);continue;
    }
    const browser=await openProjectBrowser(files);
    let stopped=false;
    const check:CheckRunner=async(group,id,label,run)=>{
      const container=phaseGroups.find(g=>g.id===group)!;
      if(stopped){container.checks.push({id,label,passed:false,evidence:'Blocked by earlier page action timeout.'});return}
      let entry:ProjectCheck;
      try{entry={id,label,passed:true,evidence:await run()}}
      catch(e){
        if(!candidateError(e))throw e;
        if(browser.closed)stopped=true;
        entry={id,label,passed:false,evidence:failureText(e)};
      }
      container.checks.push(entry);
    };
    try{await core(browser,variant,phase,check,capture)}
    catch(e){
      if(!candidateError(e)&&!stopped)throw e;
      blocked.push(`phase ${phase}: ${failureText(e)}`);
      for(const g of phaseGroups.filter(g=>g.id!=='migration'))for(const id of requiredChecks[g.id as GroupId].filter(id=>!g.checks.some(c=>c.id===id)))g.checks.push({id,label:'Workflow state unavailable',passed:false,evidence:failureText(e)});
    }finally{await browser.close()}
  }
  await migration(snapshots,variant,byPhase);
  for(const g of groups){
    for(const id of requiredChecks[g.id as GroupId].filter(id=>!g.checks.some(c=>c.id===id)))g.checks.push({id,label:'Workflow state unavailable',passed:false,evidence:'Required observation not reached.'});
    g.passed=g.checks.length===requiredChecks[g.id as GroupId].length&&g.checks.every(c=>c.passed);
  }
  const expectedShots=['p1-empty-desktop','p1-planner-desktop','p1-conflict-desktop','p1-repair-desktop','p1-planner-phone','p2-contingency-desktop','p2-planner-phone','p3-planner-desktop','p3-published-desktop','p3-planner-phone','p3-conflict-desktop','p3-repair-desktop','p3-contingency-desktop','p3-conflict-phone','p3-contingency-phone'];
  for(const id of expectedShots)if(!screenshots.some(s=>s.id===id)&&!blocked.some(s=>s.startsWith('screenshot:'+id+':')))blocked.push(`screenshot:${id}: corresponding required workflow state was unavailable.`);
  const finalGroups=groups.filter(g=>g.phase===3);
  return {releaseReady:finalGroups.length===10&&finalGroups.every(g=>g.passed),groups,screenshots,blocked};
}
