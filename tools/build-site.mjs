#!/usr/bin/env node
// Generate site/data.json from suites/personal/suite.json, forseti.json and runs/*/run.json.
// Only whitelisted, public fields are copied; trial traces, answers, files, world
// state, errors and auth are never read into the output.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, basename, extname, resolve } from 'node:path';

const COUNTED = new Set(['passed', 'failed', 'budget', 'timeout']);
const USABLE = new Set(['passed', 'failed']);
const STALLED = new Set(['budget', 'timeout']);
const TIERS = ['basic', 'standard', 'hard'];

const outArg = process.argv.indexOf('--out');
const outPath = resolve(outArg >= 0 ? process.argv[outArg + 1] : 'site/data.json');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const suite = readJson('suites/personal/suite.json');
const forseti = existsSync('forseti.json') ? readJson('forseti.json') : { removedTests: [], models: [] };
const retiredIds = new Set(forseti.removedTests ?? []);

// A /home/ path is a private location: replace it with the bare file name, no extension.
function stripHome(value) {
  if (typeof value !== 'string' || !value.includes('/home/')) return value;
  const tail = value.slice(value.lastIndexOf('/home/') + '/home/'.length);
  const name = tail.split('/').filter(Boolean).pop() ?? value;
  return name.replace(new RegExp(`\\${extname(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '') || name;
}
// Prompt text: scrub any embedded /home/... path the same way, leaving the rest intact.
function scrubHome(text) {
  if (typeof text !== 'string' || !text.includes('/home/')) return text;
  return text.replace(/\/home\/[^\s'"`)]+/g, (m) => {
    const name = m.slice(m.lastIndexOf('/') + 1);
    return name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
  });
}
const harnessFor = (provider) => ({ 'claude-code': 'Claude Code', local: 'Local server', control: 'Synthetic control' })[provider] ?? 'Forseti agent';
const median = (values) => {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
};
const rate = (num, den) => (den ? num / den : null);

const suiteTasks = Array.isArray(suite.tasks) ? suite.tasks : [];
const taskById = new Map(suiteTasks.map((t) => [t.id, t]));

// Load runs, newest-last order by created; tolerate unreadable/corrupt run.json.
const runDirs = existsSync('runs') ? readdirSync('runs', { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
const runs = [];
for (const dir of runDirs) {
  const file = join('runs', dir, 'run.json');
  try {
    const run = readJson(file);
    if (!run || typeof run !== 'object' || !Array.isArray(run.trials) || !Array.isArray(run.models)) throw new Error('unexpected shape');
    run.__dir = dir;
    runs.push(run);
  } catch (err) {
    console.error(`warning: skipping unreadable run ${file}: ${err.message}`);
  }
}
runs.sort((a, b) => String(a.created ?? '').localeCompare(String(b.created ?? '')));

// A Claude Code alias (opus/sonnet/haiku) names whatever the CLI served; the
// try's events.jsonl log names it, exactly as readRun extracts it for the TUI.
// Split alias rows by the served model; trials with no log keep no name.
for (const run of runs) {
  const byModel = new Map((run.models ?? []).map((m) => [m.id, m]));
  for (const trial of run.trials ?? []) {
    const cfg = byModel.get(trial.model);
    if (trial.served || !cfg || cfg.provider !== 'claude-code' || cfg.command) continue;
    try {
      const log = readFileSync(join('runs', run.__dir, 'trials', trial.id, 'events.jsonl'), 'utf8');
      trial.served = /\\"model\\":\\"(claude-[a-z0-9-]+)\\"/.exec(log)?.[1];
    } catch { /* no log, no name */ }
  }
}

function buildBoard(runs) {
  // Dedupe trials by id: later runs supersede earlier ones, and a counted try
  // always beats a not-run placeholder (provider_error/skipped) for the same id.
  const byId = new Map();
  for (const run of runs) {
    for (const trial of run.trials) {
      if (!trial || typeof trial.id !== 'string') continue;
      const prev = byId.get(trial.id);
      if (!prev || COUNTED.has(trial.status) || !COUNTED.has(prev.trial.status)) byId.set(trial.id, { run, trial });
    }
  }
  const deduped = [...byId.values()];
  const isCounted = (t) => COUNTED.has(t.status);
  const isSolved = (t) => t.status === 'passed' && (t.checks ?? []).filter((c) => c.dimension === 'correctness').every((c) => c.passed);
  const inSuite = (t) => taskById.has(t.task);

  // --- tasks ---
  const taskEntries = suiteTasks.map((task) => {
    const tries = deduped.filter(({ trial }) => trial.task === task.id).map(({ trial }) => trial);
    const counted = tries.filter(isCounted);
    const graded = { passed: 0, failed: 0, budget: 0, timeout: 0, notRun: 0 };
    for (const t of tries) {
      if (t.status === 'passed' || t.status === 'failed' || t.status === 'budget' || t.status === 'timeout') graded[t.status] += 1;
      else graded.notRun += 1;
    }
    return {
      id: task.id,
      title: task.title ?? '',
      tier: task.tier,
      tags: Array.isArray(task.tags) ? task.tags : [],
      capabilities: Array.isArray(task.capabilities) ? task.capabilities : [],
      dimensions: Array.isArray(task.dimensions) ? task.dimensions : [],
      retired: retiredIds.has(task.id),
      prompt: scrubHome(task.prompt ?? ''),
      graded,
      attempts: tries.length,
      solvedRate: rate(counted.filter(isSolved).length, counted.length),
      hardest: false,
    };
  });
  const rates = taskEntries.map((t) => t.solvedRate).filter((r) => r !== null);
  if (rates.length) {
    const min = Math.min(...rates);
    for (const t of taskEntries) t.hardest = t.solvedRate === min;
  }

  // --- models ---
  const configById = new Map((forseti.models ?? []).map((m) => [m.id, m]));
  for (const run of runs) { // runs are ascending, so later writes win: latest config.
    for (const m of run.models ?? []) if (m && m.id) configById.set(m.id, m);
  }
  // Two kinds of config do not measure one identifiable model, so they stay out
  // of the published boards (run records keep them): wrappers (a `command`, e.g.
  // claude-local) run whatever the local server serves plus helper subagents, and
  // alias trials whose log names no served model. Alias trials that do name one
  // split into their own row under the served model, as the TUI does.
  const FAMILY_ALIASES = new Set(['opus', 'sonnet', 'haiku']);
  const keyFor = ({ trial }) => {
    const cfg = configById.get(trial.model);
    return trial.served && cfg?.provider === 'claude-code' && trial.served !== cfg.model
      ? `${trial.model}/${trial.served}` : trial.model;
  };
  const modelName = (id) => {
    const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
    return m ? `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
  };
  const modelIds = [...new Set(deduped.filter(({ trial }) => inSuite(trial)).map(keyFor))]
    .filter((key) => {
      const cfg = configById.get(key.split('/')[0]);
      if (cfg?.command?.length) return false;
      // A bare alias key (no served model) is unidentifiable; a served key is not.
      return !(cfg?.provider === 'claude-code' && FAMILY_ALIASES.has(cfg.model) && !key.includes('/'));
    });
  const models = modelIds.map((key) => {
    const [baseId, served] = key.split('/');
    const cfg = configById.get(baseId) ?? { id: baseId, label: baseId, provider: '', model: baseId, auth: '', thinking: '' };
    const entries = deduped.filter(({ trial }) => keyFor({ trial }) === key && inSuite(trial));
    const trials = entries.map(({ trial }) => trial);
    const counted = trials.filter(isCounted);
    const solved = counted.filter(isSolved);
    const stalled = counted.filter((t) => STALLED.has(t.status));

    const perTier = {};
    for (const tier of TIERS) {
      const tierCounted = counted.filter((t) => taskById.get(t.task)?.tier === tier);
      perTier[tier] = { solved: tierCounted.filter(isSolved).length, attempted: tierCounted.length, rate: rate(tierCounted.filter(isSolved).length, tierCounted.length) };
    }
    const tasks = {};
    for (const taskId of [...new Set(trials.map((t) => t.task))]) {
      const subset = trials.filter((t) => t.task === taskId);
      const subCounted = subset.filter(isCounted);
      const correctnessChecks = subset.filter((t) => USABLE.has(t.status)).flatMap((t) => (t.checks ?? []).filter((c) => c.dimension === 'correctness'));
      tasks[taskId] = {
        solved: subCounted.filter(isSolved).length,
        attempted: subCounted.length,
        rate: rate(subCounted.filter(isSolved).length, subCounted.length),
        checkRate: rate(correctnessChecks.filter((c) => c.passed).length, correctnessChecks.length),
        medianMs: median(subCounted.map((t) => t.wallMs)),
      };
    }
    const dimensions = {};
    const dimNames = [...new Set(trials.filter((t) => USABLE.has(t.status)).flatMap((t) => (t.checks ?? []).map((c) => c.dimension)))];
    dimNames.sort((a, b) => (a === 'correctness' ? -1 : b === 'correctness' ? 1 : a.localeCompare(b)));
    for (const dim of dimNames) {
      const checks = trials.filter((t) => USABLE.has(t.status)).flatMap((t) => (t.checks ?? []).filter((c) => c.dimension === dim));
      dimensions[dim] = { passed: checks.filter((c) => c.passed).length, total: checks.length, rate: rate(checks.filter((c) => c.passed).length, checks.length) };
    }
    // Tier-weighted score: mean over tiers present of the mean per-task rate in the tier.
    const tierMeans = TIERS.map((tier) => {
      const rs = [...new Set(counted.filter((t) => taskById.get(t.task)?.tier === tier).map((t) => t.task))]
        .map((taskId) => tasks[taskId].rate).filter((r) => r !== null);
      return rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
    }).filter((r) => r !== null);
    const score = tierMeans.length ? tierMeans.reduce((a, b) => a + b, 0) / tierMeans.length : null;
    const runIds = new Set(entries.map(({ run }) => run.id));
    const created = entries.map(({ run }) => run.created).filter(Boolean).sort();
    const tokensOk = counted.every((t) => t.tokens && typeof t.tokens.input === 'number' && typeof t.tokens.output === 'number');
    return {
      id: key,
      label: served ? `${modelName(served)} · via Claude Code` : stripHome(cfg.label ?? baseId),
      provider: cfg.provider ?? '',
      model: stripHome(served ?? cfg.model ?? baseId),
      auth: cfg.auth ?? '',
      thinking: cfg.thinking ?? '',
      harness: harnessFor(cfg.provider),
      synthetic: cfg.provider === 'control',
      score,
      scoreError: score !== null && counted.length >= 3 ? Math.sqrt((score * (1 - score)) / counted.length) : null,
      perTier,
      tasks,
      dimensions,
      tries: trials.length,
      counted: counted.length,
      notRun: trials.length - counted.length,
      stalled: stalled.length,
      medianSolveMs: median(solved.map((t) => t.wallMs)),
      medianWallMs: median(counted.map((t) => t.wallMs)),
      tokensPerCorrect: solved.length && tokensOk ? counted.reduce((s, t) => s + t.tokens.input + t.tokens.output, 0) / solved.length : null,
      costPerCorrect: solved.length ? counted.reduce((s, t) => s + (typeof t.estimatedCost === 'number' ? t.estimatedCost : 0), 0) / solved.length : null,
      firstRun: created[0] ?? null,
      lastRun: created.at(-1) ?? null,
      runs: runIds.size,
    };
  }).sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || String(a.id).localeCompare(String(b.id)));

  // --- runs summary (raw, before dedup) ---
  const runSummaries = runs.map((run) => {
    const trials = Array.isArray(run.trials) ? run.trials : [];
    return {
      id: run.id,
      created: run.created ?? null,
      finished: run.finished ?? null,
      status: run.status ?? '',
      models: (run.models ?? []).map((m) => stripHome(m.label ?? m.id ?? '')),
      taskCount: Array.isArray(run.tasks) ? run.tasks.length : 0,
      trials: trials.length,
      passed: trials.filter((t) => t.status === 'passed').length,
      failed: trials.filter((t) => t.status === 'failed').length,
      notRun: trials.filter((t) => !COUNTED.has(t.status)).length,
    };
  });

  const createdAll = runs.map((r) => r.created).filter(Boolean).sort();
  return {
    generatedAt: new Date().toISOString(),
    stats: {
      runs: runs.length,
      trials: deduped.length,
      counted: deduped.filter(({ trial }) => isCounted(trial)).length,
      notRun: deduped.filter(({ trial }) => !isCounted(trial)).length,
      models: models.length,
      activeTasks: taskEntries.filter((t) => !t.retired).length,
      totalTasks: taskEntries.length,
      retired: taskEntries.filter((t) => t.retired).length,
      firstRun: createdAll[0] ?? null,
      lastRun: createdAll.at(-1) ?? null,
    },
    suite: { id: suite.id, title: suite.title },
    tasks: taskEntries,
    models,
    runs: runSummaries,
  };
}

const lock = readJson('fingerprint.lock');
const legacy = runs.filter(run => run.options?.maxTurns > 0);
const boards = {};
for (const version of lock.versions.filter(v => v.version > 3)) {
  const hashes = new Set([version.harness, ...(lock.equivalent ?? []).filter(e => e.harness === version.harness).map(e => e.was)]);
  // Custom deadlines and v3.2 output caps are separate experiments.
  const matching = runs.filter(run => hashes.has(run.harnessHash) && run.options?.maxTurns === 0 && run.options?.timeout === 0
    && (version.version < 3.2 || run.options?.maxTokens === 0));
  boards[String(version.version)] = buildBoard(matching);
}
const output = { ...buildBoard(legacy), boards };

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n');
console.log(`runs: ${output.stats.runs} trials: ${output.stats.trials} models: ${output.stats.models} tasks: ${output.stats.totalTasks}`);
