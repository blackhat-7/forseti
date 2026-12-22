import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, phasePrompt, controls, gradeProject, variantIds } from '../suites/project/festival/suite.ts';
import { affectedByClosure, changedIds, festivalCase, initialSchedule, individualPlacements, probeCase, repairWitnesses, scheduleIssues } from '../suites/project/festival/private/data.ts';

test('two matched festival programmes have independently proven nonlocal repairs, distinct valid choices and meaningful contingency changes',()=>{
  for(const variant of variantIds){
    const f=festivalCase(variant),p=f.program,rows=initialSchedule(p);
    assert.equal(p.sessions.length,36);
    assert.equal(p.venues.length,5);
    assert.equal(p.presenters.length,15);
    const demo=festivalCase(variant,'demo');
    assert.equal(demo.program.sessions.length,30);
    const privateTarget=p.sessions.find(s=>s.id===f.target)!;
    const publicTarget=demo.program.sessions.find(s=>s.id===demo.target)!;
    assert(privateTarget.presenters.length!==publicTarget.presenters.length||privateTarget.equipment.join()!==publicTarget.equipment.join(),'Private repair topology differs from public demo');
    if(variant==='a'){
      const place=individualPlacements(p,privateTarget)[0]!;
      const overlap=scheduleIssues(p,{...rows,[f.target]:place});
      assert(overlap.some(x=>x.startsWith('room-conflict:')&&x.includes(f.target)));
      assert(overlap.some(x=>x.startsWith('presenter-conflict:')&&x.includes(f.target)));
    }else{
      assert.notEqual(p.venues.find(v=>v.id===f.closure.venueId)!.name,demo.program.venues.find(v=>v.id===demo.closure.venueId)!.name,'Private closure differs from public incident.');
    }
    assert.deepEqual(scheduleIssues(p,rows),[]);
    assert.equal(repairWitnesses(p,rows,f.target,0).length,0,'Direct placement must be impossible');
    assert.equal(repairWitnesses(p,rows,f.target,1).length,0,'One extra move must be insufficient');
    const valid=repairWitnesses(p,rows,f.target,2,null,2);
    assert.equal(valid.length,2,'Two different legal options exist within the bounded search');
    assert.notDeepEqual(valid[0],valid[1]);
    for(const repaired of valid){
      assert.equal(changedIds(rows,repaired).length,3);
      assert.deepEqual(scheduleIssues(p,repaired,null,true),[]);
      assert.deepEqual(affectedByClosure(p,repaired,f.closure),f.closureTargets.slice().sort());
      let closed={...repaired};
      for(const id of f.closureTargets)closed[id]=null;
      for(const id of f.closureTargets){
        if(closed[id])continue;
        const witnesses=repairWitnesses(p,closed,id,2,f.closure,1);
        assert.equal(witnesses.length,1,'Closure is recoverable');
        closed=witnesses[0]!;
      }
      assert.deepEqual(scheduleIssues(p,closed,f.closure,true),[]);
    }
    const possible=individualPlacements(p,p.sessions.find(s=>s.id===f.impossible)!);
    assert(possible.length>0,'Impossible case has individually legal options');
    assert(possible.every(place=>scheduleIssues(p,{...rows,[f.impossible]:place}).some(e=>e.startsWith('room-conflict:')&&e.includes(f.locked))),'All individual placements are blocked by a real lock');
    assert.equal(repairWitnesses(p,rows,f.impossible,2).length,0,'Optional request has no bounded repair because of locked conflict.');
  }
});
test('oracle catches independent room, presenter, capacity, access, availability, equipment, locks and boundary failures',()=>{
  for(const variant of variantIds){
    const x=probeCase(variant),p=x.program,rows=initialSchedule(p);
    const tryAt=(venueId:string,start:number)=>scheduleIssues(p,{...rows,[x.target]:{venueId,day:1,start}});
    assert.deepEqual(tryAt(x.venue,x.start),[]);
    assert(tryAt(x.venue,x.conflictStart).some(x=>x.startsWith('room-conflict:')));
    assert(tryAt(x.venue,x.presenterStart).some(x=>x.startsWith('presenter-conflict:')));
    assert(tryAt(x.venue,x.secondaryPresenterStart).some(x=>x.startsWith('presenter-conflict:')));
    assert(tryAt(x.small,x.start).some(x=>x.startsWith('capacity:')));
    assert(tryAt(x.stairs,x.start).some(x=>x.startsWith('accessibility:')));
    assert(tryAt(x.noProjection,x.start).some(x=>x.startsWith('equipment:')));
    assert(tryAt(x.venue,x.unavailableStart).some(x=>x.startsWith('venue-unavailable:')));
    assert(tryAt(x.venue,x.presenterUnavailableStart).some(x=>x.startsWith('presenter-unavailable:')));
    assert(tryAt(x.venue,x.start+1).some(x=>x.startsWith('grid-or-day:')));
    assert(scheduleIssues(p,{...rows,[x.locked]:null}).includes('locked:'+x.locked));
    assert(scheduleIssues(p,rows,null,true).includes('unplaced:'+x.target));
  }
});
test('public initial fixtures contain only the initial legitimate product contract, not hidden labels or the continuation',()=>{
  for(const v of variantIds){
    const data=fixture(v);
    assert.deepEqual(Object.keys(data).sort(),['CONTRACT.md','programme.json']);
    const initial=phasePrompt(v,1),later=phasePrompt(v,2);
    assert(!initial.includes('closure-preview'));
    assert(!data['CONTRACT.md']!.includes('closure-preview'));
    assert(later.includes('closure-preview'));
    assert.notDeepEqual(JSON.parse(data['programme.json']!),festivalCase(v).program);
    assert(!JSON.stringify(data).includes(festivalCase(v).target));
  }
});
let skip: string|false=false;
try{execFileSync('/usr/bin/systemd-run',['--user','--scope','--quiet','--collect','--','/usr/bin/true'],{stdio:'ignore',timeout:5000})}
catch{skip='Festival browser controls require the host user systemd manager';}
if(process.env.FORSETI_REQUIRE_PROJECT_BROWSER==='1'&&skip)throw new Error(skip);

test('real browser evaluator accepts the independently authored reference and rejects inert, invalid and migration controls',{skip,timeout:15*60_000},async()=>{
  const dir=join(import.meta.dirname,'..','.tmp');mkdirSync(dir,{recursive:true});
  const scratch=mkdtempSync(join(dir,'festival-controls-'));
  // Run the positive and sharply targeted negative controls on the real browser seam.
  // Both programme variants and all visual calibration controls are exercised before the experiment.
  const jobs=[['a','reference'],['b','reference'],['a','inert'],['a','invalid'],['b','migration'],['a','lineage']] as const;
  let cursor=0;
  await Promise.all(Array.from({length:2},async()=>{
    while(cursor<jobs.length){
      const [v,k]=jobs[cursor++]!;const grade=await gradeProject(controls(v)[k]!,v,join(scratch,v,k));
      assert.equal(grade.releaseReady,k==='reference',`${v}/${k}: ${JSON.stringify(grade.groups.filter(g=>!g.passed))}`);
      assert.equal(grade.groups.length,28,'Eight initial, ten change, ten final groups');
      if(k==='reference')assert.equal(grade.screenshots.length,15);
      if(k==='invalid')assert(grade.groups.some(g=>g.phase===3&&g.id==='publication'&&!g.passed));
      if(k==='migration')assert(grade.groups.some(g=>g.phase===3&&g.id==='migration'&&!g.passed));
      if(k==='lineage'){
        const failures=grade.groups.filter(g=>!g.passed);
        assert.deepEqual(failures.map(g=>[g.phase,g.id]),[[2,'revision'],[3,'revision']]);
        for(const g of failures)assert(g.checks.some(c=>c.id==='lineage-after-undo'&&!c.passed));
      }
    }
  }));
});
