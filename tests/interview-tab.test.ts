import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { visibleWidth } from '@earendil-works/pi-tui';
import { Dashboard } from '../src/tui.ts';
import { DEFAULT_JUDGE } from '../src/config.ts';
import type { Interview, ModelResult } from '../src/interview.ts';
import type { Config } from '../src/types.ts';

const root = mkdtempSync(join(process.cwd(), '.tmp/interview-tab-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

function model(id: string, label: string, overall: number, served?: string): ModelResult {
  return {
    model: id, label, provider: 'claude-code', thinking: 'off', pairs: [], tokens: 30000, ms: 240000, overall, interval: [overall - 0.07, overall + 0.07],
    parts: { foresight: overall - 0.1, priorities: overall, creativity: overall - 0.2, craft: overall + 0.1, decisions: overall },
    probes: [{ probe: 'backup-cleanup', part: 'foresight', sample: 0, status: 'scored', tokens: 1, ms: 1, score: 0.5,
      answer: 'Keep the newest seven backups and log every deletion.',
      findings: [
        { id: 'keep-newest', kind: 'merit', value: true, weight: 3, evidence: 'Keep the newest seven backups', ask: 'Does the plan always keep the newest backups whatever their age?' },
        { id: 'alert', kind: 'merit', value: false, weight: 2, evidence: '', ask: 'Does the plan alert someone when backups stop arriving?' },
      ] }],
    ...(served ? { served } : {}),
  };
}
function save(i: Interview) {
  mkdirSync(join(root, 'interviews', i.id), { recursive: true });
  writeFileSync(join(root, 'interviews', i.id, 'interview.json'), JSON.stringify(i));
}
const options = { repeat: 1, parallel: 1, timeout: 60, maxTokens: 1000, parts: ['foresight', 'priorities', 'creativity', 'craft', 'decisions'] as Interview['options']['parts'] };
save({ schema: 1, id: 'a', created: '2026-01-01T00:00:00Z', finished: '2026-01-01T00:10:00Z', identity: 'x', bank: 'b', judge: 'claude-code/sonnet', options: { ...options, mode: 'bare' },
  models: [model('opus', 'Claude opus', 0.74), model('flash', 'Flash', 0.55, 'flash.gguf')] });
save({ schema: 1, id: 'b', created: '2026-01-02T00:00:00Z', finished: '2026-01-02T00:10:00Z', identity: 'x', bank: 'b', judge: 'claude-code/sonnet', options: { ...options, mode: 'harness' },
  models: [model('claude-local-offline', 'Local alone', 0.71, 'flash.gguf')] });

function dashboard(scroll: { resets: number; by: number[] } = { resets: 0, by: [] }) {
  const app = {
    root, version: 1, catalog: [], runs: [], localModels: undefined,
    config: { schema: 1, suite: 'suite', models: [], disabledTests: [], removedTests: [], judge: { ...DEFAULT_JUDGE }, local: { url: '' } } as Config,
    suite: { schema: 1, id: 'suite', title: 'Suite', tasks: [] },
    leaderboard: () => null, leaderboards: () => [], authFor: () => ({ mode: 'pi', billing: 'subscription', ready: true, note: '' }),
    persist() {}, async refresh() {}, async probeLocal() { return []; }, setLocalUrl() {}, addModel() {}, addTest() {},
    run: () => new Promise(() => {}), compare: () => '', exportReport: () => '',
  };
  let exits = 0;
  const ui = new Dashboard(app as never, () => {}, () => { exits++; }, () => 40, () => { scroll.resets++; }, lines => scroll.by.push(lines));
  const text = (width = 120) => ui.render(width).map(l => stripVTControlCharacters(l)).join('\n');
  return { ui, text, get exits() { return exits; } };
}

test('Interview is the second tab, next to Home, and fits 40, 80 and 120 columns at every level', () => {
  const d = dashboard();
  d.ui.handleInput('2');
  const check = () => { for (const width of [40, 80, 120]) assert(d.ui.render(width).every(r => visibleWidth(r) <= width), `${width} columns`); };
  assert.match(d.text(), / Home +Interview +Live /);
  assert.match(d.text(), /Claude opus/);
  assert.match(d.text(), /Flash/);
  check();
  for (const _ of [1, 2, 3]) { d.ui.handleInput('\r'); check(); }
  assert.match(d.text(), /backup cleanup/i, 'down to one question');
});

test('esc climbs one level at a time and quits only from the top', () => {
  const d = dashboard();
  d.ui.handleInput('2');
  const top = d.text();
  d.ui.handleInput('\r');
  assert.notEqual(d.text(), top, 'enter opens the model');
  assert.match(d.text(), /Interview › /, 'a breadcrumb says where you are');
  assert.match(d.text(), /esc · q +back/, 'the footer says esc goes back, not that it quits');
  d.ui.handleInput('\x1b');
  assert.equal(d.exits, 0, 'esc went back a level instead of quitting');
  assert.doesNotMatch(d.text(), /Interview › /);
  d.ui.handleInput('\x1b');
  assert.equal(d.exits, 1, 'at the top, esc quits as everywhere else');
});

test('t switches alone and with tools, and the footer names the keys of each level', () => {
  const d = dashboard();
  d.ui.handleInput('2');
  d.ui.handleInput('\x1b[B');
  d.ui.handleInput('\r');
  const alone = d.text();
  d.ui.handleInput('t');
  assert.notEqual(d.text(), alone, 'the view changed to the with-tools result');
  assert.match(d.text(), /⏎|enter|open/i);
  assert.match(d.text(), /t +alone/);
});

test('on a question, up and down scroll the page; every new page starts at its top, unfolding an answer keeps the place', () => {
  const scroll = { resets: 0, by: [] as number[] };
  const d = dashboard(scroll);
  d.ui.handleInput('2');
  d.ui.handleInput('j');
  assert.deepEqual(scroll.by, [], 'on a list the keys move the selection');
  for (const _ of [1, 2, 3]) d.ui.handleInput('\r');
  assert.match(d.text(), /Interview › .*backup cleanup/);
  const resets = scroll.resets;
  for (const k of ['j', '\x1b[B', 'k', '\x1b[A']) d.ui.handleInput(k);
  assert.deepEqual(scroll.by, [1, 1, -1, -1]);
  d.ui.handleInput('\r');
  assert.equal(scroll.resets, resets, 'unfolding the answer keeps the place');
  d.ui.handleInput('h');
  assert.equal(scroll.resets, resets + 1, 'back on the part, the page starts at its top');
});
