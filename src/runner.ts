import { closeSync, existsSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { arch, platform, release } from 'node:os';
import { spawnSync } from 'node:child_process';
import { authInfo, catalogModels } from './auth.ts';
import { SYSTEM_PROMPT } from './adapter.ts';
import { claudeCodeArgs, claudeCodeBinary } from './claudecode.ts';
import { SCHEME, gradeClosure, gradingFingerprint, harnessFingerprint, taskFingerprint, taskGrading, trialClosure, canonical } from './fingerprint.ts';
export { gradeClosure } from './fingerprint.ts';
import { DEFAULT_OPTIONS, loadSuite, selectedModels, validateOptions } from './config.ts';
import { MAX_ENTRIES, MAX_SUITE_BYTES, atomicJson, files, hash, inside, localDir, put } from './files.ts';
import { makeJudgeCall, type JudgeCall } from './judge.ts';
import { listLocalModels, LOCAL, shortName } from './local.ts';
import { SANDBOX, checkSandbox, pythonExecutable } from './sandbox.ts';
import { FINISHED, STALL, conditionsKey, fitsBudget, gradedKey, gradingKey, modelKey, trialKey } from './report.ts';
import { applicableDimensions, gradeSubmission, loadGrader, rejectArtifacts, validateChecks } from './grade.ts';
import { laneOf, runTrial, type Job } from './trial.ts';
import type { Config, ModelConfig, Progress, Run, RunOptions, Task, Trial } from './types.ts';

export { applicableDimensions, blankTrial, laneOf, rejectArtifacts, taskBudget, validateChecks, type Agent } from './trial.ts';
/**
 * Every try of one round comes before any of the next, so a run cut short by a crash or quota still
 * covers every task once. Each round is shuffled, so no kind of task always meets the run's start or end.
 */
export function schedule(models: ModelConfig[], tasks: Task[], repeat: number, seed: number) {
  const jobs = [];
  let state = seed >>> 0;
  for (let r = 1; r <= repeat; r++) {
    const round = tasks.flatMap(task => models.map(model => ({ model, task, repetition: r })));
    for (let i = round.length - 1; i > 0; i--) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const j = Math.floor((state / 4294967296) * (i + 1));
      [round[i], round[j]] = [round[j]!, round[i]!];
    }
    jobs.push(...round);
  }
  return jobs;
}
/** Everything under src/ and the lockfile: saved with every run, so its fingerprint can be recomputed later. */
const harnessOf = (root: string) => ({ src: files(inside(root, 'src')), lock: readFileSync(inside(root, 'package-lock.json'), 'utf8') });
/** The try path as it executes, for tests and for anyone asking what a fingerprint covers. */
export function harnessFiles(root: string, closure = trialClosure): Record<string, string> {
  const src = files(inside(root, 'src'));
  return Object.fromEntries(closure(src).map(path => [path, canonical(path, src[path]!)]));
}
/** The current Claude Code release: it decides that lane's prompt and tools, so it is part of the model. */
function claudeVersion(): string {
  const binary = claudeCodeBinary();
  return /versions\/([\d.]+)/.exec(binary)?.[1] ?? spawnSync(binary, ['--version'], { encoding: 'utf8' }).stdout.trim().split(/\s/)[0] ?? '';
}
function taskEntry(t: Task, contents: Record<string, string>): Run['tasks'][number] {
  return { id: t.id, title: t.title, capabilities: t.capabilities, tier: t.tier, world: t.world, turns: t.turns, timeout: t.timeout, tools: t.tools, hash: taskFingerprint(t, contents), grading: taskGrading(t, contents) };
}
/**
 * The conditions a try would run under now, with these options: the code, every task in the suite
 * and this machine. A run looks up what is already on record by it, and the leaderboard keeps only
 * tries recorded under it.
 */
export function conditionsNow(root: string, config: Config, options: RunOptions, pythonVersion?: string): Pick<Run, 'options' | 'tasks' | 'harnessHash' | 'gradingHash' | 'environment' | 'judge'> {
  const { suite, contents } = loadSuite(root, config.suite);
  const version = pythonVersion ?? spawnSync(pythonExecutable(), ['-I', '-c', 'import platform; print(platform.python_version())'], { encoding: 'utf8' }).stdout.trim();
  return {
    options, ...(({ src, lock }) => ({ harnessHash: harnessFingerprint(src, lock), gradingHash: gradingFingerprint(src, lock) }))(harnessOf(root)), judge: config.judge.enabled ? config.judge : null,
    environment: { os: `${platform()} ${release()} ${arch()}`, python: pythonExecutable(), pythonVersion: version, proxyConfigured: String(Boolean(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY)) },
    tasks: suite.tasks.map(t => taskEntry(t, contents)),
  };
}
/**
 * Runs jobs in schedule order, at most `limit` at a time. Tries on the local server go one at a
 * time whatever the limit: two models sharing one GPU would slow each other into their time limits,
 * which would score the hardware, not the model. A limit of 1 is the plain sequential run.
 */
export async function inParallel<J>(jobs: J[], limit: number, serial: (job: J) => boolean, run: (job: J, index: number) => Promise<void>): Promise<void> {
  const left = jobs.map((job, index) => ({ job, index }));
  let serialBusy = false;
  const waiting: (() => void)[] = [];
  const worker = async (): Promise<void> => {
    for (;;) {
      const next = left.findIndex(x => !(serialBusy && serial(x.job)));
      if (next < 0) {
        if (!left.length) return;
        await new Promise<void>(resolve => waiting.push(resolve));
        continue;
      }
      const { job, index } = left.splice(next, 1)[0]!, alone = serial(job);
      if (alone) serialBusy = true;
      try { await run(job, index); }
      finally { if (alone) { serialBusy = false; for (const wake of waiting.splice(0)) wake(); } }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, limit) }, worker));
}
/**
 * The file llama-server actually loaded, from `/props`. Behind an alias such as `-a local` the
 * model name says nothing, so this is what tells two models apart. Other servers have no `/props`.
 */
async function loadedFile(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(`${url}/props`, { signal: AbortSignal.timeout(5000) });
    const path = response.ok ? ((await response.json()) as { model_path?: unknown }).model_path : undefined;
    return typeof path === 'string' && path ? shortName(path) : undefined;
  } catch { return undefined; }
}
export async function runBenchmark(root: string, config: Config, options: RunOptions, onProgress: (p: Progress) => void = () => {}, signal = new AbortController().signal, makeJudge: typeof makeJudgeCall = makeJudgeCall): Promise<Run> {
  validateOptions(options);
  const models = selectedModels(config, options.models);
  const { suite, dir, contents } = loadSuite(root, config.suite);
  if (options.tests?.some(id => !suite.tasks.some(t => t.id === id))) throw new Error('Unknown test selection');
  const tasks = suite.tasks.filter(t => options.tests ? options.tests.includes(t.id) : !config.disabledTests.includes(t.id) && !config.removedTests.includes(t.id));
  if (!tasks.length) throw new Error('Enable at least one test');
  const lanes = new Set(models.filter(m => m.provider !== 'control').map(laneOf));
  for (const model of models) {
    const auth = authInfo(model, config.local.url);
    if (auth.ready && ['metered', 'unknown'].includes(auth.billing) && !options.allowMetered) throw new Error(`${model.label}: ${auth.billing} billing. Review costs and rerun with --allow-metered to consent. No calls made.`);
    if (!['control', 'claude-code', LOCAL].includes(model.provider) && !catalogModels.getModel(model.provider, model.model)) throw new Error(`Unknown model ${model.provider}/${model.model}`);
  }
  // Resolved before any trial: a reviewer that cannot run must stop the run, not silently
  // degrade every design score to "not judged" after the quota has already been spent.
  const judge = config.judge.enabled ? config.judge : null;
  let judgeCall: JudgeCall | undefined;
  if (judge) {
    const auth = authInfo({ provider: judge.provider, auth: judge.auth });
    if (!auth.ready) throw new Error(`Reviewer ${judge.provider}/${judge.model}: ${auth.note}`);
    if (['metered', 'unknown'].includes(auth.billing) && !options.allowMetered) throw new Error(`Reviewer ${judge.provider}/${judge.model}: ${auth.billing} billing. Review costs and rerun with --allow-metered to consent. No calls made.`);
    judgeCall = makeJudge(judge, 900 * 1000, localDir(root, '.state/judge'));
  }
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const locks = claim(root, models, id);
  try {
    const pythonVersion = await checkSandbox(root);
    // A try graded by older rules is regraded, not rerun: its submission is still current.
    await regrade(root, config);
    // Read once per run: the local server's real context size, recorded below with the model.
    const contexts: Record<string, number> = models.some(m => m.provider === LOCAL)
      ? Object.fromEntries((await listLocalModels(config.local.url)).flatMap(m => (m.contextWindow ? [[m.id, m.contextWindow]] : []))) : {};
    // Behind an alias the loaded file is the model's identity and name, so swapping models on the
    // server never reuses the old model's tries, and nobody has to rename anything.
    const loaded = models.some(m => m.provider === LOCAL) ? await loadedFile(config.local.url) : undefined;
    const fileOf = (m: ModelConfig) => (m.provider === LOCAL && loaded && loaded !== shortName(m.model) ? loaded : undefined);
    const named = models.map(m => (fileOf(m) ? { ...m, label: `${fileOf(m)} · local` } : m));
    const harness = harnessOf(root), now = conditionsNow(root, config, options, pythonVersion);
    const taskEntries = tasks.map(t => now.tasks.find(e => e.id === t.id)!);
    // Each model runs in its own family's lane, so one run can hold both; a model's client flags are those of its lane.
    const environment = { node: process.version, ...now.environment, sandbox: SANDBOX, pi: '0.85.1', agent: lanes.size > 1 ? 'mixed' : lanes.has('claude-code') ? 'claude-code' : 'pi',
      claudeFlags: claudeCodeArgs('MODEL', options.maxTurns).join(' '), piFlags: 'pi-agent-core 0.85.1', ...(lanes.has('claude-code') ? { claudeVersion: claudeVersion() } : {}), catalog: JSON.stringify(models.map(m => m.provider === 'control' ? { control: m.model } : m.provider === 'claude-code' ? { claudeCode: m.model, ...(m.command ? { command: m.command } : {}) } : m.provider === LOCAL ? { local: m.model, url: config.local.url, contextWindow: contexts[m.model] ?? null, ...(fileOf(m) ? { file: fileOf(m) } : {}) } : catalogModels.getModel(m.provider, m.model))) };
    // Only the tries not already on record under these exact conditions are run; see trialKey.
    const draft = { ...now, tasks: taskEntries, environment };
    const done = new Map<string, number>();
    if (!options.fresh) for (const past of listRuns(root)) for (const t of past.trials) {
      if (!FINISHED.includes(t.status) || !past.tasks.some(x => x.id === t.task) || !past.models.some(m => m.id === t.model) || !fitsBudget(past, t, draft)) continue;
      const key = trialKey(past, t);
      done.set(key, (done.get(key) ?? 0) + 1);
    }
    const jobs = schedule(named, tasks, options.repeat, options.seed)
      .filter(j => j.model.provider === 'control' || j.repetition > (done.get(`${modelKey(draft, j.model)} ${conditionsKey(draft, j.task.id)}`) ?? 0));
    if (!jobs.length) throw new Error(`Nothing to run: every selected model already has ${options.repeat} finished tries of every selected task under these exact conditions. See the leaderboard, or pass --fresh to run them again.`);
    const runDir = localDir(root, `runs/${id}`);
    const snapshot = localDir(runDir, 'suite');
    for (const [path, text] of Object.entries(contents)) put(snapshot, path, text);
    for (const task of suite.tasks) localDir(snapshot, task.fixture);
    const harnessDir = localDir(runDir, 'harness');
    for (const [path, text] of Object.entries(harness.src)) put(harnessDir, `src/${path}`, text);
    put(harnessDir, 'package-lock.json', harness.lock);
    put(harnessDir, 'package.json', readFileSync(inside(root, 'package.json'), 'utf8'));
    const run: Run = {
      schema: 1, id, created: new Date().toISOString(), status: 'running', suite: suite.id,
      suiteHash: hash(contents), harnessHash: draft.harnessHash, gradingHash: draft.gradingHash, environment, judge,
      options, models: named, tasks: taskEntries, planned: jobs.length, plan: Object.fromEntries(named.map(m => [m.id, jobs.filter(j => j.model.id === m.id).length])), trials: [],
    };
    atomicJson(runDir, 'run.json', run);
    atomicJson(runDir, 'experiment.json', { system: SYSTEM_PROMPT, config, options, schedule: jobs.map(j => ({ model: j.model.id, task: j.task.id, repetition: j.repetition })), harnessHash: run.harnessHash, suiteHash: run.suiteHash });
    const blockedProviders = new Map<string, string>();
    const blockedModels = new Map<string, string>();
    const ctx = { runDir, snapshot, options, local: config.local.url, contexts, judge, judgeCall, signal,
      blocked: (job: Job) => blockedProviders.get(job.model.provider) ?? blockedModels.get(job.model.id) };
    await inParallel(jobs, options.parallel ?? 1, job => onGpu(job.model), async (job, i) => {
      const notify = (phase: string) => onProgress({ completed: run.trials.length, total: jobs.length, task: job.task.title, model: job.model.label, phase, runId: id });
      const trial: Trial = await runTrial({ ...ctx, notify }, job, `${String(i + 1).padStart(4, '0')}-${job.model.id}-${job.task.id}`);
      if (['auth_error', 'rate_limited'].includes(trial.status)) blockedProviders.set(job.model.provider, `${trial.status} in ${trial.id}; no retries, account switching or paid fallback. ${trial.error}`);
      if (trial.status === 'provider_error') blockedModels.set(job.model.id, `Provider rejected/failed ${trial.id}; remaining trials for this model are skipped. ${trial.error}`);
      atomicJson(inside(runDir, `trials/${trial.id}`), 'result.json', trial);
      run.trials.push(trial);
      atomicJson(runDir, 'run.json', run);
      onProgress({ completed: run.trials.length, total: jobs.length, task: job.task.title, model: job.model.label, phase: trial.status, runId: id });
    });
    run.status = signal.aborted ? 'cancelled' : 'completed'; run.finished = new Date().toISOString();
    atomicJson(runDir, 'run.json', run);
    return run;
  } finally {
    // Releasing a lock must never discard a finished run. Every trial and the manifest are
    // already on disk by this point, so a lock that something else removed first is a tidiness
    // problem, not a reason to report the whole run as stopped.
    for (const path of locks) rmSync(path, { force: true });
  }
}
const LOCKS = '.state/locks';
/** A wrapped Claude Code model (claude-local) runs on the same local GPU as a local model. */
const onGpu = (m: ModelConfig) => m.provider === LOCAL || !!m.command;
/**
 * Runs may overlap when they share nothing: a run locks each of its models, so two runs never
 * plan the same missing try, and the local GPU, so two runs never slow each other's local tries
 * into their time limits. A lock is created exclusively, so two runs starting at once cannot both
 * win it. A lock left by a crash stays until someone checks its PID, as before.
 */
function claim(root: string, models: ModelConfig[], runId: string): string[] {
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
    writeFileSync(fd, JSON.stringify({ pid: process.pid, runId }));
    closeSync(fd);
    held.push(path);
  }
  return held;
}
/** Each run whose process is still alive, by id, with its PID. Anything else claiming to be running was interrupted. */
export function activeRuns(root: string): Map<string, number> {
  const runs = new Map<string, number>();
  let dir: string, names: string[];
  // The TUI polls this; a workspace that just moved or vanished has no live runs.
  try { dir = inside(root, LOCKS); names = readdirSync(dir); } catch { return runs; }
  for (const file of names) {
    try {
      const { pid, runId } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      process.kill(pid, 0);
      runs.set(runId, pid);
    } catch { /* Stale, or caught mid-write. */ }
  }
  return runs;
}
/**
 * One manifest. The runner rewrites it after every trial, so reading it mid-run is how a live
 * run stays visible without re-parsing the whole history on each update.
 */
export function readRun(root: string, id: string, active: { has(id: string): boolean } = activeRuns(root)): Run | undefined {
  const path = inside(root, `runs/${id}/run.json`);
  if (!existsSync(path)) return undefined;
  const run: Run = JSON.parse(readFileSync(path, 'utf8'));
  if (run.schema !== 1 || !Array.isArray(run.trials)) throw new Error(`Invalid run manifest: ${id}`);
  // `quality` was renamed to `hygiene` on 2026-09-18. Identical checks, so mapping on read is
  // truthful and keeps older runs readable; the file on disk is left exactly as it was recorded.
  for (const trial of run.trials) {
    for (const check of trial.checks) if ((check.dimension as string) === 'quality') check.dimension = 'hygiene';
  }
  if (run.status === 'running' && !active.has(run.id)) run.status = 'interrupted';
  // A regrade replaces a try's checks by newer grading without rewriting what was recorded.
  try { const regraded = JSON.parse(readFileSync(inside(root, `runs/${id}/regrade.json`), 'utf8')) as Record<string, Partial<Trial>>; for (const trial of run.trials) Object.assign(trial, regraded[trial.id]); } catch { /* Never regraded. */ }
  // Claude Code's first log line names the model behind the alias; the try's log keeps it.
  for (const trial of run.trials) {
    // A wrapped CLI logs every model it routes to, so its first Claude name is not what served the try.
    if (trial.served || !run.models.some(m => m.id === trial.model && m.provider === 'claude-code' && !m.command)) continue;
    try { trial.served = /\\"model\\":\\"(claude-[a-z0-9-]+)\\"/.exec(readFileSync(inside(root, `runs/${id}/trials/${trial.id}/events.jsonl`), 'utf8'))?.[1]; } catch { /* no log, no name */ }
  }
  refingerprint(root, run);
  return run;
}
/**
 * Replaces a run's recorded fingerprints with ones recomputed, by the current scheme, from the code
 * and suite the run saved, and caches them beside it. So a better fingerprint never strands an old
 * run, and two runs whose code differs only in comments still compare. Older runs also learn which
 * Claude Code release ran them, from the binary path their trials logged.
 */
function refingerprint(root: string, run: Run): void {
  const dir = inside(root, `runs/${run.id}`), cachePath = inside(dir, 'fingerprint.json');
  type Cache = { scheme: number; harness: string; grading: string; tasks: Record<string, string>; gradings: Record<string, string>; claudeVersion?: string };
  let cache: Cache | undefined;
  try { cache = JSON.parse(readFileSync(cachePath, 'utf8')) as Cache; } catch { /* Not computed yet. */ }
  if (cache?.scheme !== SCHEME) {
    const at = (path: string) => inside(dir, path);
    if (!existsSync(at('harness/src')) || !existsSync(at('harness/package-lock.json')) || !existsSync(at('suite/suite.json'))) return;
    const suite = files(at('suite'), MAX_ENTRIES, MAX_SUITE_BYTES), definitions = (JSON.parse(suite['suite.json']!) as { tasks: Task[] }).tasks;
    const logged = run.models.some(m => m.provider === 'claude-code') && !run.environment.claudeVersion && existsSync(at('trials'))
      ? readdirSync(at('trials')).map(t => { try { return /versions\/([\d.]+)/.exec(readFileSync(at(`trials/${t}/events.jsonl`), 'utf8'))?.[1]; } catch { return undefined; } }).find(Boolean) : undefined;
    const src = files(at('harness/src')), lock = readFileSync(at('harness/package-lock.json'), 'utf8');
    cache = {
      scheme: SCHEME, harness: harnessFingerprint(src, lock), grading: gradingFingerprint(src, lock),
      tasks: Object.fromEntries(run.tasks.map(t => { const d = definitions.find(x => x.id === t.id); return [t.id, d ? taskFingerprint(d, suite) : t.hash]; })),
      gradings: Object.fromEntries(run.tasks.flatMap(t => { const d = definitions.find(x => x.id === t.id); return d ? [[t.id, taskGrading(d, suite)]] : []; })),
      ...(logged ? { claudeVersion: logged } : {}),
    };
    // A running run's trials may not have logged yet; its fingerprints are fixed, so only the version waits.
    if (run.status !== 'running' || !run.models.some(m => m.provider === 'claude-code') || run.environment.claudeVersion) try { writeFileSync(cachePath, JSON.stringify(cache)); } catch { /* Read-only is fine. */ }
  }
  // A refactor that changed no behaviour is declared in fingerprint.lock, so it strands nothing.
  const same = equivalences(root).find(e => e.was === cache.harness);
  run.harnessHash = same?.harness ?? cache.harness;
  run.gradingHash = same?.grading ?? cache.grading;
  for (const t of run.tasks) { t.hash = cache.tasks[t.id] ?? t.hash; t.grading = cache.gradings?.[t.id]; }
  if (cache.claudeVersion && !run.environment.claudeVersion) run.environment.claudeVersion = cache.claudeVersion;
}
/** Harness fingerprints fingerprint.lock declares equal to a later pair, each with the reason. */
/**
 * A numbered harness: what tries ran under, so a leaderboard can be read for each. A new number
 * starts only when how tries run changes; a grading change regrades the same tries, so it updates
 * the version in place.
 */
export type HarnessVersion = { version: number; harness: string; grading: string; note: string; date: string };
export function harnessVersions(root: string): HarnessVersion[] {
  try { return (JSON.parse(readFileSync(inside(root, 'fingerprint.lock'), 'utf8')) as { versions?: HarnessVersion[] }).versions ?? []; } catch { return []; }
}
export function recordVersion(versions: HarnessVersion[], next: Omit<HarnessVersion, 'version'>, version?: number): HarnessVersion[] {
  const last = versions.at(-1);
  if (last?.harness === next.harness) return [...versions.slice(0, -1), { ...last, grading: next.grading }];
  const number = version ?? Math.floor(last?.version ?? 0) + 1;
  if (!Number.isFinite(number) || number <= (last?.version ?? 0)) throw new Error('Harness version must increase');
  return [...versions, { version: number, ...next }];
}
function equivalences(root: string): { was: string; harness: string; grading: string }[] {
  try { return (JSON.parse(readFileSync(inside(root, 'fingerprint.lock'), 'utf8')) as { equivalent?: { was: string; harness: string; grading: string }[] }).equivalent ?? []; } catch { return []; }
}
/**
 * Grades again, by today's graders, every finished try whose submission is still current but whose
 * checks came from older grading. No model is called: the saved files, answer and tool trace are
 * graded in a fresh folder. The result goes to runs/<id>/regrade.json; the recorded try is never
 * rewritten. The reviewer is not called again either: its verdict stands while the answer is right.
 */
export async function regrade(root: string, config: Config): Promise<{ regraded: number; failed: string[] }> {
  const now = conditionsNow(root, config, DEFAULT_OPTIONS, 'any'), { suite, dir } = loadSuite(root, config.suite);
  const result = { regraded: 0, failed: [] as string[] };
  for (const run of listRuns(root)) {
    if (run.status === 'running' || run.harnessHash !== now.harnessHash) continue;
    const path = inside(root, `runs/${run.id}/regrade.json`);
    let overlay: Record<string, Partial<Trial>> = {};
    try { overlay = JSON.parse(readFileSync(path, 'utf8')); } catch { /* First regrade. */ }
    const before = result.regraded;
    for (const trial of run.trials) {
      const task = suite.tasks.find(t => t.id === trial.task), current = now.tasks.find(t => t.id === trial.task), model = run.models.find(m => m.id === trial.model)!;
      if (!task || !current || !FINISHED.includes(trial.status) || run.tasks.find(t => t.id === trial.task)?.hash !== current.hash) continue;
      const key = gradingKey(now, task.id);
      if (gradedKey(run, trial) === key) continue;
      const lane = run.options.lane, control = model.provider === 'control', agent = laneOf(model), next = structuredClone(trial);
      const rejected = trial.checks.find(c => c.id.startsWith('invalid-submission-'));
      try {
        if (rejected) {
          // Rejected before grading, so there is nothing to grade; only the checks it is marked down on can change.
          rejectArtifacts(Object.assign(next, { status: 'passed' }), task, lane, control, rejected.evidence.replace(/^Submission rejected before grading: /, ''), agent);
          next.error = trial.error;
        } else if (!STALL.includes(trial.status)) {
          const work = localDir(root, `.state/regrade/${randomUUID()}`);
          try {
            for (const [file, text] of Object.entries(trial.files)) put(work, file, text);
            const checks = validateChecks(await gradeSubmission(await loadGrader(inside(dir, task.grader)), trial, lane, control, agent, work, new AbortController().signal), applicableDimensions(task, lane, control, agent));
            const wrong = checks.filter(c => c.dimension === 'correctness' && !c.passed).length, design = trial.checks.filter(c => c.dimension === 'design');
            next.checks = [...checks, ...(wrong ? [] : design)];
            if (wrong && design.length) next.judgeNote = `Not reviewed: ${wrong} correctness check(s) failed first`;
            else if (!wrong && !design.length && trial.judgeNote?.startsWith('Not reviewed:')) next.judgeNote = 'Not reviewed: it failed correctness when first graded';
            next.status = next.checks.every(c => c.passed) ? 'passed' : 'failed';
          } finally { rmSync(work, { recursive: true, force: true }); }
        }
      } catch (error) { result.failed.push(`${run.id}/${trial.id}: ${error instanceof Error ? error.message : error}`); continue; }
      overlay[trial.id] = { graded: key, status: next.status, checks: next.checks, error: next.error, judgeNote: next.judgeNote };
      result.regraded++;
    }
    if (result.regraded > before) atomicJson(inside(root, `runs/${run.id}`), 'regrade.json', overlay);
  }
  return result;
}
export function listRuns(root: string): Run[] {
  const base = inside(root, 'runs');
  if (!existsSync(base)) return [];
  const active = activeRuns(root);
  return readdirSync(base).sort().reverse().flatMap(id => readRun(root, id, active) ?? []);
}
