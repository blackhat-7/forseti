import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { atomicJson, clean, files, hash, inside, localDir, MAX_ENTRIES, MAX_SUITE_BYTES } from '../src/files.ts';
import { claim } from '../src/locks.ts';
import { manifest, projectRunDir } from './store.ts';
export { listProjectRuns, readProjectRun, projectRunDir } from './store.ts';
import { LOCAL, listLocalModels } from '../src/local.ts';
import type { Config, ModelConfig } from '../src/types.ts';
import { projectId, projectTitle, variantIds, fixture, phasePrompt, gradeProject, controls } from '../suites/project/festival/suite.ts';
import { projectAgent } from './agent.ts';
import { PROJECT_DEADLINES, runPhases, withDeadline } from './phases.ts';
import { ProjectWorkspace } from './workspace.ts';
import { emptyStats, type Phase, type ProjectAttempt, type ProjectGrade, type ProjectJob, type ProjectRun, type ProjectSnapshot, type ProjectStage } from './types.ts';

const CONTEXT = 262144;
const RUNS = 'project-runs';
const CONTROL_RECEIPT = '.state/project-controls.json';
type Variant = typeof variantIds[number];

function variant(value: string): Variant {
  if (!(variantIds as readonly string[]).includes(value)) throw new Error(`Unknown project variant: ${value}`);
  return value as Variant;
}
function runId(prefix = 'project'): string {
  return `${prefix}-${new Date().toISOString().toLowerCase().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
}

export function projectIdentity(root: string) {
  const code = files(inside(root, 'project'), MAX_ENTRIES, MAX_SUITE_BYTES);
  const suite = files(inside(root, 'suites/project/festival'), MAX_ENTRIES, MAX_SUITE_BYTES);
  const shared = Object.fromEntries(['src/files.ts','src/auth.ts','src/local.ts','src/adapter.ts','src/locks.ts','package-lock.json']
    .map(path => [path, readFileSync(inside(root,path),'utf8')]));
  const briefs = Object.fromEntries(variantIds.map(v => [v, { files: fixture(v), prompts: ([1,2,3] as const).map(p => phasePrompt(v,p)) }]));
  const submitCode = Object.fromEntries(Object.entries(code).filter(([path]) => /^(agent|browser|phases|runner|workspace|store|types)(?:[.-]|$)/.test(path)));
  const gradeCode = Object.fromEntries(Object.entries(code).filter(([path]) => /^(browser|review|report|types)(?:[.-]|$)/.test(path)));
  return {
    submissionFingerprint: hash({ code: submitCode, shared, briefs, deadlines: PROJECT_DEADLINES, context: CONTEXT, effort: 'high' }),
    gradingFingerprint: hash({ code: gradeCode, shared: { files: shared['src/files.ts'], lock: shared['package-lock.json'] }, suite }),
    source: { code, suite, shared, briefs },
  };
}


function saveSnapshot(runDir: string, attempt: ProjectAttempt, phase: Phase, snapshot: Record<string,string>,
                      status: ProjectStage['status'], elapsedMs: number, cumulativeMs: number, stats = emptyStats(), error?: string, cleanupFailed?: boolean): ProjectStage {
  const file = `attempts/${attempt.id}/phase-${phase}.json`;
  atomicJson(runDir,file,snapshot);
  const stage: ProjectStage = { phase, status, elapsedMs, cumulativeMs, snapshot:file, snapshotHash:hash(snapshot), stats, ...(error ? {error} : {}), ...(cleanupFailed ? {cleanupFailed:true}: {}) };
  attempt.stages.push(stage);
  attempt.stats = stats;
  return stage;
}

export function loadSnapshots(runDir: string, attempt: ProjectAttempt): ProjectSnapshot[] {
  return attempt.stages.map(stage => {
    const files: Record<string,string> = JSON.parse(readFileSync(inside(runDir,stage.snapshot),'utf8'));
    if (hash(files) !== stage.snapshotHash) throw new Error(`Snapshot hash changed: ${attempt.id} phase ${stage.phase}.`);
    return { phase: stage.phase, files };
  });
}
function normalizeGrade(runDir: string, outDir: string, grade: ProjectGrade): ProjectGrade {
  return { ...grade, screenshots: grade.screenshots.map(shot => {
    const path = isAbsolute(shot.path) ? shot.path : resolve(outDir,shot.path);
    return { ...shot, path:relative(runDir,inside(runDir,path)) };
  }) };
}
async function evaluate(runDir: string, attempt: ProjectAttempt, label = 'grade'): Promise<ProjectGrade> {
  const outDir = localDir(runDir,`attempts/${attempt.id}/${label}`);
  return normalizeGrade(runDir,outDir,await gradeProject(loadSnapshots(runDir,attempt),variant(attempt.variant),outDir));
}

function newRun(id: string, kind: ProjectRun['kind'], identity: ReturnType<typeof projectIdentity>,
                models: ProjectRun['models'], planned: ProjectJob[]): ProjectRun {
  return { schema:1, id, ownerPid:process.pid, kind, projectId, title:projectTitle, created:new Date().toISOString(),status:'running',
    submissionFingerprint:identity.submissionFingerprint, gradingFingerprint:identity.gradingFingerprint,
    protocol:{deadlinesMs:[...PROJECT_DEADLINES],context:CONTEXT,effort:'high'}, models,planned,attempts:[] };
}

export async function runProjectControls(root: string, notify: (line: string)=>void = console.log): Promise<ProjectRun> {
  const identity = projectIdentity(root), id = runId('controls'), runDir = localDir(root,`${RUNS}/${id}`);
  const plans = variantIds.flatMap(v => Object.keys(controls(v)).map(name => ({modelId:name,variant:v})));
  const models = [...new Set(plans.map(p=>p.modelId))].map(name=>({id:name,label:name,model:name,thinking:'high' as const}));
  const run = newRun(id,'control',identity,models,plans);
  const save = () => atomicJson(runDir,'run.json',run);
  atomicJson(runDir,'source.json',identity.source); save();
  try {
    // Controls use independent software-rendered browser profiles and are cheap to overlap.
    for (let start=0; start<plans.length; start+=3) {
      const batch=plans.slice(start,start+3).map((job,i):ProjectAttempt=>({
        id:String(start+i+1).padStart(3,'0'),...job,status:'running',stages:[],stats:emptyStats(),
      }));
      run.attempts.push(...batch);save();
      const results=await Promise.allSettled(batch.map(async attempt=>{
        notify(`Control ${attempt.modelId} variant ${attempt.variant}`);
        for (const snap of controls(variant(attempt.variant))[attempt.modelId]!) saveSnapshot(runDir,attempt,snap.phase,snap.files,'finished',0,0);
        attempt.grade=await evaluate(runDir,attempt);
        attempt.status='completed';save();
        notify(`${attempt.modelId} ${attempt.variant}: ${attempt.grade.groups.filter(g=>g.phase===3&&g.passed).length} final groups, release-ready=${attempt.grade.releaseReady}`);
      }));
      for (const [i,result] of results.entries()) if(result.status==='rejected') {
        batch[i]!.status='not-run';batch[i]!.error=clean(String(result.reason));save();
      }
      if (results.some(r=>r.status==='rejected')) throw new Error('A project control failed to execute.');
    }
    const broken=run.attempts.filter(a=>(['reference','alternate','plain','overcomplicated'].includes(a.modelId))!==a.grade?.releaseReady);
    run.status=broken.length?'not-run':'completed';run.finished=new Date().toISOString();save();
    if(broken.length) throw new Error(`Project controls failed: ${broken.map(a=>`${a.modelId}/${a.variant}`).join(', ')}. Saved ${id}.`);
    atomicJson(root,CONTROL_RECEIPT,{id,submissionFingerprint:run.submissionFingerprint,gradingFingerprint:run.gradingFingerprint});
    return run;
  } catch(e) { run.status='not-run';run.finished=new Date().toISOString();save();throw e; }
}

export function makeProjectJobs(ids: string[], chosenVariants: readonly string[] = variantIds): ProjectJob[] {
  if (ids.length < 1 || ids.length > 2 || new Set(ids).size !== ids.length) throw new Error('Select one or two distinct local models.');
  const variants = chosenVariants.map(variant);
  if (!variants.length || new Set(variants).size !== variants.length) throw new Error('Select distinct variants.');
  return variants.flatMap((v,i) => (i % 2 ? [...ids].reverse() : ids).map(modelId=>({modelId,variant:v})));
}

/** Only the trusted workstation driver may activate an already approved profile. */
export type ProjectActivation = {
  original: string;
  activate: (model: ModelConfig, job: ProjectJob) => Promise<Record<string, unknown>>;
  verifyIdle: (model: ModelConfig) => Promise<void>;
  restore: () => Promise<void>;
};

async function verifyServerIdle(url: string): Promise<void> {
  const deadline=performance.now()+7500;
  do {
    const response=await fetch(`${url}/slots`,{signal:AbortSignal.timeout(1500)});
    if(!response.ok) throw new Error('The local server lacks an idle-status endpoint. Use the trusted local driver for this engine.');
    const slots=await response.json() as {is_processing?:boolean}[];
    if(Array.isArray(slots)&&slots.length&&slots.every(s=>s.is_processing===false)) return;
    await new Promise(resolve=>setTimeout(resolve,350));
  } while(performance.now()<deadline);
  throw new Error('Local inference did not become idle.');
}

export async function runProjectExperiment(options: {
  root: string; config: Config; jobs: ProjectJob[]; activation?: ProjectActivation;
  signal: AbortSignal; notify?: (line: string)=>void; reviewers?: ProjectRun['reviewers'];
}): Promise<ProjectRun> {
  const { root, config, jobs, activation, signal } = options, notify = options.notify ?? console.log;
  const selected = [...new Set(jobs.map(j=>j.modelId))].map(id=>{
    const m = config.models.find(x=>x.id===id);
    if (!m || m.provider!==LOCAL || m.auth!=='none' || m.command) throw new Error(`Project candidate must be a keyless local model: ${id}`);
    return {...m,thinking:'high' as const};
  });
  if (!jobs.length || selected.length > 2 || new Set(jobs.map(j=>`${j.modelId}/${j.variant}`)).size !== jobs.length) throw new Error('Invalid project schedule.');
  jobs.forEach(j=>variant(j.variant));
  if (selected.length > 1 && !activation) throw new Error('One local server is configured. A trusted activation driver is required to switch models between attempts.');
  const identity = projectIdentity(root);
  let receipt: {submissionFingerprint:string;gradingFingerprint:string} | undefined;
  try { receipt=JSON.parse(readFileSync(inside(root,CONTROL_RECEIPT),'utf8')); } catch { /* no validated controls */ }
  if (receipt?.submissionFingerprint!==identity.submissionFingerprint || receipt?.gradingFingerprint!==identity.gradingFingerprint)
    throw new Error('Run the project controls against the current project protocol first.');
  const id=runId(), runDir=localDir(root,`${RUNS}/${id}`), locks=claim(root,selected,id,'project');
  const run=newRun(id,'project',identity,selected.map(m=>({id:m.id,label:m.label,model:m.model,thinking:'high'})),jobs);
  if (activation) run.restore={original:activation.original};
  if (options.reviewers) run.reviewers=options.reviewers;
  const save=()=>atomicJson(runDir,'run.json',run);
  let switched=false;
  let unsafeCleanup=false;
  try {
    atomicJson(runDir,'source.json',identity.source); save();
    for (const job of jobs) {
      if (signal.aborted) break;
      const model=selected.find(m=>m.id===job.modelId)!;
      const attempt: ProjectAttempt={id:String(run.attempts.length+1).padStart(3,'0'),...job,status:'running',stages:[],stats:emptyStats()};
      run.attempts.push(attempt); save();
      try {
        if (activation) {
          switched=true;
          run.restore!.current=model.id; save();
          attempt.engine=await activation.activate(model,job);
          if(attempt.engine.coldStart!==true || attempt.engine.contextShift!==false || !attempt.engine.checkpoint || !attempt.engine.backend)
            throw new Error('The activation driver must verify cold startup, unshifted native context, checkpoint and backend.');
        } else attempt.engine={activation:'current local server',coldStart:false};
        const served=await listLocalModels(config.local.url);
        const entry=served.find(m=>m.id===model.model);
        if (!entry || entry.contextWindow!==CONTEXT) throw new Error(`Expected ${model.model} at context ${CONTEXT}; server reported ${served.map(m=>`${m.id}/${m.contextWindow}`).join(', ')}.`);
        attempt.engine={...attempt.engine,served:entry.id,context:entry.contextWindow,reasoning:'high'};
        save();
        const attemptDir=localDir(runDir,`attempts/${attempt.id}`), workspace=new ProjectWorkspace(attemptDir,fixture(variant(job.variant)));
        let lastSaved=0;
        let driver: ReturnType<typeof projectAgent>;
        driver=projectAgent({model,url:config.local.url,context:CONTEXT,workspace,attemptDir,
          notify:(phase,message)=>{
            attempt.currentPhase=phase; attempt.activity=message;
            if (performance.now()-lastSaved>2000) { attempt.stats=driver.stats(); save();lastSaved=performance.now(); }
            notify(`[${attempt.id}/${jobs.length}] ${model.model} variant ${job.variant} phase ${phase} · ${message}`);
          }, verifyIdle:activation ? ()=>activation.verifyIdle(model) : ()=>verifyServerIdle(config.local.url)});
        try {
          const stages=await runPhases({driver,prompt:p=>phasePrompt(variant(job.variant),p),signal,
            snapshot:(phase,status,elapsed,cumulative,error,cleanupFailed)=>{
              const stage=saveSnapshot(runDir,attempt,phase,workspace.snapshot(),status,elapsed,cumulative,driver.stats(),error,cleanupFailed); save(); return stage;
            },
            notify:(phase,message)=>{attempt.currentPhase=phase;attempt.activity=message;notify(`[${attempt.id}/${jobs.length}] ${model.model} variant ${job.variant} phase ${phase} · ${message}`);save();},
          });
          attempt.status=signal.aborted?'cancelled':stages.length===3&&stages.every(s=>s.status!=='not-run'&&s.status!=='cancelled')?'completed':'not-run';
          attempt.stats=driver.stats();
          if (stages.some(s=>s.cleanupFailed)) unsafeCleanup=true;
          if (attempt.status==='not-run') attempt.error=stages.at(-1)?.error ?? 'Candidate phase did not finish because of infrastructure.';
        } finally {
          try { await withDeadline(driver.close(),10_000,new Error('Project agent did not close.')); }
          catch(e) {unsafeCleanup=true;throw e;}
        }
        if (attempt.status==='completed') {
          attempt.activity='grading committed snapshots'; save();
          try {
            attempt.grade=await evaluate(runDir,attempt);
            notify(`${model.model}/${job.variant}: release-ready=${attempt.grade.releaseReady}`);
          } catch(e) {
            attempt.error=`Grading failed; saved snapshots can be regraded: ${clean(String(e)).slice(0,1800)}`;
            notify(attempt.error);
          }
        }
      } catch(e) {
        attempt.status=signal.aborted?'cancelled':'not-run';
        attempt.error=clean(e instanceof Error?e.message:String(e)).slice(0,2000);
        notify(`Attempt ${attempt.id} ${attempt.status}: ${attempt.error}`);
      }
      delete attempt.activity;delete attempt.currentPhase;save();
      // A technical failure stops subsequent candidates until the operator diagnoses it.
      if (attempt.status!=='completed' || !attempt.grade) break;
    }
    run.status=signal.aborted?'cancelled':run.attempts.length===jobs.length&&run.attempts.every(a=>a.status==='completed'&&a.grade)?'completed':'not-run';
  } finally {
    if (activation && switched) {
      try { await activation.restore();run.restore!.restored=true;delete run.restore!.current; }
      catch(e) { run.restore!.restored=false;run.restore!.error=clean(String(e));run.status='not-run';unsafeCleanup=true;notify(`Restore failed: ${run.restore!.error}`); }
    }
    run.finished=new Date().toISOString();
    try { save(); } finally {
      if (!unsafeCleanup) for (const lock of locks) rmSync(lock,{force:true});
      else notify('GPU locks retained pending verified local-server and worker recovery.');
    }
  }
  return run;
}

export async function regradeProject(root: string,id: string): Promise<string> {
  const run=manifest(root,id),runDir=projectRunDir(root,id),identity=projectIdentity(root);
  if (run.submissionFingerprint!==identity.submissionFingerprint) throw new Error('The current project execution contract differs from this run.');
  const label=`regrade-${identity.gradingFingerprint.slice(0,12)}-${randomUUID().slice(0,8)}`;
  const grades:Record<string,ProjectGrade>={};
  for (const attempt of run.attempts) if (attempt.status==='completed') grades[attempt.id]=await evaluate(runDir,attempt,label);
  atomicJson(runDir,`${label}.json`,{gradingFingerprint:identity.gradingFingerprint,grades});
  atomicJson(runDir,'regrade-current.json',{file:`${label}.json`});
  return join(runDir,`${label}.json`);
}
