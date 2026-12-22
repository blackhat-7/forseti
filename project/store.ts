import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { inside } from '../src/files.ts';
import { activeRuns } from '../src/locks.ts';
import type { ProjectGrade, ProjectRun } from './types.ts';

const RUNS = 'project-runs';

export function projectRunDir(root: string, id: string): string {
  if (!/^[a-z0-9-]{1,100}$/.test(id)) throw new Error('Invalid project run ID.');
  return inside(root, `${RUNS}/${id}`);
}

export function manifest(root: string, id: string): ProjectRun {
  const run: ProjectRun = JSON.parse(readFileSync(inside(projectRunDir(root,id),'run.json'),'utf8'));
  if (run.schema !== 1 || run.id !== id || !Array.isArray(run.attempts)) throw new Error('Invalid project manifest.');
  return run;
}
export function readProjectRun(root: string, id: string, selectedGrade = 'latest'): ProjectRun {
  const run = manifest(root,id);
  const dir=projectRunDir(root,id);
  const marker=inside(dir,'regrade-current.json');
  if (selectedGrade!=='original' && (selectedGrade!=='latest'||existsSync(marker))) {
    const file=selectedGrade==='latest'?(JSON.parse(readFileSync(marker,'utf8')) as {file:string}).file:selectedGrade;
    if (!/^regrade-[a-f0-9]{12}-[a-f0-9]{8}\.json$/.test(file)) throw new Error('Invalid project regrade pointer.');
    run.gradeVersion=file.slice(0,-5);
    const overlay=JSON.parse(readFileSync(inside(dir,file),'utf8')) as {gradingFingerprint:string;grades:Record<string,ProjectGrade>};
    run.gradingFingerprint=overlay.gradingFingerprint;
    for(const attempt of run.attempts) if(overlay.grades[attempt.id]) attempt.grade=overlay.grades[attempt.id];
  }
  if (run.status==='running') {
    if(run.kind==='control'){
      try { if(!run.ownerPid)throw Error('No control owner');process.kill(run.ownerPid,0); } catch { run.status='interrupted'; }
    } else if(!activeRuns(root,'project').has(id))run.status='interrupted';
  }
  return run;
}
export function listProjectRuns(root: string): ProjectRun[] {
  const dir = inside(root,RUNS);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(id => /^[a-z0-9-]{1,100}$/.test(id) && existsSync(inside(dir,`${id}/run.json`)))
    .sort().reverse().flatMap(id => { try { return [readProjectRun(root,id)]; } catch { return []; } });
}
