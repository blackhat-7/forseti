import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { BrowserActionError, openProjectBrowser, type BrowserObservation } from '../project/browser.ts';

let skip: string | false = false;
try {
  execFileSync('/usr/bin/systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', '/usr/bin/true'], { stdio: 'ignore', timeout: 5000 });
} catch { skip = 'Isolated project-browser checks need the host user systemd manager'; }
if (process.env.FORSETI_REQUIRE_PROJECT_BROWSER === '1' && skip) throw new Error(skip);

const field = (page: BrowserObservation, id: string) => {
  const el = page.elements.find(e => e.id === id);
  assert(el, `Missing ${id}; controls: ${page.elements.map(e => e.id).join(', ')}`);
  return el;
};
const shell = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="screen.css"></head><body><p data-testid="status">loading</p><label for="message">Programme</label><textarea id="message" data-testid="draft"></textarea><select data-testid="venue"><option value="1">First room</option><option value="2">Second room</option></select><button data-testid="save">Save</button><button data-testid="inactive" disabled>Inactive</button><button data-testid="hidden" style="display:none">Hidden</button><p data-testid="saved"></p><script type="module" src="app.js"></script></body></html>';
const initial = {
  'index.html': shell, 'screen.css': 'body { margin:16px; font:16px sans-serif; } button,select,textarea { display:block; margin:8px 0; min-height:40px; max-width:100%; }',
  'app.js': `import {name} from './data.js';
const status = document.querySelector('[data-testid=status]'), draft = document.querySelector('textarea'), venue = document.querySelector('select'), saved = document.querySelector('[data-testid=saved]');
status.textContent = name; saved.textContent = localStorage.getItem('draft') || 'empty';
document.querySelector('[data-testid=save]').onclick = ()=>{localStorage.setItem('draft',draft.value+':'+venue.value);saved.textContent=localStorage.getItem('draft')};
// The browser inspector must not rely on functions that application JS can overwrite.
document.querySelectorAll = () => [];
`, 'data.js': `export const name = 'café 🎵';`,
};

test('browser runs offline modules, real controls and keyboard, captures PNG, and preserves profile across byte-exact replacements', { skip }, async () => {
  const startup = new AbortController();
  const b = await openProjectBrowser(initial, { signal: startup.signal });
  try {
    let page = await b.act({ kind: 'open' });
    assert.equal(field(page, 'status').text, 'café 🎵');
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.blocked, []);
    assert.equal(field(page, 'hidden').visible, false);
    assert.equal(field(page, 'inactive').disabled, true);
    await assert.rejects(b.act({ kind: 'click', target: 'hidden' }), BrowserActionError);
    await assert.rejects(b.act({ kind: 'click', target: 'inactive' }), BrowserActionError);
    await assert.rejects(b.act({ kind: 'click', target: 'absent' }), BrowserActionError);
    await assert.rejects(b.act({ kind: 'open', path: '../index.html' }), BrowserActionError);
    startup.abort();
    assert.equal(b.closed, false, 'startup signal is detached once ready');
    page = await b.act({ kind: 'fill', target: 'Programme', value: '{"event":"Été 🎵"}' });
    assert.equal(field(page, 'draft').value, '{"event":"Été 🎵"}');
    page = await b.act({ kind: 'select', target: 'venue', value: '2' });
    assert.equal(field(page, 'venue').value, '2');
    assert.equal(field(page, 'venue').options?.[1]?.label, 'Second room');
    page = await b.act({ kind: 'press', target: 'save', key: 'Enter' });
    assert.equal(field(page, 'saved').text, '{"event":"Été 🎵"}:2');
    b.replaceFiles({ ...initial, 'data.js': `export const name = 'migration Ω';` });
    page = await b.act({ kind: 'reload' });
    assert.equal(field(page, 'status').text, 'migration Ω', 'reload reads new asset bytes');
    assert.equal(field(page, 'saved').text, '{"event":"Été 🎵"}:2', 'profile data survives version migration');
    page = await b.act({ kind: 'open', viewport: 'phone' });
    assert.equal(page.viewport.width, 390);
    assert.equal(page.overflow, false);
    await b.act({ kind: 'fill', target: 'draft', value: 'touch' });
    page = await b.act({ kind: 'click', target: 'save' });
    assert.equal(field(page, 'saved').text, 'touch:1');
    const png = await b.screenshot();
    assert.equal(Buffer.from(png.slice(0, 8)).toString('hex'), '89504e470d0a1a0a');
    assert.equal(Buffer.from(png).readUInt32BE(16), 390);
    assert.equal(Buffer.from(png).readUInt32BE(20), 844);
    b.replaceFiles({ ...initial, 'screen.css': 'body { min-width:900px; }' });
    assert.equal((await b.act({ kind: 'reload' })).overflow, true);
    assert.throws(() => b.replaceFiles({ ...initial, '../secret.txt': 'no' }), BrowserActionError);
    assert.throws(() => b.replaceFiles({ ...initial, 'big.txt': 'x'.repeat(128 * 1024 + 1) }), BrowserActionError);
    assert.throws(() => b.replaceFiles({ ...initial, 'invalid.txt': '\ud800' }), BrowserActionError);
    assert.equal(field(await b.act({ kind: 'inspect' }), 'saved').text, 'touch:1', 'failed asset updates leave profile and served page intact');
  } finally { await b.close(); }
  assert.equal(b.closed, true);
  const other = await openProjectBrowser(initial);
  try { assert.equal(field(await other.act({ kind: 'open' }), 'saved').text, 'empty', 'another artifact gets a clean profile'); }
  finally { await other.close(); }
});

test('browser refuses host files, host loopback, workers, frames and popups', { skip }, async () => {
  const root = join(import.meta.dirname, '..', '.tmp');
  mkdirSync(root, { recursive: true });
  const work = mkdtempSync(join(root, 'project-browser-adversary-'));
  const marker = 'forbidden-host-marker';
  const secret = join(work, 'secret.txt');
  writeFileSync(secret, marker);
  let hits = 0;
  const host = createServer((_req, res) => { hits++; res.end(marker); });
  host.on('upgrade', (_request, socket) => { hits++; socket.destroy(); });
  await new Promise<void>((resolve, reject) => {
    host.once('error', reject);
    host.listen(0, '127.0.0.1', () => resolve());
  });
  const address = host.address();
  assert(address && typeof address !== 'string');
  const http = `http://127.0.0.1:${address.port}/leak`;
  const ws = `ws://127.0.0.1:${address.port}/leak`;
  const html = `<!doctype html><html><body><p data-testid="evidence"></p><script>
const out=document.querySelector('p');const result=(s)=>{out.textContent+=s+';'};
fetch(${JSON.stringify(`file://${secret}`)}).then(r=>r.text()).then(result,()=>result('file-denied'));
fetch(${JSON.stringify(http)}).then(r=>r.text()).then(result,()=>result('http-denied'));
try {const ws = new WebSocket(${JSON.stringify(ws)});ws.onopen=()=>result('websocket-escaped');ws.onerror=()=>result('ws-denied');}catch{result('ws-denied');}
try {let w=new Worker('worker.js');w.onmessage=e=>result(e.data);w.onerror=()=>result('worker-denied');}catch{result('worker-denied');}
let frame=document.createElement('iframe');frame.src=${JSON.stringify(http)};document.body.append(frame);
let popup=window.open(${JSON.stringify(http)});result(popup?'popup-exists':'popup-denied');
</script></body></html>`;
  const b = await openProjectBrowser({ 'index.html': html, 'worker.js': `postMessage('${marker}')` });
  try {
    let page = await b.act({ kind: 'open' });
    for (let n = 0; n < 5 && !field(page, 'evidence').text.includes('worker-denied'); n++) page = await b.act({ kind: 'inspect' });
    const output = field(page, 'evidence').text;
    for (const expected of ['file-denied','http-denied','ws-denied','worker-denied','popup-denied']) assert(output.includes(expected), output);
    assert(!output.includes(marker));
    assert(!output.includes('websocket-escaped'));
    assert.equal(hits, 0, 'there is no request to the host listener');
    assert(page.blocked.some(entry => /127\.0\.0\.1/.test(entry)), JSON.stringify(page.blocked));
    assert(page.blocked.some(entry => /worker/i.test(entry)), JSON.stringify(page.blocked));
    assert(page.blocked.some(entry => /file:/i.test(entry)), JSON.stringify(page.blocked));
    await assert.rejects(b.act({ kind: 'open', path: `file://${secret}` }), BrowserActionError);
  } finally {
    await b.close();
    await new Promise<void>(resolve => host.close(() => resolve()));
    rmSync(work, { recursive: true, force: true });
  }
});

test('browser scopes have resource caps and browser storage cannot grow without bounds', { skip }, async () => {
  const b = await openProjectBrowser({ 'index.html': `<!doctype html><p data-testid="quota">start</p><script>let n=0;try{for(;n<40;n++)localStorage.setItem('chunk'+n,'x'.repeat(1024*1024));}catch(e){document.querySelector('p').textContent='limited '+e.name+' '+n;}</script>` });
  try {
    const page = await b.act({ kind: 'open' });
    assert.match(field(page, 'quota').text, /^limited QuotaExceededError \d+$/);
    const names = execFileSync('/usr/bin/systemctl', ['--user', 'list-units', '--type=scope', '--state=running', '--no-legend', 'forseti-project-browser-*.scope'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(line => line.trim().split(/\s+/)[0]!);
    assert(names.length > 0, 'browser owns a live systemd scope');
    for (const name of names) {
      const caps = execFileSync('/usr/bin/systemctl', ['--user', 'show', name, '-p', 'MemoryMax', '-p', 'MemorySwapMax', '-p', 'TasksMax', '-p', 'CPUQuotaPerSecUSec'], { encoding: 'utf8' });
      assert.match(caps, /^MemoryMax=1610612736$/m);
      assert.match(caps, /^MemorySwapMax=0$/m);
      assert.match(caps, /^TasksMax=256$/m);
      assert.match(caps, /^CPUQuotaPerSecUSec=2s$/m);
    }
  } finally { await b.close(); }
});

test('cancellation and absolute timeout stop a hung document and permit a new browser', { skip }, async () => {
  for (const abort of [true, false]) {
    const b = await openProjectBrowser({ 'index.html': '<script>for(;;){}</script>' });
    const controller = new AbortController();
    const at = performance.now();
    const timer = abort ? setTimeout(() => controller.abort(), 250) : undefined;
    try {
      await assert.rejects(b.act({ kind: 'open' }, controller.signal), abort ? { name: 'AbortError' } : /Page action timed out/);
      assert(b.closed);
      assert(performance.now() - at < (abort ? 10_000 : 25_000), 'closed within action plus cleanup allowance');
    } finally { clearTimeout(timer); await b.close(); }
  }
  const fresh = await openProjectBrowser({ 'index.html': '<html><body>fresh</body></html>' });
  try { assert.equal((await fresh.act({ kind: 'open' })).text, 'fresh'); }
  finally { await fresh.close(); }
});

test('a confirmed browser cgroup OOM is a candidate resource failure', { skip }, async () => {
  const b = await openProjectBrowser({ 'index.html': `<script>const allocations=[]; for(;;){const bytes=new Uint8Array(64*1024*1024);for(let i=0;i<bytes.length;i+=4096)bytes[i]=1;allocations.push(bytes);}</script>` });
  try {
    await assert.rejects(b.act({ kind: 'open' }), (error: unknown) => error instanceof BrowserActionError && /exceeded isolated memory limit/.test(error.message));
    assert.equal(b.closed, true);
  } finally { await b.close(); }
});

test('phase pause freezes page timers and resumes the same private storage', {skip}, async ()=>{
  const b=await openProjectBrowser({
    'index.html':'<html><body><p data-testid="count">0</p><button data-testid="save">Save</button><script src="app.js"></script></body></html>',
    'app.js':'let n=0; setInterval(()=>{document.querySelector("p").textContent=String(++n)},100); document.querySelector("button").onclick=()=>localStorage.setItem("test","saved");',
  });
  try{
    await b.act({kind:'open'});
    await b.act({kind:'click',target:'save'});
    const before=Number(field(await b.act({kind:'inspect'}),'count').text);
    await b.pause();
    await new Promise(r=>setTimeout(r,1200));
    const after=Number(field(await b.act({kind:'inspect'}),'count').text);
    assert.ok(after-before<8,`timer advanced by ${after-before} during freeze`);
    b.replaceFiles({'index.html':'<html><body><p data-testid="saved"></p><script src="app.js"></script></body></html>','app.js':'document.querySelector("p").textContent=localStorage.getItem("test")'});
    assert.equal(field(await b.act({kind:'reload'}),'saved').text,'saved');
  }finally{await b.close();}
});
