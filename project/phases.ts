import { performance } from 'node:perf_hooks';
import type { Phase, ProjectStats, ProjectStage, StageStatus } from './types.ts';

export const PROJECT_DEADLINES = [30 * 60_000, 50 * 60_000, 60 * 60_000] as const;

export type PhaseReply = { status: 'finished' | 'checkpoint' | 'context-exhausted' | 'not-run'; error?: string };

export interface PhaseDriver {
  prompt(phase: Phase, message: string, signal: AbortSignal, deadline: number): Promise<PhaseReply>;
  reset(reason: string): void;
  settle(phase: Phase): Promise<void>;
  stats(): ProjectStats;
}

export class ProjectCleanupError extends Error {}

export function withDeadline<T>(work: Promise<T>, ms: number, error: Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(error), ms); })])
    .finally(() => clearTimeout(timer!));
}

export async function runPhases(options: {
  driver: PhaseDriver;
  prompt: (phase: Phase) => string;
  snapshot: (phase: Phase, status: StageStatus, elapsedMs: number, cumulativeMs: number, error?: string, cleanupFailed?: boolean) => ProjectStage;
  signal: AbortSignal;
  deadlines?: readonly number[];
  notify?: (phase: Phase, message: string) => void;
}): Promise<ProjectStage[]> {
  const { driver, signal } = options;
  const deadlines = options.deadlines ?? PROJECT_DEADLINES;
  const stages: ProjectStage[] = [];
  const revealed: string[] = [];
  let cumulative = 0, resumeFromFiles = false;
  const resume = () => `Continue the same project using the existing files. The user has made these requests, in this order:\n\n${revealed.join('\n\n---\n\n')}\n\nContinue the current phase. No extra time has been added.`;
  for (const phase of [1, 2, 3] as const) {
    if (signal.aborted) break;
    const allowance = Math.max(0, deadlines[phase - 1]! - cumulative);
    revealed.push(options.prompt(phase));
    let message = resumeFromFiles ? resume() : revealed.at(-1)!;
    resumeFromFiles = false;
    const start = performance.now(), deadline = start + allowance;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const aborted = new Promise<undefined>(resolve => {
      if (controller.signal.aborted) resolve(undefined);
      else controller.signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    const timer = setTimeout(cancel, allowance);
    let stoppedAt: number | undefined;
    let status: StageStatus = 'timeout', error: string | undefined, cleanupFailed = false;
    try {
      options.notify?.(phase, 'started');
      while (!controller.signal.aborted && performance.now() < deadline) {
        // The abort race never allows the next writable phase to open until the old call has settled.
        const work = driver.prompt(phase, message, controller.signal, deadline);
        const reply = await Promise.race([work, aborted]);
        if (!reply || controller.signal.aborted || performance.now() >= deadline) {
          cancel();
          stoppedAt = performance.now();
          await withDeadline(work.catch(() => undefined), 10_000, new ProjectCleanupError('Agent did not stop after phase deadline.'));
          break;
        }
        if (reply.status === 'finished' || reply.status === 'not-run') {
          status = reply.status;
          error = reply.error;
          break;
        }
        const reason = reply.error ?? reply.status;
        options.notify?.(phase, `new context: ${reason}`);
        await withDeadline(driver.settle(phase), Math.max(1, Math.min(10_000, deadline - performance.now())), new ProjectCleanupError('Checkpoint cleanup did not settle.'));
        driver.reset(reason);
        message = resume();
        status = reply.status === 'context-exhausted' ? 'context-exhausted' : 'timeout';
      }
    } catch (e) {
      if(e instanceof ProjectCleanupError) cleanupFailed=true;
      status = 'not-run';
      error = e instanceof Error ? e.message : String(e);
    } finally {
      stoppedAt ??= performance.now();
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      cancel();
    }
    // Snapshot/cleanup time is outside candidate time. A timed out phase uses its whole allowance.
    const interrupted = status !== 'finished' && status !== 'not-run';
    const elapsed = Math.min(allowance, stoppedAt! - start);
    cumulative += elapsed;
    if (signal.aborted) status = 'cancelled';
    else if (interrupted && elapsed >= allowance - 1 && status !== 'context-exhausted') status = 'timeout';
    try { await withDeadline(driver.settle(phase), Math.max(1, 10_000 - (performance.now() - stoppedAt!)), new ProjectCleanupError('Phase cleanup did not settle.')); }
    catch (e) {
      cleanupFailed=true;
      status = 'not-run';
      error = e instanceof Error ? e.message : String(e);
    }
    if ((status === 'timeout' || status === 'context-exhausted') && !signal.aborted && phase < 3) {
      driver.reset(`phase ${phase} ${status}`);
      // A partial assistant turn may have no valid continuation. Resume from files in the next phase.
      resumeFromFiles = true;
    }
    stages.push(options.snapshot(phase, status, elapsed, cumulative, error, cleanupFailed));
    options.notify?.(phase, status);
    if (status === 'cancelled' || status === 'not-run') break;
  }
  return stages;
}
