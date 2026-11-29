import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type PageCheck = { id: string; passed: boolean; evidence: string };
export type PageReport = { checks: PageCheck[]; screenshots: string[] };

const CHROME_NAMES = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser'];

export function findChrome(): string | undefined {
  const dirs = [...(process.env.PATH ?? '').split(':').filter(Boolean), '/usr/bin'];
  for (const name of CHROME_NAMES) {
    for (const dir of dirs) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
  }
  return undefined;
}

type Params = Record<string, unknown>;
type Listener = (params: any) => void;

// A minimal flat-session CDP client over Node's global WebSocket.
class Cdp {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Listener[]>();
  private ws: WebSocket;
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id !== undefined) {
        const call = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) call?.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else call?.resolve(msg.result);
      } else {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      }
    };
    ws.onclose = () => {
      for (const call of this.pending.values()) call.reject(new Error('DevTools connection closed'));
      this.pending.clear();
    };
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      ws.onopen = () => res(new Cdp(ws));
      ws.onerror = () => rej(new Error(`cannot connect to ${url}`));
    });
  }

  send(method: string, params: Params = {}, sessionId?: string): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  on(method: string, fn: Listener): void {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn]);
  }

  once(method: string): Promise<any> {
    return new Promise((resolve) => {
      const fn: Listener = (params) => {
        this.listeners.set(method, (this.listeners.get(method) ?? []).filter((f) => f !== fn));
        resolve(params);
      };
      this.on(method, fn);
    });
  }

  close(): void {
    this.ws.onclose = null;
    this.ws.close();
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Shared in-page helper: a box with area that is not hidden.
const VISIBLE = `const visible = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };`;

// Sizes are checked against the emulated device, not innerWidth: a page wider than the
// device makes a mobile viewport zoom out, which grows innerWidth and hides the overflow.
const MEASURE_FIT = `(() => { ${VISIBLE}
  const canvases = [...document.querySelectorAll('canvas')].filter(visible).map((c) => { const r = c.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
  return { scrollWidth: document.documentElement.scrollWidth, canvases };
})()`;

const MEASURE_TAPS = `(() => { ${VISIBLE}
  const els = [...document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [onclick]')]
    .filter((e) => !(e instanceof HTMLInputElement && e.type === 'hidden') && visible(e))
    .map((e) => { const r = e.getBoundingClientRect(); return { tag: e.tagName.toLowerCase(), w: Math.round(r.width), h: Math.round(r.height) }; });
  return els;
})()`;

// A real user types before pressing Add: fill empty fields, then offer the largest on-screen
// buttons (and a canvas) in turn. A button that needs input is not a dead page.
const PREPARE_TAPS = `(() => { ${VISIBLE}
  for (const e of document.querySelectorAll('input:not([type]), input[type=text], input[type=number], input[type=search], textarea')) {
    if (visible(e) && !e.value) { e.value = e.type === 'number' ? '3' : 'Test'; e.dispatchEvent(new Event('input', { bubbles: true })); }
  }
  const onScreen = (r) => r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
  const boxes = (sel) => [...document.querySelectorAll(sel)].filter(visible).map((e) => e.getBoundingClientRect()).filter(onScreen)
    .sort((a, b) => b.width * b.height - a.width * a.height);
  const points = [...boxes('button, [role=button], a[href]').slice(0, 4), ...boxes('canvas').slice(0, 1)].map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));
  return points.length ? points : [{ x: innerWidth / 2, y: innerHeight / 2 }];
})()`;

const WATCH = `(() => {
  window.__mutations = 0;
  new MutationObserver((list) => { window.__mutations += list.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
})()`;

function fitCheck(id: string, m: { scrollWidth: number; canvases: { w: number; h: number }[] }, width: number, height: number): PageCheck {
  const bad = m.canvases.filter((c) => c.w > width + 1 || c.h > height + 1);
  const passed = m.scrollWidth <= width + 1 && bad.length === 0;
  const sizes = m.canvases.map((c) => `${c.w}x${c.h}`).join(', ') || 'none';
  return { id, passed, evidence: `scrollWidth ${m.scrollWidth}, device ${width}x${height}, canvases: ${sizes}` };
}

export async function inspectPage(html: string, outDir: string, opts: { chrome?: string; timeoutMs?: number } = {}): Promise<PageReport> {
  const dir = resolve(outDir);
  const checks: PageCheck[] = [];
  const screenshots: string[] = [];
  const errors: string[] = [];
  const blocked: string[] = [];
  let chrome: ChildProcess | undefined;
  let cdp: Cdp | undefined;
  let exited: Promise<void> | undefined;
  const ms = opts.timeoutMs ?? 30000;
  let timer: NodeJS.Timeout | undefined;

  const run = async () => {
    const exe = opts.chrome ?? findChrome();
    if (!exe) throw new Error('Chrome not found');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), html);
    const pageUrl = pathToFileURL(join(dir, 'index.html')).href;
    // Own process group, so one kill reaches Chrome's renderer and helper processes.
    chrome = spawn(exe, [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(dir, 'profile')}`,
      '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio',
      '--disable-background-networking', 'about:blank',
    ], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const proc = chrome;
    exited = new Promise((r) => proc.once('exit', () => r()));
    const wsUrl = await new Promise<string>((res, rej) => {
      let log = '';
      proc.stderr!.on('data', (d) => {
        log += d;
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(log);
        if (m) res(m[1]!);
      });
      proc.once('exit', (code) => rej(new Error(`Chrome exited (${code}) before DevTools came up: ${log.trim().slice(-500)}`)));
      proc.once('error', rej);
    });

    const c = (cdp = await Cdp.connect(wsUrl));
    const { targetId } = await c.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method: string, params: Params = {}) => c.send(method, params, sessionId);
    const evaluate = async (expression: string) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(`page evaluation failed: ${r.exceptionDetails.text}`);
      return r.result.value;
    };
    const shot = async (name?: string): Promise<string> => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      if (name) {
        const path = join(dir, name);
        writeFileSync(path, Buffer.from(data, 'base64'));
        screenshots.push(path);
      }
      return data;
    };
    const load = async (action: () => Promise<unknown>, settleMs: number) => {
      const loaded = c.once('Page.loadEventFired');
      await action();
      await loaded;
      await sleep(settleMs);
    };

    c.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails;
      errors.push(d.exception?.description ?? d.text);
    });
    c.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') errors.push(`console.error: ${p.args.map((a: any) => a.value ?? a.description).join(' ')}`);
    });
    // Blocked network loads also log here; the offline check already reports them.
    c.on('Log.entryAdded', (p) => {
      if (p.entry.level === 'error' && p.entry.source !== 'network') errors.push(`log: ${p.entry.text}`);
    });
    // alert, confirm and prompt block the page until answered; a person would answer them.
    c.on('Page.javascriptDialogOpening', () => { send('Page.handleJavaScriptDialog', { accept: true, promptText: 'Test' }).catch(() => {}); });
    c.on('Fetch.requestPaused', (p) => {
      const { requestId, request } = p;
      const url: string = request.url;
      const allowed = url.split('#')[0] === pageUrl || url.startsWith('data:') || url.startsWith('blob:');
      if (!allowed) blocked.push(url);
      (allowed ? send('Fetch.continueRequest', { requestId }) : send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })).catch(() => {});
    });
    for (const domain of ['Runtime', 'Log', 'Page']) await send(`${domain}.enable`);
    await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

    // Phone pass.
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await load(() => send('Page.navigate', { url: pageUrl }), 1500);
    await shot('phone-start.png');

    const hasViewport = await evaluate(`[...document.querySelectorAll('meta[name=viewport]')].some((m) => (m.content ?? '').includes('width=device-width'))`);
    const fit = await evaluate(MEASURE_FIT);
    const taps: { tag: string; w: number; h: number }[] = await evaluate(MEASURE_TAPS);
    const small = taps.filter((t) => t.w < 36 || t.h < 36);
    const smallest = taps.reduce((a, t) => (Math.min(t.w, t.h) < Math.min(a.w, a.h) ? t : a), taps[0]!);

    const points: { x: number; y: number }[] = await evaluate(PREPARE_TAPS);
    await sleep(300);
    await evaluate(WATCH);
    let mutations = 0, after = await shot(), tapped = 0;
    const baseline = after;
    for (const point of points) {
      tapped++;
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
      }
      await sleep(600);
      mutations = await evaluate('window.__mutations');
      after = await shot();
      if (mutations > 0 || after !== baseline) break;
    }
    writeFileSync(join(dir, 'phone-after-tap.png'), Buffer.from(after, 'base64'));
    screenshots.push(join(dir, 'phone-after-tap.png'));

    checks.push({ id: 'no-errors', passed: errors.length === 0, evidence: errors[0] ?? 'none' });
    checks.push({ id: 'offline', passed: blocked.length === 0, evidence: blocked.length ? blocked.join(', ') : 'none' });
    checks.push({ id: 'viewport-meta', passed: hasViewport, evidence: hasViewport ? 'width=device-width present' : 'no <meta name="viewport"> with width=device-width' });
    checks.push(fitCheck('fits-phone', fit, 390, 844));
    checks.push({
      id: 'tap-targets', passed: small.length === 0,
      evidence: taps.length ? `${taps.length} interactive, ${small.length} under 36px, smallest ${smallest.w}x${smallest.h} <${smallest.tag}>` : 'no interactive elements',
    });
    const signal = mutations > 0 ? `DOM mutated (${mutations} mutations) after tap ${tapped}` : after !== baseline ? `screenshot changed after tap ${tapped}` : undefined;
    checks.push({ id: 'responds', passed: signal !== undefined, evidence: signal ?? `no DOM mutation and identical screenshot after ${tapped} taps` });

    // Desktop pass.
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await load(() => send('Page.reload'), 1000);
    await shot('desktop.png');
    checks.push(fitCheck('fits-desktop', await evaluate(MEASURE_FIT), 1280, 800));
  };

  const job = run();
  job.catch(() => {});
  try {
    await Promise.race([job, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timed out after ${ms} ms`)), ms); })]);
  } catch (e) {
    checks.push({ id: 'harness', passed: false, evidence: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(timer);
    cdp?.close();
    if (chrome?.pid) {
      try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* already gone */ }
      await exited;
    }
    rmSync(join(dir, 'profile'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  return { checks: [...checks], screenshots: [...screenshots] };
}
