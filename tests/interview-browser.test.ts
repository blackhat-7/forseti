import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { findChrome, inspectPage, type PageReport } from '../src/interview-browser.ts';

const skip = findChrome() === undefined ? 'Chrome is not installed' : false;
const root = join(import.meta.dirname, '..', '.tmp');
mkdirSync(root, { recursive: true });
const work = mkdtempSync(join(root, 'interview-browser-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
const inspect = (html: string, timeoutMs?: number) => inspectPage(html, join(work, `page-${n++}`), { timeoutMs });
const check = (report: PageReport, id: string) => {
  const found = report.checks.find((c) => c.id === id);
  assert(found, `check ${id} missing; got ${report.checks.map((c) => c.id).join(', ')}`);
  return found;
};

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

test('a good page passes every check', { skip }, async () => {
  const report = await inspect(`<!doctype html><html><head>${VIEWPORT}</head><body>
    <p id="n">0</p><button style="width:200px;height:80px" onclick="n.textContent = Number(n.textContent) + 1">Add</button>
  </body></html>`);
  assert.deepEqual(report.checks.filter((c) => !c.passed), []);
  assert.deepEqual(report.checks.map((c) => c.id), ['no-errors', 'offline', 'viewport-meta', 'fits-phone', 'tap-targets', 'responds', 'fits-desktop']);
  assert.equal(report.screenshots.length, 3);
  for (const path of report.screenshots) assert(existsSync(path), path);
  assert(!existsSync(join(work, 'page-0', 'profile')), 'profile dir is removed');
});

test('a canvas left at its pixel-buffer size does not fit the phone', { skip }, async () => {
  const report = await inspect(`<!doctype html><html><head>${VIEWPORT}</head><body style="margin:0">
    <canvas width="1170" height="2532"></canvas></body></html>`);
  const fit = check(report, 'fits-phone');
  assert.equal(fit.passed, false);
  assert.match(fit.evidence, /1170x2532/);
});

test('a request to another host is blocked and named', { skip }, async () => {
  const report = await inspect(`<!doctype html><html><head>${VIEWPORT}<script src="https://cdn.example.com/x.js"></script></head><body><button>Go</button></body></html>`);
  const offline = check(report, 'offline');
  assert.equal(offline.passed, false);
  assert.match(offline.evidence, /https:\/\/cdn\.example\.com\/x\.js/);
});

test('a page that throws at load fails no-errors', { skip }, async () => {
  const report = await inspect(`<!doctype html><html><head>${VIEWPORT}</head><body><script>throw new Error('boom at load')</script></body></html>`);
  const errors = check(report, 'no-errors');
  assert.equal(errors.passed, false);
  assert.match(errors.evidence, /boom at load/);
});

test('a page with nothing to tap and no change fails responds', { skip }, async () => {
  const report = await inspect(`<!doctype html><html><head>${VIEWPORT}</head><body><p>Static text</p></body></html>`);
  assert.equal(check(report, 'responds').passed, false);
  assert.equal(check(report, 'tap-targets').passed, true);
});

test('a page that never finishes loading ends in a harness failure, not a throw', { skip }, async () => {
  const report = await inspect('<!doctype html><script>for (;;) {}</script>', 3000);
  const harness = check(report, 'harness');
  assert.equal(harness.passed, false);
  assert.match(harness.evidence, /timed out/);
});

test('a form that needs a name responds once the field is filled, like a person would', { skip }, async () => {
  const report = await inspect(`<!doctype html><html><head>${VIEWPORT}</head><body>
    <form onsubmit="event.preventDefault(); list.insertAdjacentHTML('beforeend', '<li>' + who.value + '</li>')">
      <input id="who" required style="height:44px"><button style="width:200px;height:60px">Add</button></form><ul id="list"></ul>
  </body></html>`);
  const responds = check(report, 'responds');
  assert.equal(responds.passed, true, responds.evidence);
});

test('a native confirm dialog is answered instead of freezing the check', { skip }, async () => {
  const report = await inspect(`<!doctype html><html><head>${VIEWPORT}</head><body>
    <p id="n">0</p><button style="width:200px;height:80px" onclick="if (confirm('Sure?')) n.textContent = 'reset'">Reset</button>
  </body></html>`, 20000);
  assert.equal(report.checks.find((c) => c.id === 'harness'), undefined, JSON.stringify(report.checks));
  assert.equal(check(report, 'responds').passed, true);
});
