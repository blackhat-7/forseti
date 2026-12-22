import { closeSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inside, localDir } from './files.ts';
import { LOCAL } from './local.ts';
import type { ModelConfig } from './types.ts';

export type RunKind = 'task' | 'interview' | 'project';

const LOCKS = '.state/locks';
/** A wrapped Claude Code model (claude-local) runs on the same local GPU as a local model. */
export const onGpu = (m: ModelConfig) => m.provider === LOCAL || !!m.command;
/**
 * Runs may overlap when they share nothing: a run locks each of its models, so two runs never
 * plan the same missing try, and the local GPU, so two runs never slow each other's local tries
 * into their time limits. A lock is created exclusively, so two runs starting at once cannot both
 * win it. A lock left by a crash stays until someone checks its PID, as before.
 */
export function claim(root: string, models: ModelConfig[], runId: string, kind: RunKind = 'task'): string[] {
  const dir = localDir(root, LOCKS), held: string[] = [];
  for (const name of [...models.map(m => m.id), ...(models.some(onGpu) ? ['local-gpu'] : [])]) {
    const path = inside(dir, `${name}.lock`);
    let fd: number;
    try { fd = openSync(path, 'wx', 0o600); }
    catch {
      for (const p of held) rmSync(p, { force: true });
      let holder: { pid?: number; runId?: string } = {};
      try { holder = JSON.parse(readFileSync(path, 'utf8')); } catch { /* Unreadable: reported as stale below. */ }
      let alive = false;
      try { process.kill(holder.pid!, 0); alive = true; } catch { /* Not running. */ }
      throw new Error(alive
        ? `${name === 'local-gpu' ? 'The local GPU' : name} is in run ${holder.runId} (PID ${holder.pid}). Leave it out of this run, or wait for that one.`
        : `Stale lock ${LOCKS}/${name}.lock (PID ${holder.pid ?? 'unknown'} is not running). If that run crashed, check the PID, then remove that local file.`);
    }
    writeFileSync(fd, JSON.stringify({ pid: process.pid, runId, kind }));
    closeSync(fd);
    held.push(path);
  }
  return held;
}
/** Each run whose process is still alive, by id, with its PID. Anything else claiming to be running was interrupted. */
export function activeRuns(root: string, kind: RunKind = 'task'): Map<string, number> {
  const runs = new Map<string, number>();
  let dir: string, names: string[];
  // The TUI polls this; a workspace that just moved or vanished has no live runs.
  try { dir = inside(root, LOCKS); names = readdirSync(dir); } catch { return runs; }
  for (const file of names) {
    try {
      const { pid, runId, kind: ownerKind = 'task' } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      if (ownerKind !== kind) continue;
      process.kill(pid, 0);
      runs.set(runId, pid);
    } catch { /* Stale, or caught mid-write. */ }
  }
  return runs;
}
