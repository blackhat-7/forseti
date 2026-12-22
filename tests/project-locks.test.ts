import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { activeRuns, claim } from '../src/locks.ts';
import type { ModelConfig } from '../src/types.ts';

const local=(id:string):ModelConfig=>({id,label:id,model:id,provider:'local',auth:'none',thinking:'high',enabled:true});
test('project locks exclude tasks and interviews and do not appear as legacy runs',()=>{
  const root=mkdtempSync(join(tmpdir(),'forseti-project-lock-'));
  try {
    const held=claim(root,[local('nano'),local('muse')],'project-one','project');
    assert.equal(activeRuns(root).size,0);
    assert.equal(activeRuns(root,'project').get('project-one'),process.pid);
    assert.throws(()=>claim(root,[local('other')],'legacy'),/local GPU/);
    assert.throws(()=>claim(root,[local('other')],'interview','interview'),/local GPU/);
    for(const lock of held)rmSync(lock);
    const legacy=claim(root,[local('other')],'legacy');
    assert.equal(activeRuns(root).get('legacy'),process.pid);
    assert.throws(()=>claim(root,[local('nano')],'project-two','project'),/local GPU/);
    for(const lock of legacy)rmSync(lock);
  }finally{rmSync(root,{recursive:true,force:true});}
});
