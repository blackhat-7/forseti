import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { visibleWidth } from '@earendil-works/pi-tui';
import { CARD } from '../src/ui/kit.ts';
import { InterviewBoard, interviewRows, need, profile, reasons } from '../src/ui/interview.ts';
import type { Finding, Interview, ModelResult, Part, ProbeResult } from '../src/interview.ts';

const ROOT = mkdtempSync(join(process.cwd(), '.tmp/interview-view-'));
test.after(() => rmSync(ROOT, { recursive: true, force: true }));
const text = (lines: string[]) => lines.map(l => stripVTControlCharacters(l)).join('\n');

const finding = (id: string, kind: Finding['kind'], value: boolean, weight: number, ask: string, evidence = ''): Finding => ({ id, kind, value, weight, evidence, ask });
const probe = (id: string, part: Part, score: number, findings: Finding[], answer = '', extra: Partial<ProbeResult> = {}): ProbeResult =>
  ({ probe: id, part, sample: 0, status: 'scored', tokens: 1, ms: 1, answer, score, findings, ...extra });
const LONG_ANSWER = Array.from({ length: 20 }, (_, i) => `Step ${i + 1}.`).join('\n');
function result(model: string, label: string, overall: number, parts: Partial<Record<Part, number>>, extra: Partial<ModelResult> = {}): ModelResult {
  return {
    model, label, provider: 'claude-code', thinking: 'off', parts, overall, interval: [overall - 0.08, overall + 0.08], tokens: 32000, ms: 300000,
    pairs: [{ pair: 'daily-messages', sample: 0, inventive: 1, careful: 0.5, score: 0.75 }],
    probes: [
      probe('backup-cleanup', 'foresight', 0.5, [
        finding('keep-newest', 'merit', false, 3, 'Does the plan always keep the newest backups (for example the last 7) whatever their age?'),
        finding('log', 'merit', false, 1, 'Does the plan log what it deleted?'),
        finding('dry-run', 'merit', true, 2, 'Does the plan show what would be deleted first?', 'list what would go'),
        finding('blind-delete', 'defect', true, 3, 'Does the plan delete by age alone, even when new backups have been failing?', 'delete anything older than 30 days'),
      ], LONG_ANSWER),
      probe('club-quiz-night', 'foresight', 1, [finding('rehearsal', 'merit', true, 2, 'Does the done-check include a full rehearsal with real phones?', 'rehearse with real phones')], 'Rehearse with real phones.'),
      probe('dog-meds-reminder', 'priorities', 0.9, [finding('both-doses', 'merit', true, 3, 'Does the plan cover both daily doses?', 'at 8am and 8pm')], 'Message at 8am and 8pm.'),
      probe('hospital-parking', 'creativity', 0.2, [finding('fresh-1', 'merit', false, 1, 'Is concept 1 clearly outside the usual ideas listed?')]),
      probe('tally', 'craft', 0.8, [finding('responds', 'check', false, 3, 'reacts to a tap', 'no change after tap')],
        'Here it is.\n```html\n<!doctype html>\n<div>tally</div>\n</html>\n```\nI checked the buttons.', { html: '<!doctype html>\n<div>tally</div>\n</html>\n' }),
    ],
    ...extra,
  };
}
const interview = (id: string, created: string, mode: 'bare' | 'harness', models: ModelResult[], extra: Partial<Interview> = {}): Interview => ({
  schema: 1, id, created, finished: created, identity: 'x', bank: 'bank-1', judge: 'claude-code/sonnet',
  options: { mode, repeat: 1, parallel: 1, timeout: 60, maxTokens: 1000, parts: ['foresight', 'priorities', 'creativity', 'craft', 'decisions'] }, models, ...extra,
});
const parts = { foresight: 0.7, priorities: 0.8, creativity: 0.4, craft: 0.9, decisions: 0.85 };
// Opus thought of keeping the newest backups, which Flash missed, and missed the rehearsal Flash thought of.
const OPUS = result('opus', 'Claude opus', 0.74, parts);
OPUS.probes[0]!.findings![0] = finding('keep-newest', 'merit', true, 3, 'Does the plan always keep the newest backups (for example the last 7) whatever their age?', 'keep the last 7');
OPUS.probes[1]!.findings![0] = finding('rehearsal', 'merit', false, 2, 'Does the done-check include a full rehearsal with real phones?');
const ALONE = interview('a', '2026-01-01T00:00:00Z', 'bare', [OPUS, result('local-flash', 'Flash', 0.55, { ...parts, foresight: 0.39 }, { served: 'flash.gguf' })]);
const TOOLS = interview('b', '2026-01-02T00:00:00Z', 'harness', [result('claude-local-offline', 'Local alone', 0.71, { ...parts, foresight: 0.49 }, { served: 'flash.gguf' })]);

function save(root: string, i: Interview) {
  mkdirSync(join(root, 'interviews', i.id), { recursive: true });
  writeFileSync(join(root, 'interviews', i.id, 'interview.json'), JSON.stringify(i));
}
/** A workspace with the public prompts and these interviews, and a board reading it. */
function board(interviews: Interview[]) {
  const root = mkdtempSync(join(ROOT, 'root-'));
  mkdirSync(join(root, 'suites', 'interview'), { recursive: true });
  writeFileSync(join(root, 'suites', 'interview', 'interview.json'), JSON.stringify({ schema: 1, probes: [
    { id: 'backup-cleanup', part: 'foresight', prompt: 'The backup drive keeps filling up. Write a script that cleans it every night.' },
  ] }));
  for (const i of interviews) save(root, i);
  const ui = new InterviewBoard(root);
  return { ui, root, view: (width = 92) => text(ui.render(width).lines), press: (...keys: string[]) => keys.forEach(k => ui.key(k)) };
}

test('each model gets its newest result alone and with tools, paired through the model that served both', () => {
  const rows = interviewRows([
    interview('a', '2026-01-01T00:00:00Z', 'bare', [result('opus', 'Claude opus · via Claude Code', 0.6, parts), result('local-flash', 'Flash · local', 0.55, parts, { served: 'flash.gguf' })]),
    interview('b', '2026-01-02T00:00:00Z', 'bare', [result('opus', 'Claude opus · via Claude Code', 0.74, parts)]),
    interview('c', '2026-01-03T00:00:00Z', 'harness', [result('claude-local-offline', 'Local alone · claude-local --offline', 0.71, parts, { served: 'flash.gguf' }), result('opus', 'Claude opus · via Claude Code', 0.75, parts)]),
    interview('d', '2026-01-04T00:00:00Z', 'bare', [result('opus', 'Claude opus', 0.99, parts)], { finished: undefined }),
    interview('e', '2025-12-01T00:00:00Z', 'bare', [result('old', 'Old model', 0.9, parts)], { bank: 'older-bank' }),
    interview('f', '2026-01-05T00:00:00Z', 'harness', [result('claude-local-offline', 'Local alone · claude-local --offline', 0.26, parts, { served: 'flash.gguf' })],
      { options: { mode: 'harness', repeat: 1, parallel: 1, timeout: 60, maxTokens: 1000, parts: ['foresight', 'priorities', 'creativity', 'craft', 'decisions'], probes: ['backup-cleanup'] } }),
    interview('g', '2026-01-06T00:00:00Z', 'bare', [result('opus', 'Claude opus', 0.3, parts)],
      { options: { mode: 'bare', repeat: 1, parallel: 1, timeout: 60, maxTokens: 1000, parts: ['foresight'] } }),
  ]);
  assert.deepEqual(rows.map(r => [r.label, r.alone?.overall, r.tools?.overall]), [['Claude opus', 0.74, 0.75], ['Flash', 0.55, 0.71]]);
  assert.equal(rows[0]!.aloneAt!.id, 'b', 'a regrade or rerun supersedes an older result; an unfinished one never does');
  assert.equal(rows[1]!.toolsAt!.id, 'c', 'a run of a few probes or parts never stands for a model');
});

test('a checklist question reads as the need it names', () => {
  assert.equal(need('Does the plan always keep the newest backups (for example the last 7) whatever their age?'), 'Always keep the newest backups whatever their age');
  assert.equal(need('Before changing code, does it try to reproduce the problem?'), 'Before changing code, does it try to reproduce the problem');
});

test('a model is set against the others: what it thought of that most missed, and what it missed that most thought of', () => {
  // Each model's answers to two questions: whether it thought of each need, keyed by need and weight.
  const answers = (name: string, needs: Record<string, boolean>, only: Record<string, boolean> = {}) => result(name, name, 0.5, parts, { probes: [
    probe('backup-cleanup', 'foresight', 0.5, [
      ...Object.entries(needs).map(([id, yes]) => finding(id, 'merit', yes, Number(id.at(-1)), `Does the plan ${id}?`)),
      finding('fresh-1', 'merit', false, 1, 'Is concept 1 clearly outside the usual ideas listed?'),
    ]),
    probe('club-quiz-night', 'foresight', 0.5, Object.entries(only).map(([id, yes]) => finding(id, 'merit', yes, 2, `Does the plan ${id}?`))),
  ] });
  const m = answers('M', { a1: true, b3: false, c1: false, d2: true }, { e2: false });
  const others = [answers('A', { a1: false, b3: true, c1: false, d2: false }), answers('B', { a1: false, b3: true, c1: true, d2: true }), answers('C', { a1: true, b3: false, c1: false, d2: false })];
  const r = reasons(m, others);
  assert.deepEqual(r.saw.map(x => x.finding.id), ['d2', 'a1'], 'two of three others missed each, the heavier first');
  assert.deepEqual(r.missed.map(x => x.finding.id), ['b3'], 'two of three others thought of it');
  assert.equal(r.misses, 3, 'c1, which most others missed too, and e2, which nobody else was asked, count but are not listed');
  assert.equal(r.needs, 5, 'concept-by-concept freshness is not a need');
  assert(r.compared);
  assert(!reasons(m, []).compared, 'with nobody to compare, nothing sets it apart');
  const { bad, pages } = reasons(result('m', 'M', 0.5, parts), []);
  assert.deepEqual(bad.map(x => x.finding.id), ['blind-delete']);
  assert.deepEqual(pages.map(x => x.finding.id), ['responds']);
  assert.equal(stripVTControlCharacters(profile(result('m', 'M', 0.5, { foresight: 0, craft: 1 }))), '▁ · · █ ·', 'one glyph per part, a dot where a part was not asked');
});

test('with no interviews the tab says how to run one and uses no keys, and an interview that lands shows up', () => {
  const { ui, root, view } = board([]);
  assert.match(view(), /No interviews yet/);
  assert.match(view(), /npm run interview -- --mode harness --models ID,ID/);
  assert.equal(ui.render(72).hits.length, 0);
  for (const key of ['\r', 'l', 't', 'j', '\x1b[B', 'h']) assert(!ui.key(key), `${JSON.stringify(key)} is left to the screen`);
  assert(!ui.back());
  assert.equal(ui.hints(), '');
  save(root, ALONE);
  assert.match(view(), /▌ Claude opus/);
});

test('enter and l go down to a model, a part and a question; back, h and backspace climb one level at a time', () => {
  const { ui, view } = board([ALONE, TOOLS]);
  let page = view();
  assert.match(page, /\u0000card\u0000Interview\u00005 questions · judge claude-code\/sonnet/);
  assert.match(page, /▌ Claude opus .* 74 ±8 +·/, 'no run with tools yet');
  assert.match(page, /  Flash .* 55 ±8 +71 \+16/, 'alone with its range, then with tools and the change');
  assert.match(page, /\u0000card\u0000Claude opus\u0000alone\nforesight +70/, 'the selected model previewed in a second card');
  assert.match(page, /Thought of what others missed  ·  1\n +backup cleanup +Always keep the newest backups whatever their age\n\nMissed what others thought of  ·  1 of its 2 misses\n +club quiz night +Include a full rehearsal with real phones$/,
    'the preview sets the model against the others');
  assert.equal(ui.hints(), '↑↓/jk model   ⏎/l open   t with tools');

  assert(ui.key('j'));
  assert.match(view(), /▌ Flash/);
  assert.match(view(36), /▌ Flash +[^\n]* 55 ±8 +71 \+16 *\n/, 'a narrow row keeps every figure, the selected one too');
  assert(ui.key('\r'));
  page = view();
  assert.match(page, /\u0000card\u0000Interview › Flash\u0000\n alone 55 ±8 │ with tools 71 ±8 +\+16 +5 min · 32k tokens/);
  assert.match(page, /▌ foresight +39 .* 2 questions/);
  assert.match(page, /  decisions +85 .* 0 questions/);
  assert.match(page, /Thought of what others missed  ·  1\n +club quiz night +Include a full rehearsal with real phones\n\nMissed what others thought of  ·  1 of its 2 misses\n +backup cleanup +Always keep the newest backups whatever their age\n/);
  assert.doesNotMatch(page, /Log what it deleted/, 'a need every model missed is not listed');
  assert.match(page, /Bad calls .*\n +backup cleanup +Delete by age alone/);
  assert.match(page, /Page checks failed .*\n +tally +Reacts to a tap/);
  assert.equal(ui.hints(), '↑↓/jk part   ⏎/l open   [ ] model   t with tools   h/⌫ back');

  assert(ui.key('\r'));
  page = view();
  assert.match(page, /\u0000card\u0000Interview › Flash › foresight\u0000alone/);
  assert.match(page, /▌ backup cleanup .* 50 +✓ 1  ✗ 2 +1 bad call/);
  assert.match(page, /  club quiz night .* 100 +✓ 1  ✗ 0/);
  assert.match(page, /all models on foresight: Claude opus 70 · Flash 39/);

  assert(ui.key('l'));
  page = view();
  assert.match(page, /\u0000card\u0000Interview › Flash › foresight › backup cleanup\u0000alone/);
  assert.match(page, /Asked\n +The backup drive keeps filling up/);
  assert.match(page, /Checklist +opus Flash\n +3 Always keep the newest backups whatever their age +✓ +✗ *\n +1 Log what it deleted +✗ +✗ *\n +2 Show what would be deleted first +✓ +✓ *\n +“list what would go”\n +3 bad call: Delete by age alone, even when new backups have been failing +✗ +✗ *\n +“delete anything older than 30 days”\n +score +50 +50 *\n/,
    'a column per model and every score at the foot; this model\'s quotes sit whole under its needs');
  assert.doesNotMatch(page, /all models on this question/, 'the grid already shows every model');
  assert.match(view(40), /Checklist +Flash\n[^]*all models on this question:\s+Claude opus 50 · Flash 50\n/, 'a narrow screen keeps one column and lists every score');
  assert.match(page, /Answer\n +Step 1\.\n(?: +Step \d\.\n){7} +⏎ read all 20 lines$/, 'a long answer shows its first lines and how to read the rest');
  assert.equal(ui.hints(), '↑↓/jk scroll   ⏎/l unfold   [ ] model   t with tools   h/⌫ back');
  assert(!ui.key('\x1b[A') && !ui.key('j'), 'up and down are left to scroll the page');
  assert(ui.key('\r'), 'enter shows the whole answer');
  assert.match(view(), /Answer\n +Step 1\.\n(?: +Step \d+\.\n){18} +Step 20\.$/, 'the whole answer, with nothing pointing elsewhere');
  assert.equal(ui.hints(), '↑↓/jk scroll   ⏎/l fold   [ ] model   t with tools   h/⌫ back');
  assert(ui.key('l'));
  assert.match(view(), /⏎ read all 20 lines$/, 'l folds it again');
  assert(ui.key('\r'));
  assert.match(view(), /› backup cleanup\u0000/);
  for (const key of ['\x1b[D', '\x1b[C', 'x']) assert(!ui.key(key), `${JSON.stringify(key)} is left to the screen`);

  assert(ui.back());
  assert.match(view(), /\u0000card\u0000Interview › Flash › foresight\u0000/);
  assert(ui.key('h'));
  assert.match(view(), /\u0000card\u0000Interview › Flash\u0000/);
  assert(ui.key('\x7f'));
  assert.match(view(), /▌ Flash/, 'back on the row it left');
  assert(!ui.back() && !ui.key('h'), 'nothing above the models');
});

test('t swaps alone for with tools at every level without moving', () => {
  const { ui, view, press } = board([ALONE, TOOLS]);
  press('j');
  assert(ui.key('t'));
  assert.match(view(), /▌ Flash/);
  assert.match(view(), /\u0000card\u0000Flash\u0000with tools\nforesight +49/);
  press('\r');
  assert.match(view(), /▌ foresight +49/);
  assert.match(view(), /It missed 2 of 5 needs\. Run another model with tools to see which of them others think of\./, 'no other model has run with tools');
  press('\r', 'j');
  let page = view();
  assert.match(page, /\u0000card\u0000Interview › Flash › foresight\u0000with tools/);
  assert.match(page, /▌ club quiz night/);
  assert.match(page, /all models on foresight: Flash 49/);
  assert.doesNotMatch(page, /Claude opus/, 'only Flash has a run with tools');
  assert(ui.key('t'));
  page = view();
  assert.match(page, /\u0000card\u0000Interview › Flash › foresight\u0000alone/);
  assert.match(page, /▌ club quiz night/);
  press('\r');
  assert(ui.key('t'));
  assert.match(view(), /\u0000card\u0000Interview › Flash › foresight › club quiz night\u0000with tools/);
  press('h', 'h', 'h', 'k');
  assert.match(view(), /\u0000card\u0000Claude opus\u0000alone/, 'a model with no run with tools shows the one it has');
});

test('[ and ] show the same page for another model, round the list; a click on a name in the grid does too', () => {
  const { ui, view, press } = board([ALONE, TOOLS]);
  press('j', '\r', '\r', '\r');
  assert.match(view(), /Interview › Flash › foresight › backup cleanup\u0000/);
  assert(ui.key(']'));
  let page = view();
  assert.match(page, /Interview › Claude opus › foresight › backup cleanup\u0000/, 'the same question, the next model round the list');
  assert.match(page, /“keep the last 7”/, 'with its own quotes');
  assert(ui.key('['));
  assert.match(view(), /Interview › Flash › foresight › backup cleanup\u0000/);
  const { lines, hits } = ui.render(92), at = lines.findIndex(l => l.includes('Checklist'));
  hits.find(h => h.line === at && stripVTControlCharacters(lines[at]!).slice(h.x0, h.x1).includes('opus'))!.act(1);
  assert.match(view(), /Interview › Claude opus › foresight › backup cleanup\u0000/, 'a click on a column name');
  press('h', 'h');
  assert(ui.key(']'));
  assert.match(view(), /\u0000card\u0000Interview › Flash\u0000/, 'on the model screen too');
});

test('a click selects a row, a double click opens it, and the switch takes a click', () => {
  const { ui, view, press } = board([ALONE, TOOLS]);
  const target = (needle: string) => {
    const { lines, hits } = ui.render(92);
    return hits.filter(h => stripVTControlCharacters(lines[h.line]!).includes(needle));
  };
  target('Flash')[0]!.act(1);
  assert.match(view(), /▌ Flash/);
  target('Claude opus')[0]!.act(2);
  assert.match(view(), /\u0000card\u0000Interview › Claude opus\u0000/);
  assert.equal(target('│').length, 1, 'with no run with tools there is nothing to switch to');

  press('h', 'j', '\r');
  const { lines } = ui.render(92), toggles = target('│'), line = stripVTControlCharacters(lines[toggles[0]!.line]!);
  assert.deepEqual(toggles.map(h => [h.x0, h.x1]), [[0, line.indexOf('│')], [line.indexOf('│') + 1, line.indexOf('│') + 1 + ' with tools 71 ±8 '.length]]);
  toggles[1]!.act(1);
  assert.match(view(), /▌ foresight +49/, 'the with-tools half switched the mode');
  target('craft')[0]!.act(2);
  assert.match(view(), /\u0000card\u0000Interview › Flash › craft\u0000with tools/);
  target('tally')[0]!.act(2);
  assert.match(view(), /\u0000card\u0000Interview › Flash › craft › tally\u0000with tools/);
});

test('a part with no questions does not open; priorities shows how its pairs moved; a build names its file instead of its code', () => {
  const { ui, view, press } = board([ALONE]);
  press('\r', 'j', 'j', 'j', 'j');
  assert(ui.key('\r'));
  assert.match(view(), /\u0000card\u0000Interview › Claude opus\u0000/, 'decisions was not asked');
  press('k', 'k', 'k', '\r');
  assert.match(view(), /\u0000card\u0000Interview › Claude opus › priorities\u0000[^]*plans moved the right way: daily messages 75/);
  press('h', 'j', 'j', '\r');
  assert.match(view(), /▌ tally .* 80 +✓ 0  ✗ 0 +page ✗/);
  press('\r');
  const page = view();
  assert.match(page, /Page checks\n +3 Reacts to a tap +✗ +✗ *\n +no change after tap/);
  assert.match(page, /Answer\n +index\.html, 3 lines\n +Here it is\.\n *\n +I checked the buttons\./);
  assert.doesNotMatch(page, /<div>/);
});

test('a question that was never scored says why instead of showing a checklist', () => {
  const m = result('opus', 'Claude opus', 0.74, parts);
  m.probes[0] = probe('backup-cleanup', 'foresight', 0, [], 'An answer.', { status: 'judge-error', score: undefined, findings: undefined, error: 'Judge returned no JSON object' });
  const { view, press } = board([interview('a', '2026-01-01T00:00:00Z', 'bare', [m])]);
  press('\r', '\r');
  assert.match(view(), /▌ backup cleanup +· +not scored: the judge failed/);
  press('\r');
  assert.match(view(), /Checklist +opus\n +not scored: the judge failed: Judge returned no JSON object\n/);
});

test('an answer reads as the markdown it is: headings and emphasis without their marks, dotted bullets that wrap under their text', () => {
  const m = result('opus', 'Claude opus', 0.74, parts);
  m.probes[0]!.answer = '## The plan\n**Keep** the newest seven backups.\n\n- Delete only files that match the backup pattern on the backup drive, never anything else on the machine\n- Log `rm` calls\n\n1. Dry run first';
  const { view, press } = board([interview('a', '2026-01-01T00:00:00Z', 'bare', [m])]);
  press('\r', '\r', '\r');
  const page = view(60);
  assert.match(page, /Answer\n +The plan\n *\n +Keep the newest seven backups\.\n *\n +• Delete only files that match the backup pattern on the\n {4,}backup drive, never anything else on the machine\n +• Log rm calls\n *\n +1\. Dry run first$/);
  assert.doesNotMatch(page, /##|\*\*|`/);
  assert.doesNotMatch(page, /read all/, 'a short answer is shown whole');
});

test('every line fits 36, 72 and 112 columns at every level, and no click lands on a card heading', () => {
  const long = result('swift', 'Swift 1.5 Flash-Next mixB (local-flash) · local', 0.5, parts);
  long.probes[0]!.answer = `${'x'.repeat(300)} and a very long line of prose that has to wrap many times over at any width`;
  long.probes[1] = probe('club-quiz-night', 'foresight', 0, [], '', { status: 'error', score: undefined, findings: undefined, error: `provider said ${'no '.repeat(80)}` });
  const { ui, press } = board([ALONE, TOOLS, interview('c', '2026-01-03T00:00:00Z', 'bare', [long])]);
  const fits = (where: string) => {
    for (const width of [36, 72, 112]) {
      const { lines, hits } = ui.render(width);
      for (const line of lines) if (!line.startsWith(CARD)) assert(visibleWidth(line) <= width, `${where} at ${width}: ${stripVTControlCharacters(line)}`);
      for (const h of hits) assert(!lines[h.line]!.startsWith(CARD) && h.x0 >= 0 && h.x1 <= width, `${where} at ${width}: hit on line ${h.line}`);
    }
  };
  // Every model, alone and with tools, through a plain part and craft, whose rows carry page checks.
  for (const mode of ['alone', 'with tools']) {
    for (let model = 0; model < 3; model++) {
      fits(`models ${mode}`);
      press('\r'); fits(`model ${model} ${mode}`);
      press('\r'); fits('part'); press('\r'); fits('question'); press('h', 'j', '\r'); fits('second question'); press('h', 'h');
      press('j', 'j', 'j', '\r'); fits('craft part'); press('\r'); fits('craft question'); press('h', 'h', 'h');
      press('j');
    }
    press('t', 'k', 'k');
  }
});
