import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMaturityReview, importMaturityReview, MATURITY_DIMENSIONS, renderMaturityReport, type MaturityReviewInput } from '../project/maturity.ts';
import { makeReviewPacket, reviewSummary, type ReviewerIdentity } from '../project/review.ts';
import { emptyStats, type ProjectRun } from '../project/types.ts';

const reviewers: ReviewerIdentity[] = [
  { id: 'one', model: 'Codex test', version: '1', family: 'OpenAI' },
  { id: 'two', model: 'Codex test', version: '1', family: 'OpenAI' },
];
function png(width: number, height: number) {
  function chunk(name: string, body: Buffer) {
    const type = Buffer.from(name);
    let crc = -1;
    for (const byte of Buffer.concat([type, body])) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    checksum.writeUInt32BE((crc ^ -1) >>> 0);
    return Buffer.concat([size, type, body, checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk('IEND', Buffer.alloc(0))]);
}
const desktop = png(1440, 900), phone = png(390, 844);
const finalStates = ['planner-desktop', 'planner-phone', 'published-desktop', 'conflict-desktop', 'repair-desktop', 'contingency-desktop', 'conflict-phone', 'contingency-phone'];
function setup(failedCore = false) {
  mkdirSync('.tmp', { recursive: true });
  const dir = mkdtempSync(join(process.cwd(), '.tmp/maturity-test-'));
  const models: ProjectRun['models'] = [
    {id: 'local-first', label: 'First local model', model: 'local-first', thinking: 'high'},
    {id: 'local-second', label: 'Second local model', model: 'local-second', thinking: 'high'},
  ];
  const run: ProjectRun = {
    schema: 1, id: 'project-run', projectId: 'festival', title: 'Planner', created: '2026-01-01', status: 'completed',
    submissionFingerprint: 'test-submission', gradingFingerprint: 'test-grade',
    protocol: {deadlinesMs: [100,200,300],context:262144,effort:'high'},
    reviewers, models, planned: models.map(m => ({modelId:m.id,variant:'a'})), attempts: [],
  };
  for (const [i, model] of models.entries()) {
    const id = String(i + 1), root = join(dir, id);
    mkdirSync(root);
    const events: string[] = [];
    const stages = ([1, 2, 3] as const).map(phase => {
      const snapshot = id + '/phase-' + phase + '.json';
      const body = JSON.stringify({'index.html': `<main>Phase ${phase}</main>\n<script>render();</script>\n`});
      writeFileSync(join(dir, snapshot), body);
      events.push(JSON.stringify({seq:phase,phase,type:'tool',data:{name:'browser',args:{kind:'click'},output:'Observed response'}}));
      return {phase,status:'finished' as const,elapsedMs:100,cumulativeMs:phase * 100,snapshot,snapshotHash:createHash('sha256').update(body).digest('hex'),stats:emptyStats()};
    });
    mkdirSync(join(dir, 'attempts', id), {recursive:true});
    writeFileSync(join(dir, 'attempts', id, 'events.jsonl'), events.join('\n') + '\n');
    const screenshots = finalStates.map(state => {
      const path = id + '/' + state + '.png', viewport = state.endsWith('phone') ? 'phone' : 'desktop';
      writeFileSync(join(dir,path), viewport === 'phone' ? phone : desktop);
      return {id:'p3-' + state,phase:3 as const,viewport,path,description:'Observed final workflow'};
    });
    const pass = !failedCore;
    run.attempts.push({id,modelId:model.id,variant:'a',status:'completed',stages,stats:emptyStats(),grade:{
      releaseReady:pass,blocked:[],screenshots,groups:[
        {id:'initial',label:'Initial workflow',phase:1,passed:true,critical:true,checks:[{id:'initial-check',label:'Initial action',passed:true,evidence:'Observed output'}]},
        {id:'final',label:'Final workflow',phase:3,passed:pass,critical:true,checks:[{id:'final-check',label:'Final action',passed:pass,evidence:'Observed output'}]},
      ],
    }});
  }
  writeFileSync(join(dir,'run.json'), JSON.stringify(run));
  const original = makeReviewPacket(dir, run, () => ['First phase', 'Changed goals', 'Final delivery']);
  const maturity = createMaturityReview(dir, run);
  return {dir,run,original,maturity,close:() => rmSync(dir,{recursive:true,force:true})};
}
type Fixture = ReturnType<typeof setup>;
function submission(set: Fixture, mode: 'visual' | 'engineering', reviewerIndex = 0, level: 0|1|2|3|4|null = 3): MaturityReviewInput {
  const manifest = set.maturity.manifest, reviewer = manifest.reviewers[reviewerIndex]!;
  const assigned = manifest.assignments.find(a => a.reviewerId === reviewer.id && a.mode === mode)!;
  const viewed = mode === 'visual' ? set.original.manifest.evidence.filter(e => e.kind === 'screenshot' && assigned.order.includes(e.artifact)).map(e => e.id) : [];
  return {
    schema:1,maturityId:manifest.maturityId,sourcePacketId:manifest.sourcePacketId,sourceBundleHash:manifest.sourceBundleHash,rubricHash:manifest.rubricHash,
    reviewer,sessionId:randomUUID(),pairId:assigned.pairId,mode,order:assigned.order,viewed,blindnessCompromised:false,
    artifacts:assigned.order.map(artifact => {
      const evidence = set.original.manifest.evidence.filter(e => e.artifact === artifact);
      const refs = mode === 'visual'
        ? evidence.filter(e => e.kind === 'screenshot').map(e => ({id:e.id}))
        : evidence.filter(e => ['source','event','check','change'].includes(e.kind)).map(e => ({id:e.id,lines:[1,Math.min(e.lines!, 3)] as [number,number]}));
      return {artifact,findings:MATURITY_DIMENSIONS[mode].map(dimension => ({dimension,level,reason:'Observed representative core behavior and user outcomes.',evidence:level === null ? [] : refs}))};
    }),
  };
}
function enter(set: Fixture, input: MaturityReviewInput) {
  const path = join(set.dir,'input-' + randomUUID() + '.json');
  writeFileSync(path, JSON.stringify(input));
  return importMaturityReview(set.dir,path);
}
test('maturity packets stay separate, blind, use opposite orders, and remain linked to original evidence', () => {
  const set = setup();
  try {
    const before = readFileSync(join(set.original.directory,'manifest.json'),'utf8');
    const data = readFileSync(join(set.maturity.directory,'manifest.json'),'utf8');
    assert.doesNotMatch(data,/First local model|Second local model|local-first|local-second|elapsedMs/);
    for (const mode of ['visual','engineering'] as const) {
      const assignments = set.maturity.manifest.assignments.filter(a => a.mode === mode);
      assert.deepEqual(assignments[0]!.order,[...assignments[1]!.order].reverse());
    }
    assert.equal(createMaturityReview(set.dir,set.run).maturityId,set.maturity.maturityId);
    for (const mode of ['visual','engineering'] as const) for (let i = 0; i < 2; i++) {
      const input = submission(set,mode,i,i === 0 ? 2 : 4);
      if (mode === 'visual' && i === 1) {
        input.artifacts[0]!.findings.find(f => f.dimension === 'usability')!.level = 2;
        input.artifacts[1]!.findings.find(f => f.dimension === 'usability')!.level = 3;
        input.artifacts[0]!.findings.find(f => f.dimension === 'productInsight')!.level = null;
      }
      enter(set,input);
    }
    const report = renderMaturityReport(set.dir,set.run);
    assert.match(report,/First local model \| Visual craft \| 3.00 \| 2\/2 \| 0 \/ 0 \/ 1 \/ 0 \/ 1/);
    assert.match(report,/Second local model \| Human code quality \| 3.00 \| 2\/2/);
    assert.match(report,/Independent assignments received: 4\/4/);
    assert.match(report,/Visual craft \| 2\/2 \| 0 \| 0 \| 2 \|/);
    assert.match(report,/Usability \| 2\/2 \| 1 \| 2 \| 0 \|/);
    assert.match(report,/Product insight \| 1\/2 \| 0 \| 0 \| 1 \|/);
    assert.match(report,/\| a \| [12] \| Visual craft \| 2 \| 4 \|/);
    assert.equal(readFileSync(join(set.original.directory,'manifest.json'),'utf8'),before);
    assert.equal(reviewSummary(set.dir,set.run).packetId,set.original.packetId);
    assert.equal(reviewSummary(set.dir,set.run).preferenceEvidence.length,0);
  } finally { set.close(); }
});
test('historical maturity import and report use the saved source even after a later packet becomes current', () => {
  const set = setup();
  try {
    const next = makeReviewPacket(set.dir,set.run,() => ['New review brief']);
    assert.notEqual(next.packetId,set.original.packetId);
    const pointer = readFileSync(join(set.dir,'review-current.json'),'utf8');
    enter(set,submission(set,'visual',0,2));
    const report = renderMaturityReport(set.dir,set.run);
    assert.match(report,new RegExp(set.original.manifest.bundleHash));
    assert.match(report,/Independent assignments received: 1\/4/);
    assert.equal(readFileSync(join(set.dir,'review-current.json'),'utf8'),pointer);
    const snapshot = join(set.dir,set.run.attempts[0]!.stages[0]!.snapshot);
    writeFileSync(snapshot,JSON.stringify({'index.html':'changed source snapshot'}));
    assert.throws(() => renderMaturityReport(set.dir,set.run),/archived stage snapshot changed/);
  } finally { set.close(); }
});
test('ordinal ceilings require actual workflow and cross-stage outcome evidence', () => {
  const set = setup();
  try {
    const visual = submission(set,'visual',0,4);
    visual.artifacts[0]!.findings[0]!.evidence = visual.artifacts[0]!.findings[0]!.evidence.slice(0,1);
    assert.throws(() => enter(set,visual),/level 3|level 4/);
    const unviewed = submission(set,'visual',0,4);
    unviewed.viewed.pop();
    assert.throws(() => enter(set,unviewed),/actually viewed/);
    const engineering = submission(set,'engineering',0,4);
    const source = set.original.manifest.evidence.find(e => e.artifact === engineering.artifacts[0]!.artifact && e.kind === 'source')!;
    engineering.artifacts[0]!.findings[0]!.evidence = [{id:source.id,lines:[1,1]}];
    assert.throws(() => enter(set,engineering),/corroborating/);
    const missingEventLines = submission(set,'engineering',0,3);
    const event = set.original.manifest.evidence.find(e => e.artifact === missingEventLines.artifacts[0]!.artifact && e.kind === 'event')!;
    missingEventLines.artifacts[0]!.findings[0]!.evidence = [{id:event.id}];
    assert.throws(() => enter(set,missingEventLines),/event evidence requires a line range/);
    const weakHumanCode = submission(set,'engineering',0,3);
    const finding = weakHumanCode.artifacts[0]!.findings.find(f => f.dimension === 'humanCodeQuality')!;
    finding.evidence = finding.evidence.filter(c => {
      const entry = set.original.manifest.evidence.find(e => e.id === c.id)!;
      return entry.kind !== 'source' || entry.phase === 3;
    });
    assert.throws(() => enter(set,weakHumanCode),/distinct representative implementation/);
    const finalCode = finding.evidence.find(c => set.original.manifest.evidence.find(e => e.id === c.id)?.kind === 'source')!;
    finding.evidence.push({id:finalCode.id,lines:[1,2]});
    assert.throws(() => enter(set,weakHumanCode),/distinct representative implementation/);
  } finally { set.close(); }
  const failed = setup(true);
  try { assert.throws(() => enter(failed,submission(failed,'engineering',0,4)),/passing checks|critical product defect/); }
  finally { failed.close(); }
});
test('review provenance, missing observations and immutable evidence cannot silently turn into scores', () => {
  const set = setup();
  try {
    const visual = submission(set,'visual',0,2);
    const reversed = structuredClone(visual);
    reversed.order.reverse();
    assert.throws(() => enter(set,reversed),/assigned presentation order/);
    const foreign = structuredClone(visual);
    foreign.artifacts[0]!.findings[0]!.evidence = foreign.artifacts[1]!.findings[0]!.evidence;
    assert.throws(() => enter(set,foreign),/wrong-artifact/);
    const wrongRoster = structuredClone(visual);
    wrongRoster.reviewer.model = 'Unassigned reviewer';
    assert.throws(() => enter(set,wrongRoster),/identity not predeclared/);
    const stale = structuredClone(visual);
    stale.sourceBundleHash = 'different';
    assert.throws(() => enter(set,stale),/identity differs/);
    const compromised = structuredClone(visual);
    compromised.blindnessCompromised = true;
    assert.throws(() => enter(set,compromised),/must be unscored/);
    const unscored = submission(set,'visual',0,null);
    enter(set,unscored);
    const sameSession = submission(set,'visual',1,2);
    sameSession.sessionId = unscored.sessionId;
    assert.throws(() => enter(set,sameSession),/sessions must be distinct/);
    assert.throws(() => enter(set,visual),/assignment already exists/);
    assert.match(renderMaturityReport(set.dir,set.run),/First local model \| Visual craft \| — \| 0\/2/);
    const screenshot = set.original.manifest.evidence.find(e => e.kind === 'screenshot')!;
    const path = join(set.original.directory,screenshot.path);
    chmodSync(path,0o600);
    writeFileSync(path,'altered');
    assert.throws(() => renderMaturityReport(set.dir,set.run),/packet evidence changed/);
  } finally { set.close(); }
});
