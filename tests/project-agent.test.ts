import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { projectAgent } from '../project/agent.ts';
import { ProjectWorkspace } from '../project/workspace.ts';
import { runPhases } from '../project/phases.ts';
import { type Phase, type StageStatus } from '../project/types.ts';

test('actual Pi project agent preserves context, executes files, recovers a checkpoint and a length stop',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'forseti-agent-'));
  const store=new ProjectWorkspace(dir,{'brief.txt':'public'});
  const requests:any[]=[];
  let n=0, idle=0;
  const model='test-project-model';
  const server=createServer((req,res)=>{
    let raw='';req.on('data',c=>raw+=String(c));req.on('end',()=>{
      const body=raw?JSON.parse(raw):{};
      requests.push(body);
      const seq=++n;
      res.setHeader('content-type','text/event-stream');
      const chunk=(delta:object,finish:string|null,usage?:object)=>`data: ${JSON.stringify({id:`p-${seq}`,object:'chat.completion.chunk',created:0,model,choices:[{index:0,delta,finish_reason:finish}],...(usage?{usage}:{})})}\n\n`;
      const calls:Partial<Record<number,{name:string;args:string;finish?:string}>>={
        1:{name:'write_file',args:JSON.stringify({path:'index.html',content:'<html><body>Original</body></html>'})},
        3:{name:'checkpoint',args:'{}'},
        4:{name:'write_file',args:'{"path":"leak.txt","content":',finish:'length'},
        5:{name:'replace_text',args:JSON.stringify({path:'index.html',oldText:'Original',newText:'Revised'})},
        ...(process.env.FORSETI_REQUIRE_PROJECT_BROWSER==='1'?{7:{name:'browser',args:JSON.stringify({action:{kind:'open'}})}}:{}),
      };
      const call=calls[seq];
      const delta=call?{role:'assistant',tool_calls:[{index:0,id:`tool-${seq}`,type:'function',function:{name:call.name,arguments:call.args}}]}:{role:'assistant',content:'Finished this request.'};
      res.end(chunk(delta,null)+chunk({},call?(call.finish??'tool_calls'):'stop',{prompt_tokens:100,completion_tokens:20,total_tokens:120})+'data: [DONE]\n\n');
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const driver=projectAgent({model:{id:'test',label:'Test',provider:'local',model,auth:'none',enabled:true,thinking:'high'},url,context:262144,workspace:store,attemptDir:dir,notify:()=>{},verifyIdle:async()=>{idle++;}});
  try {
    const stages=await runPhases({driver,prompt:p=>`phase request ${p}`,signal:new AbortController().signal,deadlines:[20_000,40_000,60_000],
      snapshot:(phase:Phase,status:StageStatus,elapsedMs,cumulativeMs,error)=>({phase,status,elapsedMs,cumulativeMs,snapshot:'test',snapshotHash:'test',stats:driver.stats(),error})});
    assert.deepEqual(stages.map(s=>s.status),['finished','finished','finished']);
    assert.equal(store.snapshot()['index.html'],'<html><body>Revised</body></html>');
    assert.equal(store.snapshot()['leak.txt'],undefined,'truncated tool calls must never execute');
    assert.equal(driver.stats().resets,2);
    assert.ok(idle>=5);
    for(const request of requests) assert.equal(request.chat_template_kwargs.reasoning_effort,'high');
    assert.match(JSON.stringify(requests[2].messages),/phase request 1/);
    assert.match(JSON.stringify(requests[2].messages),/phase request 2/);
    assert.doesNotMatch(JSON.stringify(requests[0].messages),/phase request 2/);
    if(process.env.FORSETI_REQUIRE_PROJECT_BROWSER==='1') assert.match(readFileSync(join(dir,'events.jsonl'),'utf8'),/Revised/);
  }finally{await driver.close();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});
