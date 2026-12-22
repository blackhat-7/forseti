import { readFileSync, writeFileSync } from 'node:fs';
import { phasePrompt, variantIds } from '../suites/project/festival/suite.ts';
import { clean, inside } from '../src/files.ts';
import type { Config } from '../src/types.ts';
import { listProjectRuns, makeProjectJobs, projectRunDir, readProjectRun, regradeProject, runProjectControls, runProjectExperiment } from './runner.ts';
import { makeReviewPacket, importReview } from './review.ts';
import { renderProjectReport } from './report.ts';

export async function projectCommand(root: string, config: Config, args: string[], values: Record<string, string|boolean|undefined>): Promise<void> {
  const [action='list', id, path] = args;
  if (action==='list') {
    for (const run of listProjectRuns(root)) console.log(clean(`${run.id} · ${run.kind??'project'} · ${run.status} · ${run.attempts.filter(a=>a.status==='completed').length}/${run.planned.length} done · ${run.attempts.filter(a=>a.grade?.releaseReady).length} release-ready`));
    return;
  }
  if (action==='controls') {
    const run=await runProjectControls(root);
    console.log(`Control calibration saved ${run.id}.`);
    return;
  }
  if (action==='run') {
    if (typeof values.models!=='string') throw new Error('Select the loaded local model with --models ID.');
    const jobs=makeProjectJobs(values.models.split(','),typeof values.variant==='string'?values.variant.split(','):variantIds);
    const controller=new AbortController(), cancel=()=>controller.abort();
    process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
    try {
      const reviewers=typeof values.reviewers==='string'?JSON.parse(readFileSync(inside(root,values.reviewers),'utf8')):undefined;
      const run=await runProjectExperiment({root,config,jobs,reviewers,signal:controller.signal});
      const dir=projectRunDir(root,run.id);
      writeFileSync(inside(dir,'report.md'),renderProjectReport(dir,run),{mode:0o600});
      console.log(`Saved project-runs/${run.id}/report.md`);
      if(run.status==='cancelled')process.exitCode=130;else if(run.status!=='completed')process.exitCode=2;
    } finally {process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
    return;
  }
  if (!id) throw new Error('Select a project run ID.');
  const run=readProjectRun(root,id,typeof values.grade==='string'?values.grade:'latest'),dir=projectRunDir(root,id);
  if (action==='report') {
    const report=renderProjectReport(dir,run);
    writeFileSync(inside(dir,run.gradeVersion?`report-${run.gradeVersion}.md`:'report.md'),report,{mode:0o600});
    console.log(clean(report));return;
  }
  if (action==='regrade') { console.log(await regradeProject(root,id));return; }
  if (action==='packet') {
    const reviewers=typeof values.reviewers==='string'?JSON.parse(readFileSync(inside(root,values.reviewers),'utf8')):run.reviewers;
    const packet=makeReviewPacket(dir,run,v=>[1,2,3].map(p=>phasePrompt(v as typeof variantIds[number],p as 1|2|3)),{reviewers});
    console.log(`Blinded review packet: ${packet.directory}`);return;
  }
  if (action==='import-review') {
    if(!path)throw new Error('Provide a structured reviewer JSON path inside the project workspace.');
    const result=importReview(dir,inside(root,path));
    console.log(clean(`Imported review from ${result.reviewer.id}.`));return;
  }
  if (action==='maturity-packet'||action==='maturity-report'||action==='import-maturity') {
    const { createMaturityReview, importMaturityReview, renderMaturityReport }=await import('./maturity.ts');
    if(action==='maturity-packet') {
      const packet=createMaturityReview(dir,run);console.log(`Anchored maturity packet: ${packet.directory}`);return;
    }
    if(action==='import-maturity') {
      if(!path)throw new Error('Provide a structured maturity review JSON path inside the workspace.');
      importMaturityReview(dir,inside(root,path));console.log('Imported maturity review.');return;
    }
    const report=renderMaturityReport(dir,run);
    writeFileSync(inside(dir,'maturity-report.md'),report,{mode:0o600});console.log(clean(report));return;
  }
  throw new Error('Projects: list, controls, run --models ID [--variant a,b], report ID, packet ID, import-review ID PATH, regrade ID, maturity-packet ID, import-maturity ID PATH, maturity-report ID.');
}
