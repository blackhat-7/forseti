import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderProjectReport } from '../project/report.ts';
import { projectEventMetrics } from '../project/review.ts';
import { emptyStats, type ProjectRun, type ProjectAttempt } from '../project/types.ts';

function setup() {
  mkdirSync('.tmp',{recursive:true});
  const dir=mkdtempSync(join(process.cwd(),'.tmp/project-report-'));
  const stats=emptyStats();
  const models: ProjectRun['models'] = [{id:'one',label:'Model One',model:'one',thinking:'high'}, {id:'two',label:'Model Two',model:'two',thinking:'high'}];
  const planned=['a','b'].flatMap(variant=>models.map(m=>({variant,modelId:m.id})));
  const attempts: ProjectAttempt[] = planned.map((job,i)=>({
    ...job,id:String(i+1),status:'completed',stats,stages:[{phase:1,status:'finished',elapsedMs:30_000,cumulativeMs:30_000,stats,snapshot:`attempts/${i+1}/stage1.json`,snapshotHash:'stagehash'},{phase:3,status:'timeout',elapsedMs:900_000,cumulativeMs:930_000,stats,snapshot:`attempts/${i+1}/stage3.json`,snapshotHash:'finalhash'}],
    grade:{releaseReady:i%2===0,blocked:i%2===0?[]:['Unrecoverable data loss'],screenshots:[],groups:[
      {id:'persist',label:'Persistence',phase:1,passed:true,critical:true,checks:[{id:'save',label:'Saved',passed:true,evidence:'Stored'}]},
      {id:'persist',label:'Persistence',phase:3,passed:i%2===0,critical:true,checks:[{id:'reload',label:'Reload',passed:i%2===0,evidence:i%2===0?'Retained':'Data disappeared on reload'}]},
    ]},
  }));
  const run:ProjectRun={schema:1,id:'run-test',kind:'project',projectId:'festival',title:'Festival Planner',created:'2026-01-01',status:'completed',submissionFingerprint:'submission',gradingFingerprint:'grading',
    protocol:{deadlinesMs:[1_800_000,3_000_000,3_600_000],context:262144,effort:'high'},models,planned,attempts};
  return {dir,run,close:()=>rmSync(dir,{recursive:true,force:true})};
}
test('project report shows release gate and deadline artifacts, stage regressions and scoped lead without a phantom quality vote',()=>{
  const s=setup();
  try {
    const report=renderProjectReport(s.dir,s.run);
    assert.match(report,/Provisional lead on this project — Model One/);
    assert.match(report,/Both leads come from passing the release gate/);
    assert.match(report,/Release-ready/);
    assert.match(report,/timeout/);
    assert.match(report,/Phase 3 lost a previously passing Persistence group/);
    assert.match(report,/Data disappeared on reload/);
    assert.match(report,/Blind review packet pending/);
    assert.match(report,/Two matched instances support only a project-specific conclusion/);
    assert.doesNotMatch(report,/universal winner|overall best/i);
  } finally {s.close();}
});
test('controls and not-run records are never presented as a model winner',()=>{
  const s=setup();
  try {
    s.run.kind='control';
    assert.match(renderProjectReport(s.dir,s.run),/Control calibration/);
    assert.doesNotMatch(renderProjectReport(s.dir,s.run),/Provisional lead/);
    s.run.kind='project';
    s.run.attempts[2]!.status='not-run'; s.run.attempts[2]!.grade=undefined; s.run.attempts[2]!.error='Browser launch failed';
    const report=renderProjectReport(s.dir,s.run);
    assert.match(report,/Mixed or inconclusive/);
    assert.match(report,/Not evaluated – not-run/);
    assert.match(report,/Browser launch failed/);
    assert.doesNotMatch(report,/Provisional lead/);
  } finally {s.close();}
});
test('trace metrics distinguish read-only repeated request signatures from repeated write paths',()=>{
  const s=setup();
  try {
    const dir=join(s.dir,'attempts','1');mkdirSync(dir,{recursive:true});
    const tool=(name:string,args:Record<string,unknown>,ok=true)=>({phase:1,type:'tool',data:{name,args,ok}});
    writeFileSync(join(dir,'events.jsonl'),[
      {type:'http',data:{status:200}},
      tool('read_file',{path:'index.html'}),tool('read_file',{path:'index.html'}),
      tool('write_file',{path:'index.html'}),tool('write_file',{path:'index.html'}),
      tool('browser',{action:{kind:'open',path:'tests/smoke-test.html'}}),
      tool('browser',{action:{kind:'inspect'}}),
      tool('browser',{action:{kind:'inspect'}},false),
    ].map(x=>JSON.stringify(x)).join('\n')+'\n');
    assert.deepEqual(projectEventMetrics(s.dir,'1'),{requests:1,repeatedRequests:2,browserActions:3,testPageRequests:1,failedTools:1});
    assert.match(renderProjectReport(s.dir,s.run),/2 repeated read\/list\/browser request signatures/);
  } finally {s.close();}
});
