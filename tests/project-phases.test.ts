import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPhases, type PhaseDriver, type PhaseReply } from '../project/phases.ts';
import { emptyStats, type ProjectStage } from '../project/types.ts';

const snapshot = (phase: 1|2|3, status: ProjectStage['status'], elapsedMs: number, cumulativeMs: number, error?: string): ProjectStage =>
  ({phase,status,elapsedMs,cumulativeMs,error,snapshot:'test',snapshotHash:'test',stats:emptyStats()});

test('phase requests append normally, early finishes carry available time, checkpoint restores only revealed requests', async () => {
  const calls: { phase: number; text: string; deadline: number }[] = [], resets: string[] = [];
  let second = 0;
  const driver: PhaseDriver = {
    async prompt(phase,text,_signal,deadline): Promise<PhaseReply> {
      calls.push({phase,text,deadline});
      if (phase === 2 && !second++) return {status:'checkpoint'};
      return {status:'finished'};
    },
    reset(reason) { resets.push(reason); },
    stats: emptyStats,
    async settle() {},
  };
  const result = await runPhases({driver,prompt: p=>`request ${p}`,snapshot,signal:new AbortController().signal,deadlines:[500,1000,1500]});
  assert.deepEqual(result.map(x=>x.status), ['finished','finished','finished']);
  assert.equal(calls[0]!.text,'request 1');
  assert.equal(calls[1]!.text,'request 2');
  assert.match(calls[2]!.text,/request 1[\s\S]+request 2/);
  assert.doesNotMatch(calls[2]!.text,/request 3/);
  assert.equal(calls[3]!.text,'request 3');
  assert.deepEqual(resets,['checkpoint']);
  assert.ok(result[2]!.cumulativeMs < 500);
});
test('timeout settles aborted agent before next phase and replays original brief from files', async () => {
  const calls: string[] = [], operations: string[] = [];
  const driver: PhaseDriver = {
    async prompt(phase,message,signal) {
      calls.push(message);
      if (phase !== 1) return {status:'finished'};
      await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{operations.push('aborted');resolve();},{once:true}));
      return {status:'finished'};
    },
    reset(reason) { operations.push(reason); },
    stats: emptyStats,
    async settle() { operations.push('settled'); },
  };
  const result = await runPhases({driver,prompt: p=>`request ${p}`,snapshot,signal:new AbortController().signal,deadlines:[25,500,1000]});
  assert.equal(result[0]!.status,'timeout');
  assert.equal(result[1]!.status,'finished');
  assert.deepEqual(operations,['aborted','settled','phase 1 timeout','settled','settled']);
  assert.match(calls[1]!,/request 1[\s\S]+request 2/);
  assert.doesNotMatch(calls[1]!,/request 3/);
});
test('a provider failure is not-run, and no later request is revealed', async () => {
  let calls=0;
  const driver: PhaseDriver = { async prompt() { calls++;return {status:'not-run',error:'provider failure'}; }, reset(){},stats:emptyStats,async settle(){} };
  const stages=await runPhases({driver,prompt:p=>`request ${p}`,snapshot,signal:new AbortController().signal,deadlines:[1000,2000,3000]});
  assert.equal(calls,1); assert.equal(stages[0]!.status,'not-run');
});
