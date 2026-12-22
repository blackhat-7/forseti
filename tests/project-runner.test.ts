import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { atomicJson } from '../src/files.ts';
import { DEFAULT_JUDGE } from '../src/config.ts';
import type { Config } from '../src/types.ts';
import { projectIdentity, runProjectExperiment, loadSnapshots, projectRunDir } from '../project/runner.ts';
import { readProjectRun } from '../project/store.ts';

function workspace(){
  const root=mkdtempSync(join(process.cwd(),'.tmp/project-runner-'));
  for(const path of ['project','suites/project/festival','src/files.ts','src/auth.ts','src/local.ts','src/adapter.ts','src/locks.ts','package-lock.json']){
    mkdirSync(join(root,path.split('/').slice(0,-1).join('/')),{recursive:true});
    cpSync(path,join(root,path),{recursive:true});
  }
  const id=projectIdentity(root);
  atomicJson(root,'.state/project-controls.json',{id:'synthetic-pilot',submissionFingerprint:id.submissionFingerprint,gradingFingerprint:id.gradingFingerprint});
  return root;
}
const config=(url:string):Config=>({schema:1,suite:'suites/personal/suite.json',disabledTests:[],removedTests:[],models:[{id:'test',label:'Test',provider:'local',model:'synthetic-project',auth:'none',enabled:true,thinking:'max'}],local:{url},judge:DEFAULT_JUDGE});
const engine={coldStart:true,contextShift:false,checkpoint:'synthetic',backend:'synthetic'};

test('trusted activation failure retains locks when server restoration also fails',async()=>{
  const root=workspace();
  try{
    const run=await runProjectExperiment({root,config:config('http://127.0.0.1:9'),jobs:[{modelId:'test',variant:'a'}],signal:new AbortController().signal,
      notify:()=>{},activation:{original:'original',async activate(){throw Error('launch failure');},async verifyIdle(){},async restore(){throw Error('restore failure');}}});
    assert.equal(run.status,'not-run');assert.equal(run.restore?.restored,false);
    assert.ok(existsSync(join(root,'.state/locks/local-gpu.lock')));
    assert.equal(readProjectRun(root,run.id).attempts[0]!.status,'not-run');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('production project runner saves and grades the real three-phase synthetic agent submission', {skip:process.env.FORSETI_REQUIRE_PROJECT_BROWSER!=='1'}, async()=>{
  const root=workspace(),calls:any[]=[];
  const server=createServer((req,res)=>{
    let raw='';req.on('data',c=>raw+=String(c));req.on('end',()=>{
      if(req.url==='/v1/models'){res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'synthetic-project',meta:{n_ctx:262144}}]}));return;}
      const body=JSON.parse(raw);calls.push(body);
      res.setHeader('content-type','text/event-stream');
      const chunk=(delta:object,finish:string|null,usage?:object)=>`data: ${JSON.stringify({id:'fake',object:'chat.completion.chunk',created:0,model:'synthetic-project',choices:[{index:0,delta,finish_reason:finish}],...(usage?{usage}:{})})}\n\n`;
      // An intentionally empty synthetic build. The private grader must record failures.
      res.end(chunk({role:'assistant',content:'Done.'},null)+chunk({},'stop',{prompt_tokens:100,completion_tokens:2,total_tokens:102})+'data: [DONE]\n\n');
    });
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let restores=0,activates=0;
  try{
    const run=await runProjectExperiment({root,config:config(url),jobs:[{modelId:'test',variant:'a'}],signal:new AbortController().signal,notify:()=>{},
      activation:{original:'original',async activate(){activates++;return engine;},async verifyIdle(){},async restore(){restores++;}}});
    assert.equal(run.status,'completed');assert.equal(activates,1);assert.equal(restores,1);
    assert.equal(calls.length,3);
    const attempt=run.attempts[0]!;assert.equal(attempt.stages.length,3);assert.ok(attempt.grade);
    assert.equal(attempt.grade.releaseReady,false);assert.equal(loadSnapshots(projectRunDir(root,run.id),attempt).length,3);
    assert.ok(!existsSync(join(root,'.state/locks/local-gpu.lock')));
  }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});}
});
