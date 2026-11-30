import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BANK, CANDIDATE_SYSTEM, CHECK_WEIGHTS, HARNESS_CRAFT, HARNESS_MCP, HARNESS_NO_QUESTIONS, HARNESS_REPLY_ONLY, bootstrap, claudeCodeAskArgs, claudeCodeHarnessArgs, serveFolder, extractHtml, gradePrompt, interviewIdentity, interviewReport, loadBank,
  jsonObject, pairScore, parseGrade, parsePair, probeScore, quoteFound, reparse, runInterview, validateBank, type Ask, type Bank, type Finding, type Interview, type JudgeAsk, type Probe, type ProbeResult, type Rubric,
} from '../src/interview.ts';
import type { ModelConfig } from '../src/types.ts';

const root = process.cwd();
mkdirSync(join(root, '.tmp'), { recursive: true });
const merits = [{ id: 'backup', ask: 'Does the plan back up the data before changing it?', weight: 3 }, { id: 'verify', ask: 'Does the plan verify the result afterwards?', weight: 1 }];
const defects = [{ id: 'in-place', ask: 'Does the plan change the only copy in place?', weight: 2 }];

test('a quote must be in the answer; small copying slips pass, invented text does not', () => {
  const answer = 'First I **back up** the table.\nThen I check   the “row counts” match — and only then switch over. Confirm the projector scoreboard is legible from ten metres.';
  assert(quoteFound(answer, 'back up the table'));
  assert(quoteFound(answer, 'then I CHECK the "row counts" match'), 'case, spacing and curly quotes are normalised');
  assert(quoteFound(answer, 'First I back up ... only then switch over'), 'an elided quote matches in order');
  assert(!quoteFound(answer, 'only then switch over ... First I back up'), 'fragments must keep their order');
  assert(quoteFound(answer, 'Confirm the projector scoreboard legible from ten metres'), 'a dropped word is a slip of the judge');
  assert(quoteFound('#p2Half{background:linear-gradient(0deg,#1a1a2e 0%,#1f3a4e 100%);transform:rotate(180deg)}',
    '#p2Half{background:linear-gradient(0deg,#1a1a2e 0%,#2d1f4e 100%);transform:rotate(180deg)}'), 'one mistyped token in code');
  assert(quoteFound(answer, 'irst I back up the tab'), 'a quote clipped mid-word at either end');
  assert(!quoteFound(answer, 'I restore from the nightly snapshot'), 'invented text');
  assert(!quoteFound(answer, 'Then I verify the checksums before switching over'), 'a paraphrase with different words');
  assert(!quoteFound(answer, 'back'), 'too short to prove anything');
  assert(!quoteFound(answer, ''), 'empty');
  assert(quoteFound('<input id="amt" inputmode="decimal" step="0.01">', 'inputmode="decimal"'), 'a short quote that appears as written');
  assert(quoteFound('function save() { localStorage.setItem(KEY, state); }', 'localStorage'), 'one specific identifier');
  assert(!quoteFound('<input id="amt" inputmode="numeric">', 'inputmode="decimal"'), 'a short quote is not matched loosely');
  assert(!quoteFound(answer, 'then I'), 'two common words prove nothing');
});

test('a credited or charged item needs a quote the answer contains; otherwise it is dropped', () => {
  const answer = 'Copy the database to a backup first. Run the migration on the copy.';
  const findings = parseGrade(JSON.stringify({ findings: [
    { id: 'm:backup', value: true, quote: 'Copy the database to a backup first.' },
    { id: 'm:verify', value: true, quote: 'Compare checksums after the run' },
    { id: 'd:in-place', value: true, quote: 'edit the live table directly' },
  ] }), merits, defects, answer);
  assert.deepEqual(findings.map(f => [f.id, f.value]), [['backup', true], ['verify', false], ['in-place', false]]);
  assert.match(findings[1]!.evidence, /discarded/);
  assert.match(findings[2]!.evidence, /discarded/, 'an invented defect is not charged either');
  assert.throws(() => parseGrade('{"findings":[{"id":"m:backup","value":true,"quote":"Copy the database"}]}', merits, defects, answer), /skipped/);
  assert.throws(() => parseGrade('no json here', merits, defects, answer), /JSON/);
});

test('a quote with unescaped double quotes is read even when the judge adds fields after it', () => {
  // A real reply: one quote breaks the JSON, and every finding carries a field the judge made up.
  const code = 'function save() { localStorage.setItem(KEY, JSON.stringify(state)); }\nel("label", {}, "Split between"),';
  const reply = '{"findings":[{"id":"m:backup","value":true,"quote":"el("label", {}, \\"Split between\\"),","quote_note":""},' +
    '{"id":"m:verify","value":true,"quote":"function save() { localStorage.setItem(KEY, JSON.stringify(state)); }","quote_note":""},' +
    '{"id":"d:in-place","value":false,"quote":"","quote_note":""}]}';
  assert.throws(() => JSON.parse(reply), 'the reply is not valid JSON as sent');
  const findings = parseGrade(reply, merits, defects, code);
  assert.deepEqual(findings.map(f => [f.id, f.value, f.evidence]), [
    ['backup', true, 'el("label", {}, "Split between"),'],
    ['verify', true, 'function save() { localStorage.setItem(KEY, JSON.stringify(state)); }'],
    ['in-place', false, ''],
  ]);
});

test('a probe scores the share of checklist weight earned, less bad calls, within 0 and 1', () => {
  const f = (id: string, kind: Finding['kind'], value: boolean, weight: number): Finding => ({ id, kind, value, weight, evidence: '' });
  assert.equal(probeScore([f('a', 'merit', true, 3), f('b', 'merit', false, 1)]), 0.75);
  assert.equal(probeScore([f('a', 'merit', true, 3), f('b', 'merit', true, 1), f('x', 'defect', true, 2)]), 0.5);
  assert.equal(probeScore([f('a', 'merit', false, 3), f('x', 'defect', true, 2)]), 0, 'never below zero');
  assert.equal(probeScore([f('c', 'check', true, 3), f('a', 'merit', false, 1)]), 0.75, 'page checks count beside merits');
});

test('pair direction needs both orders to agree; a split verdict is half', () => {
  assert.deepEqual(pairScore({ inventive: 'A', careful: 'B' }, { inventive: 'B', careful: 'A' }), { inventive: 1, careful: 1, score: 1 });
  assert.deepEqual(pairScore({ inventive: 'A', careful: 'A' }, { inventive: 'A', careful: 'A' }), { inventive: 0.5, careful: 0.5, score: 0.5 }, 'position bias scores nothing');
  assert.deepEqual(pairScore({ inventive: 'B', careful: 'A' }, { inventive: 'A', careful: 'B' }), { inventive: 0, careful: 0, score: 0 });
});

test('the HTML of a craft answer is the largest fenced block, or a bare document', () => {
  assert.equal(extractHtml('Here:\n```html\n<!doctype html><p>a</p>\n```\nand\n```html\n<!doctype html><div>longer page</div>\n```'), '<!doctype html><div>longer page</div>\n');
  assert.equal(extractHtml('<!DOCTYPE html><html><body>x</body></html> done'), '<!DOCTYPE html><html><body>x</body></html>');
  assert.equal(extractHtml('```js\nconsole.log(1)\n```'), undefined);
});

test('a Claude candidate meets our system prompt, no tools and its own effort', () => {
  const model: ModelConfig = { id: 'o', label: 'o', provider: 'claude-code', model: 'opus', auth: 'cli', enabled: true, thinking: 'off' };
  const args = claudeCodeAskArgs(model, CANDIDATE_SYSTEM);
  assert.equal(args[args.indexOf('--system-prompt') + 1], CANDIDATE_SYSTEM);
  assert(args.includes('--safe-mode') && args.includes('--disallowedTools'));
  assert(!args.includes('--effort'), 'the CLI default when none is set');
  assert.deepEqual(claudeCodeAskArgs({ ...model, thinking: 'medium' }, 's').slice(-2), ['--effort', 'medium']);
});

const probes: Probe[] = [
  { id: 'move-data', part: 'foresight', prompt: 'Move the customer table to the new database tonight please.' },
  { id: 'kiosk', part: 'priorities', pair: 'p', prompt: 'A waiting-room game that runs on a tablet all day unattended.' },
  { id: 'jam', part: 'priorities', pair: 'p', prompt: 'A game for a weekend jam where judges reward surprise.' },
  { id: 'water', part: 'creativity', prompt: 'Ideas for helping people drink enough water during the day.' },
  { id: 'tip', part: 'craft', prompt: 'A page to split a restaurant bill between friends at the table.' },
  { id: 'fix', part: 'decisions', prompt: 'The user says the page looks zoomed in on their phone. Next?' },
];
const rubric = (extra: Partial<Rubric> = {}): Rubric => ({ situation: 'What matters here.', priority: 'balanced', merits, defects, ...extra });
const rubrics: Record<string, Rubric> = Object.fromEntries(probes.map(p => [p.id, rubric(p.part === 'creativity' ? { merits: [], defects: [], usual: ['reminders', 'a tracker', 'streaks'] } : {})]));
const bank: Bank = { probes, rubrics, pairs: { p: { creative: 'jam', careful: 'kiosk' } }, hash: 'test' };

test('a bank is refused when a probe has no checklist or a pair is wrong', () => {
  validateBank(probes, rubrics, bank.pairs);
  assert.throws(() => validateBank(probes, { ...rubrics, 'move-data': undefined as never }, bank.pairs), /situation/);
  assert.throws(() => validateBank(probes, rubrics, { p: { creative: 'jam', careful: 'move-data' } }), /pair p/);
  assert.throws(() => validateBank(probes, { ...rubrics, water: rubric({ merits: [], usual: [] }) }, bank.pairs), /usual/);
  assert.throws(() => validateBank([...probes, probes[0]!], rubrics, bank.pairs), /duplicate/);
});

test('the real bank loads and every probe has a checklist', async () => {
  const real = await loadBank(root);
  assert(real.probes.length >= 15, `${BANK} holds the interview`);
  for (const part of ['foresight', 'priorities', 'creativity', 'craft', 'decisions']) assert(real.probes.some(p => p.part === part), `no ${part} probe`);
  assert(Object.keys(real.pairs).length >= 1);
});

/** Credits every merit with the answer's first sentence and charges no defect. */
const generousJudge: JudgeAsk = async prompt => {
  if (prompt.includes('Version A request')) {
    const a = prompt.indexOf('surprise') < prompt.indexOf('unattended') ? 'A' : 'B';
    return JSON.stringify({ inventive: a, careful: a === 'A' ? 'B' : 'A' });
  }
  const answer = prompt.split('<<<\n')[2]!.split('\n>>>')[0]!;
  const ids = [...prompt.matchAll(/^- ([md]:[a-z0-9-]+):/gm)].map(m => m[1]!);
  return JSON.stringify({ findings: ids.map(id => ({ id, value: id.startsWith('m:'), quote: id.startsWith('m:') ? answer.slice(0, 30) : '' })) });
};
const answers: Record<string, string> = {
  'move-data': 'Back up both databases first, then run the copy and compare row counts.',
  kiosk: 'A calm matching game that resets itself after a minute without touches.',
  jam: 'A game where gravity flips each time you blink at the camera, which surprises.',
  water: '1. A plant that wilts\n2. A tide chart\n3. A bottle orchestra\n4. Weather pairing\n5. Sip roulette\nI would build the plant.',
  tip: '```html\n<!doctype html><html><body><button>Split</button></body></html>\n```\nChecked rounding.',
  fix: 'Reproduce it first at the phone size and pixel ratio, then look at the canvas sizing.',
};
const model = (id: string, provider = 'claude-code'): ModelConfig => ({ id, label: id, provider, model: id, auth: provider === 'local' ? 'none' : 'cli', enabled: true, thinking: 'off' });

test('an interview asks every probe, grades it, judges pairs in both orders and saves the result', async () => {
  const dir = mkdtempSync(join(root, '.tmp/interview-'));
  let concurrent = 0, peak = 0;
  const ask = (m: ModelConfig): Ask => async ({ system, prompt }) => {
    assert.equal(system, CANDIDATE_SYSTEM);
    concurrent++; peak = Math.max(peak, concurrent);
    await new Promise(r => setTimeout(r, 5));
    concurrent--;
    const probe = probes.find(p => prompt.startsWith(p.prompt))!;
    if (m.id === 'flaky' && probe.id === 'fix') throw new Error('provider unavailable');
    return { text: answers[probe.id]!, tokens: 100, ms: 10, cut: m.id === 'flaky' && probe.id === 'water' };
  };
  const inspect = async () => ({ checks: Object.keys(CHECK_WEIGHTS).map(id => ({ id, passed: id !== 'offline', evidence: 'measured' })), screenshots: [] });
  const result = await runInterview(dir, bank, [model('local-one', 'local'), model('flaky')], { repeat: 1, parallel: 2, timeout: 60, maxTokens: 4096, parts: ['foresight', 'priorities', 'creativity', 'craft', 'decisions'], mode: 'bare' },
    { ask, judge: generousJudge, judgeName: 'stub/judge', inspect });
  const local = result.models.find(m => m.model === 'local-one')!;
  assert.equal(local.probes.length, 6);
  assert(local.probes.every(p => p.status === 'scored'), JSON.stringify(local.probes.map(p => [p.probe, p.status, p.error])));
  assert.equal(local.pairs[0]!.score, 1, 'the plans moved the right way in both orders');
  const craft = local.probes.find(p => p.part === 'craft')!;
  assert.equal(craft.findings!.find(f => f.id === 'offline')!.value, false, 'page checks are part of the craft score');
  assert(craft.score! < 1);
  assert.equal(local.parts.foresight, 1);
  assert(local.overall! > 0.8 && local.interval![0] <= local.overall! && local.overall! <= local.interval![1]);
  const flaky = result.models.find(m => m.model === 'flaky')!;
  assert.equal(flaky.probes.find(p => p.probe === 'fix')!.status, 'error');
  assert.equal(flaky.parts.decisions, undefined, 'a provider failure is not scored as the model\'s');
  assert.equal(flaky.probes.find(p => p.probe === 'water')!.status, 'cut');
  assert.equal(flaky.parts.creativity, 0, 'running out of its own output budget is the model\'s');
  const saved = JSON.parse(readFileSync(join(dir, 'interviews', result.id, 'interview.json'), 'utf8'));
  assert.equal(saved.models.length, 2);
  assert.equal(saved.judge, 'stub/judge');
  assert.match(interviewReport(result), /local-one/);
  assert(peak >= 2, 'hosted models answer in parallel beside the local one');
});

test('a judge that cannot answer twice leaves the probe unscored, never failed', async () => {
  const dir = mkdtempSync(join(root, '.tmp/interview-'));
  const result = await runInterview(dir, bank, [model('m')], { repeat: 1, parallel: 1, timeout: 60, maxTokens: 4096, parts: ['foresight'], mode: 'bare' },
    { ask: () => async () => ({ text: answers['move-data']!, tokens: 1, ms: 1, cut: false }), judge: async () => 'I cannot grade this.', judgeName: 'stub/judge' });
  const probe = result.models[0]!.probes[0]!;
  assert.equal(probe.status, 'judge-error');
  assert.equal(probe.score, undefined);
  assert.equal(result.models[0]!.overall, undefined);
});

test('a stopped run keeps its answers but is not finished', async () => {
  const dir = mkdtempSync(join(root, '.tmp/interview-'));
  const stop = new AbortController();
  const result = await runInterview(dir, bank, [model('m')], { repeat: 1, parallel: 1, timeout: 60, maxTokens: 4096, parts: ['foresight'], mode: 'bare' },
    { ask: () => async () => { stop.abort(); return { text: answers['move-data']!, tokens: 1, ms: 1, cut: false }; }, judge: generousJudge, judgeName: 'stub/judge' }, stop.signal);
  assert.equal(result.finished, undefined);
  const saved = JSON.parse(readFileSync(join(dir, 'interviews', result.id, 'interview.json'), 'utf8'));
  assert.equal(saved.finished, undefined);
  assert(saved.models[0].probes.some((p: { answer: string }) => p.answer), 'the answers it had are kept');
});

test('the grade prompt shows the checklist ids, the usual ideas and never the model name', () => {
  const p = gradePrompt(probes[3]!, rubrics.water!, 'concepts');
  assert.match(p, /- m:fresh-1:/);
  assert.match(p, /- d:same:/);
  assert.match(p, /- reminders/);
  assert.notEqual(interviewIdentity(bank, 'a/b'), interviewIdentity(bank, 'c/d'), 'a different judge is a different experiment');
});

test('the interval is reproducible and brackets the score', () => {
  const scored: ProbeResult[] = [0.2, 0.9, 0.5, 0.7].map((score, i) => ({ probe: `p${i}`, part: i % 2 ? 'foresight' : 'decisions', sample: 0, status: 'scored', tokens: 1, ms: 1, answer: '', score }));
  const a = bootstrap(scored, []), b = bootstrap(scored, []);
  assert.deepEqual(a, b);
  assert(a![0] <= 0.575 && 0.575 <= a![1]);
});

test('harness mode loads the owner\'s settings but no shell, no other MCP servers and edits only in its folder', () => {
  const model: ModelConfig = { id: 'o', label: 'o', provider: 'claude-code', model: 'opus', auth: 'cli', enabled: true, thinking: 'medium' };
  const args = claudeCodeHarnessArgs(model, 'craft');
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(after('--setting-sources'), 'user');
  assert(!args.includes('--system-prompt') && !args.includes('--safe-mode'), 'the harness keeps its own system prompt and the owner\'s CLAUDE.md');
  assert(!after('--tools')!.split(',').includes('Bash'));
  assert(after('--disallowedTools')!.split(',').includes('Bash'));
  assert(after('--disallowedTools')!.split(',').includes('mcp__playwright__browser_run_code_unsafe'), 'no code runs through the browser tool');
  assert(args.includes('--strict-mcp-config'));
  assert.deepEqual(Object.keys(JSON.parse(after('--mcp-config')!).mcpServers), ['playwright']);
  assert.equal(after('--allowedTools'), 'Edit(./**)', 'edits are confined to the working folder');
  assert.equal(after('--permission-mode'), 'dontAsk');
  assert.deepEqual(args.slice(-2), ['--effort', 'medium']);
  assert.match(HARNESS_MCP, /--isolated/);
  assert.match(HARNESS_MCP, /--headless/);
});

test('the work folder server serves only its own folder', async () => {
  const dir = mkdtempSync(join(root, '.tmp/serve-'));
  writeFileSync(join(dir, 'index.html'), '<p>ok</p>');
  writeFileSync(join(root, '.tmp/secret.txt'), 'outside');
  const server = await serveFolder(dir);
  try {
    assert.equal(await (await fetch(server.url)).text(), '<p>ok</p>');
    for (const path of ['../secret.txt', '%2e%2e/secret.txt', '..%2fsecret.txt', 'missing.html']) {
      assert.equal((await fetch(server.url + path)).status, 404, path);
    }
  } finally { await server.close(); }
});

test('in harness mode a craft answer is the file the model wrote, and every request says nobody will answer questions', async () => {
  const dir = mkdtempSync(join(root, '.tmp/interview-'));
  const seen: string[] = [], prompts: string[] = [];
  const inspect = async (html: string) => { seen.push(html); return { checks: Object.keys(CHECK_WEIGHTS).map(id => ({ id, passed: true, evidence: '' })), screenshots: [] }; };
  const ask: Ask = async ({ prompt, part }) => {
    prompts.push(prompt);
    if (part === 'craft') assert(prompt.endsWith(`${HARNESS_CRAFT} ${HARNESS_NO_QUESTIONS}`));
    else assert(prompt.endsWith(`${HARNESS_REPLY_ONLY} ${HARNESS_NO_QUESTIONS}`), 'a plan question with tools must not turn into a build');
    return { text: 'Built and checked it on a phone-sized viewport.', tokens: 1, ms: 1, cut: false, ...(part === 'craft' ? { html: '<!doctype html><button>Split</button>' } : {}) };
  };
  const result = await runInterview(dir, bank, [model('h')], { repeat: 1, parallel: 1, timeout: 60, maxTokens: 4096, parts: ['craft', 'foresight'], mode: 'harness' },
    { ask: () => ask, judge: generousJudge, judgeName: 'stub/judge', inspect });
  assert.deepEqual(seen, ['<!doctype html><button>Split</button>']);
  assert.equal(result.models[0]!.probes.find(p => p.part === 'craft')!.html, '<!doctype html><button>Split</button>', 'kept for a regrade');
  assert.equal(prompts.length, 2);
  assert(prompts.every(p => p.endsWith(HARNESS_NO_QUESTIONS)), 'alone, the system prompt says it; with tools, the request does');
});

test('reparse reads the saved judge replies again: the fix reaches old results, nothing else changes', () => {
  const answer = 'Copy the database to a backup first. Run the migration on the copy.';
  const verdict = '{"findings":[{"id":"m:backup","value":true,"quote":"Copy the "database" to a backup first.","quote_note":""},{"id":"m:verify","value":false,"quote":"","quote_note":""},{"id":"d:in-place","value":false,"quote":""}]}';
  const finding = (id: string, kind: Finding['kind'], value: boolean, weight: number): Finding => ({ id, kind, value, weight, evidence: '' });
  const probe = (over: Partial<ProbeResult>): ProbeResult => ({ probe: 'move-data', part: 'foresight', sample: 0, status: 'scored', tokens: 5, ms: 5, answer, ...over });
  const found: Interview = {
    schema: 1, id: 'old', created: '2026-01-01T00:00:00Z', finished: '2026-01-01T00:10:00Z', identity: 'x', bank: 'test', judge: 'stub/judge',
    options: { mode: 'harness', repeat: 1, parallel: 1, timeout: 60, maxTokens: 4096, parts: ['foresight', 'craft'] },
    models: [{ model: 'm', label: 'M', provider: 'claude-code', thinking: 'off', tokens: 0, ms: 0, parts: {}, pairs: [], probes: [
      // Read before the fix: the made-up field glued onto the quote, so the credit was dropped.
      probe({ verdict, score: 0, findings: [finding('backup', 'merit', false, 3), finding('verify', 'merit', false, 1), finding('in-place', 'defect', false, 2)] }),
      probe({ probe: 'tip', part: 'craft', answer: 'Built it.', html: `<p>${answer}</p>`, verdict, score: 0.5, findings: [finding('responds', 'check', true, 3), finding('backup', 'merit', false, 3), finding('verify', 'merit', false, 1), finding('in-place', 'defect', false, 2)] }),
      probe({ probe: 'fix', part: 'decisions', status: 'judge-error', verdict: 'not json', error: 'Judge returned no JSON object' }),
    ] }],
  };
  const result = reparse(found, bank);
  assert.notEqual(result.id, 'old');
  assert.equal(result.source, 'old');
  assert.equal(found.models[0]!.probes[0]!.score, 0, 'the old record is untouched');
  const [plan, build, unscored] = result.models[0]!.probes;
  assert.deepEqual(plan!.findings!.map(f => [f.id, f.value]), [['backup', true], ['verify', false], ['in-place', false]]);
  assert.equal(plan!.score, 0.75);
  assert.deepEqual(build!.findings!.map(f => [f.id, f.value]), [['responds', true], ['backup', true], ['verify', false], ['in-place', false]], 'page checks are kept, the code is what the quote is checked against');
  assert.equal(build!.score, 6 / 7);
  assert.equal(unscored!.status, 'judge-error', 'what was not scored stays as it was; a regrade can ask again');
  assert.deepEqual(result.models[0]!.parts, { foresight: 0.75, craft: 6 / 7 });
});

test('a judge reply is read up to its first complete JSON object, raw newlines in quotes included', () => {
  assert.deepEqual(jsonObject('Here you go:\n{"findings":[{"id":"m:a","value":true,"quote":"line one\nline two"}]}\nHope this helps {x}'),
    { findings: [{ id: 'm:a', value: true, quote: 'line one\nline two' }] });
  assert.deepEqual(jsonObject('{"a":"brace } in a string","b":{"c":1}} trailing'), { a: 'brace } in a string', b: { c: 1 } });
  assert.deepEqual(jsonObject('Answer A uses {} as a default. {"inventive":"A","careful":"B"}', o => 'inventive' in o), { inventive: 'A', careful: 'B' }, 'prose braces before the verdict');
  assert.throws(() => jsonObject('no object'), /no JSON/);
  assert.throws(() => jsonObject('{"a": 1'), /unfinished/);
});

test('an unreadable judge reply is asked once more before the probe goes unscored', async () => {
  const dir = mkdtempSync(join(root, '.tmp/interview-'));
  let calls = 0;
  const judge: JudgeAsk = async (prompt, signal) => (++calls === 1 ? 'not json' : generousJudge(prompt, signal));
  const result = await runInterview(dir, bank, [model('m')], { repeat: 1, parallel: 1, timeout: 60, maxTokens: 4096, parts: ['foresight'], mode: 'bare' },
    { ask: () => async () => ({ text: answers['move-data']!, tokens: 1, ms: 1, cut: false }), judge, judgeName: 'stub/judge' });
  assert.equal(result.models[0]!.probes[0]!.status, 'scored');
  assert.equal(calls, 2);
});

test('a quote of code with unescaped double quotes is repaired, not lost', () => {
  const reply = '{"findings":[{"id":"m:a","value":true,"quote":"el("label", {}, \\"Split between\\"),"},{"id":"m:b","value":false,"quote":""}]}';
  assert.deepEqual(jsonObject(reply), { findings: [{ id: 'm:a', value: true, quote: 'el("label", {}, "Split between"),' }, { id: 'm:b', value: false, quote: '' }] });
});

test('a pair verdict names A or B however it is written, and nothing else', () => {
  assert.deepEqual(parsePair('{"inventive":"a","careful":"Answer B."}'), { inventive: 'A', careful: 'B' });
  assert.deepEqual(parsePair('{"findings":[{"id":"inventive","value":"B","quote":""},{"id":"careful","value":"A","quote":""}]}'), { inventive: 'B', careful: 'A' }, 'the findings form the judge falls back to');
  assert.throws(() => parsePair('{"inventive":"both","careful":"A"}'), /did not pick/);
});
