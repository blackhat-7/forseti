import type { RunOptions, Task } from './types.ts';

const TIER_SECONDS = { basic: 120, standard: 300, hard: 600 };

/** Zero selects the time-based protocol. Positive turn limits identify legacy runs. */
export function taskBudget(options: RunOptions, task: Partial<Pick<Task, 'tier' | 'world' | 'turns' | 'timeout'>>): RunOptions {
  if (options.maxTurns > 0) {
    return { ...options, maxTurns: Math.max(options.maxTurns, task.turns ?? 0), timeout: Math.max(options.timeout, task.timeout ?? 0) };
  }
  return { ...options, timeout: options.timeout || (task.world ? 900 : TIER_SECONDS[task.tier ?? 'standard']) };
}

export function timeLabel(options: Pick<RunOptions, 'timeout'>): string {
  return options.timeout ? `${options.timeout}s` : '2/5/10/15m by task';
}
