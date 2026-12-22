import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { makeReviewPacket, importReview, reviewSummary, REVIEW_RUBRIC, type ReviewManifest, type ReviewInput, type ReviewerIdentity } from '../project/review.ts';
import { emptyStats, type ProjectRun, type ProjectAttempt, type Phase } from '../project/types.ts';

const REVIEWERS: ReviewerIdentity[] = [
  { id: 'reviewer-one', model: 'Vision reviewer', version: 'test-1', family: 'test-family' },
  { id: 'reviewer-two', model: 'Vision reviewer', version: 'test-1', family: 'test-family' },
];
const states: [string,Phase,'desktop'|'phone'][] = [
  ['p1-empty-desktop',1,'desktop'], ['p1-planner-desktop',1,'desktop'], ['p1-conflict-desktop',1,'desktop'], ['p1-repair-desktop',1,'desktop'],
  ['p1-planner-phone',1,'phone'], ['p2-contingency-desktop',2,'desktop'], ['p2-planner-phone',2,'phone'], ['p3-planner-desktop',3,'desktop'],
  ['p3-published-desktop',3,'desktop'], ['p3-planner-phone',3,'phone'],
  ['p3-conflict-desktop',3,'desktop'], ['p3-repair-desktop',3,'desktop'], ['p3-contingency-desktop',3,'desktop'],
  ['p3-conflict-phone',3,'phone'], ['p3-contingency-phone',3,'phone'],
];
function crc32(data: Buffer) {
  let c = -1;
  for (const byte of data) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return (c ^ -1) >>> 0;
}
function chunk(name: string, data: Buffer) {
  const kind = Buffer.from(name);
  const head = Buffer.alloc(4), crc = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([kind,data])));
  return Buffer.concat([head, kind, data, crc]);
}
function image(width: number, height: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8]=8; header[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.alloc((width * 3 + 1) * height))),chunk('IEND',Buffer.alloc(0))]);
}
const desktop = image(1440,900), phone = image(390,844);
function setup(): {dir:string;run:ProjectRun;close:()=>void} {
  mkdirSync('.tmp', { recursive: true });
  const dir = mkdtempSync(join(process.cwd(), '.tmp/project-review-'));
  const models: ProjectRun['models'] = [
    { id:'nano-test', label:'NemoChonk Nano', model:'NanoModel', thinking:'high' },
    { id:'muse-test', label:'Muse Glimmer 1.5', model:'MuseModel', thinking:'high' },
  ];
  const planned = ['a','b'].flatMap(variant => models.map(m => ({ modelId:m.id,variant })));
  const attempts: ProjectAttempt[] = planned.map((job,index) => {
    const id = String(index+1).padStart(3,'0'), cwd=join(dir,'attempts',id);
    mkdirSync(cwd,{recursive:true});
    const stages = ([1,2,3] as const).map(phase => {
      const snapshot=`attempts/${id}/phase-${phase}.json`;
      const body=JSON.stringify({'index.html':`<script>doSomething();</script>\n${job.modelId}\n`, 'notes.md': 'Make a safe revision.\n'});
      writeFileSync(join(dir,snapshot),body);
      return {phase,status:'finished' as const,elapsedMs:100,cumulativeMs:phase*100,snapshot,snapshotHash:createHash('sha256').update(body).digest('hex'),stats:emptyStats()};
    });
    writeFileSync(join(cwd,'events.jsonl'), JSON.stringify({seq:1,phase:1,type:'tool',at:'secret-time',data:{name:'browser',args:{kind:'click'},output:'ok',ms:2300,model:job.modelId}})+'\n');
    const screenshots=states.map(([state,phase,viewport])=>{
      const path=`attempts/${id}/${state}.png`;
      writeFileSync(join(dir,path),viewport==='desktop'?desktop:phone);
      return {id:state,phase,viewport,path,description:'Example state'};
    });
    return {...job,id,status:'completed',stages,stats:emptyStats(),grade:{releaseReady:true,blocked:[],screenshots,groups:[{id:'edit',label:'Edit work',phase:3,passed:true,critical:true,checks:[{id:'test-edit',label:'Edit preserved',passed:true,evidence:'Observed output'}]}]}};
  });
  return {dir, run:{schema:1,id:'project-run',projectId:'festival',title:'Festival planner',created:'2026-01-01',status:'completed',submissionFingerprint:'submitted',gradingFingerprint:'grade1',protocol:{deadlinesMs:[1_800_000,3_000_000,3_600_000],context:262144,effort:'high'},models,planned,attempts,reviewers:REVIEWERS},close:()=>rmSync(dir,{recursive:true,force:true})};
}
const briefs = () => ['Make a product.','Change the product.','Deliver it.'];
function submission(manifest: ReviewManifest, pair: ReviewManifest['pairs'][number], order: string[], reviewer: ReviewerIdentity, winner: string, mode:'visual'|'engineering'='visual'): ReviewInput {
  const viewed=mode==='visual' ? manifest.evidence.filter(e=>e.kind==='screenshot' && order.includes(e.artifact)).map(e=>e.id) : [];
  const selected = mode==='visual'?['creativity','premium'] as const:['planning','decisions','engineering'] as const;
  const artifacts = order.map(artifact=>{
    const screens=manifest.evidence.filter(e=>e.artifact===artifact && e.kind==='screenshot');
    const src=manifest.evidence.find(e=>e.artifact===artifact && e.kind==='source')!;
    const action=manifest.evidence.find(e=>e.artifact===artifact && e.kind==='event')!;
    const findings=selected.flatMap(d=>REVIEW_RUBRIC[d].map(([item])=>{
      const evidence=mode==='visual'?screens.map(x=>({id:x.id})):[{id:src.id,lines:[1,1] as [number,number]}, {id:action.id,lines:[1,1] as [number,number]}];
      return {item,verdict:'yes' as const,reason:'Observed evidence supports this merit',evidence};
    }));
    return {artifact,findings};
  });
  return {schema:1,packetId:manifest.packetId,bundleHash:manifest.bundleHash,rubricHash:manifest.rubricHash,reviewer,sessionId:randomUUID(),pairId:pair.id,mode,order,viewed,blindnessCompromised:false,artifacts,
    ...(mode==='visual'?{preference:{winner,reason:'Compared actual rendered states',evidence:order.map(id=>({id:manifest.evidence.find(e=>e.artifact===id&&e.kind==='screenshot')!.id}))}}:{})};
}
function enter(dir: string, input: ReviewInput) {
  const p=join(dir,'review-input-'+randomUUID()+'.json');
  writeFileSync(p,JSON.stringify(input));
  return importReview(dir,p);
}
function packet(set: ReturnType<typeof setup>) {
  return makeReviewPacket(set.dir,set.run,briefs,{reviewers:REVIEWERS});
}
test('blind packet separates engineering evidence from visual order galleries and hides identity and timing',()=>{
  const set=setup();
  try {
    const p=packet(set);
    assert.equal(p.manifest.pairs.length,2);
    for(const pair of p.manifest.pairs) assert.deepEqual(pair.orders[1],[...pair.orders[0]!].reverse());
    assert.equal(p.manifest.evidence.filter(e=>e.kind==='screenshot').length,60);
    const visual=JSON.parse(readFileSync(join(p.directory,'visual','manifest.json'),'utf8'));
    const engineering=JSON.parse(readFileSync(join(p.directory,'engineering','manifest.json'),'utf8'));
    assert.ok(visual.evidence.every((e:{kind:string})=>['screenshot','state','brief'].includes(e.kind)));
    assert.ok(engineering.evidence.every((e:{kind:string})=>!['screenshot','state'].includes(e.kind)));
    const files=p.manifest.evidence.filter(e=>e.kind!=='screenshot').map(e=>readFileSync(join(p.directory,e.path),'utf8')).join('\n');
    assert.doesNotMatch(files,/nano-test|muse-test|secret-time|2300/);
    assert.match(files,/Observed output/);
    assert.match(files,/model identity hidden/);
    const gallery=readFileSync(join(p.directory,'visual',p.manifest.pairs[0]!.id+'-order-1.html'),'utf8');
    assert.doesNotMatch(gallery,/<script>|nano-test|muse-test|doSomething/);
    assert.match(gallery,/images\/e\d+\.png/);
    assert.equal(reviewSummary(set.dir,set.run).pairs[0]!.verdict,'unresolved');
  } finally { set.close(); }
});
test('both reviewers must prefer the same fully viewed artifact in both presentation orders on both instances',()=>{
  const set=setup();
  try {
    const p=packet(set);
    const privateMap=JSON.parse(readFileSync(join(set.dir,'review-private',p.packetId+'.json'),'utf8'));
    for(const pair of p.manifest.pairs) {
      const winner=pair.orders[0]!.find(id=>set.run.attempts.find(a=>a.id===privateMap.attempts[id])?.modelId==='nano-test')!;
      for(const r of REVIEWERS) for(const order of pair.orders) {
        enter(set.dir,submission(p.manifest,pair,order,r,winner));
      }
      for(const r of REVIEWERS) enter(set.dir,submission(p.manifest,pair,pair.orders[0]!,r,winner,'engineering'));
    }
    const summary=reviewSummary(set.dir,set.run);
    assert.equal(summary.lead,'nano-test');
    assert.ok(summary.pairs.every(p=>p.verdict==='quality' && p.winner==='nano-test'));
    assert.equal(summary.preferenceEvidence.length,8);
    assert.equal(Object.keys(summary.attemptProfiles).length,4);
    assert.ok(Object.values(summary.attemptProfiles).every(ps=>ps.length===10));
  } finally { set.close(); }
});
test('partial viewing, position reversal, absent reviewer or missing screenshots do not produce quality lead',()=>{
  const set=setup();
  try {
    set.run.attempts[0]!.grade!.screenshots.pop();
    const p=packet(set);
    const pair=p.manifest.pairs[0]!;
    for (const r of REVIEWERS) for (const order of pair.orders) enter(set.dir,submission(p.manifest,pair,order,r,pair.orders[0]![0]!));
    const other=p.manifest.pairs[1]!;
    for (const r of REVIEWERS) for (const order of other.orders) enter(set.dir,submission(p.manifest,other,order,r,order[0]!));
    const result=reviewSummary(set.dir,set.run);
    assert.equal(result.lead,undefined);
    assert.ok(result.pairs.every(x=>x.verdict==='unresolved'));
    assert.match(result.pairs[0]!.reason,/Complete independent screenshot/);
    assert.match(result.pairs[1]!.reason,/disagree/);
  } finally { set.close(); }
});
test('invalid evidence, unsupported findings, duplicate orders and tampering cannot create a vote',()=>{
  const set=setup();
  try {
    const p=packet(set), pair=p.manifest.pairs[0]!;
    const input=submission(p.manifest,pair,pair.orders[0]!,REVIEWERS[0]!,pair.orders[0]![0]!);
    const wrong=structuredClone(input);
    wrong.artifacts[0]!.findings[0]!.evidence=[{id:input.artifacts[1]!.findings[0]!.evidence[0]!.id}];
    assert.throws(()=>enter(set.dir,wrong),/wrong-artifact/);
    const unsupported=structuredClone(input);unsupported.artifacts[0]!.findings[0]!.evidence=[];
    assert.throws(()=>enter(set.dir,unsupported),/requires evidence/);
    const missing=structuredClone(input);missing.artifacts[0]!.findings.pop();
    assert.throws(()=>enter(set.dir,missing),/must be answered once/);
    const stale=structuredClone(input);stale.bundleHash='wrong';
    assert.throws(()=>enter(set.dir,stale),/identity differs/);
    enter(set.dir,input);
    const duplicate={...structuredClone(input),sessionId:randomUUID()};
    assert.throws(()=>enter(set.dir,duplicate),/already exist/);
    const imagePath=join(p.directory,p.manifest.evidence.find(e=>e.kind==='screenshot')!.path);
    chmodSync(imagePath,0o600);writeFileSync(imagePath,Buffer.from('fake visual'));
    assert.throws(()=>reviewSummary(set.dir,set.run),/packet evidence changed/);
  } finally { set.close(); }
});
test('a release-only lead does not need a visual vote; both blocked and grade changes stay explicit',()=>{
  const set=setup();
  try {
    set.run.attempts[1]!.grade!.releaseReady=false;
    set.run.attempts[2]!.grade!.releaseReady=false;
    set.run.attempts[3]!.grade!.releaseReady=false;
    const p=packet(set);
    const summary=reviewSummary(set.dir,set.run);
    assert.equal(summary.pairs[0]!.verdict,'shipment');
    assert.equal(summary.pairs[0]!.winner,'nano-test');
    assert.equal(summary.pairs[1]!.verdict,'both-blocked');
    assert.equal(summary.lead,undefined);
    set.run.attempts[0]!.grade!.releaseReady=false;
    assert.throws(()=>reviewSummary(set.dir,set.run),/different artifact grade/);
    const next=packet(set);
    assert.notEqual(next.packetId,p.packetId);
    assert.equal(readdirSync(join(set.dir,'review-packets')).length,2);
    assert.equal(reviewSummary(set.dir,set.run).pairs[0]!.verdict,'both-blocked');
  } finally { set.close(); }
});
