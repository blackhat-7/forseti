import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { MAX_FILE, MAX_FILES } from '../src/files.ts';

export type BrowserAction =
  | { kind: 'open'; path?: string; viewport?: 'desktop' | 'phone' }
  | { kind: 'inspect' | 'reload' }
  | { kind: 'click'; target: string }
  | { kind: 'fill' | 'select'; target: string; value: string }
  | { kind: 'press'; target?: string; key: string };
export type BrowserElement = {
  id: string; tag: string; role: string; label: string; text: string; value: string; valueTruncated: boolean;
  disabled: boolean; visible: boolean; x: number; y: number; width: number; height: number;
  options?: { value: string; label: string; disabled: boolean }[];
};
export type BrowserObservation = {
  path: string; text: string; elements: BrowserElement[]; viewport: { width: number; height: number };
  overflow: boolean; errors: string[]; blocked: string[]; truncated: boolean;
};
export class BrowserActionError extends Error {}
export class BrowserInfrastructureError extends Error {}

const ORIGIN = 'http://project.invalid';
const CHROME = '/opt/google/chrome/chrome';
const BWRAP = '/usr/bin/bwrap';
const SYSTEMD_RUN = '/usr/bin/systemd-run';
const SYSTEMCTL = '/usr/bin/systemctl';
const ACTION_MS = 15_000;
const PIPE_LIMIT = 16 * 1024 * 1024;
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const runFile = promisify(execFile);
const abortError = () => new DOMException('Browser operation cancelled', 'AbortError');

// Every byte served at the private origin comes from this immutable, validated text map.
function staticFiles(files: Record<string, string>): Map<string, string> {
  const entries = Object.entries(files);
  if (entries.length > MAX_FILES) throw new BrowserActionError('Too many project files');
  let bytes = 0;
  const assets = new Map<string, string>();
  for (const [name, text] of entries) {
    if (!name || Buffer.byteLength(name) > 1024 || name.includes('\\') || /[\x00-\x1f\x7f]/.test(name) || name.split('/').some(p => !p || p === '.' || p === '..') || name.split('/').length > 17) {
      throw new BrowserActionError('Invalid asset path');
    }
    if (typeof text !== 'string') throw new BrowserActionError('Project assets must be UTF-8 text');
    const size = Buffer.byteLength(text);
    if (size > MAX_FILE || (bytes += size) > 512 * 1024) throw new BrowserActionError('Project assets exceed the size limit');
    const data = Buffer.from(text, 'utf8');
    if (data.toString('utf8') !== text) throw new BrowserActionError('Invalid UTF-8 asset');
    assets.set(name, text);
  }
  return assets;
}
const MIME: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', svg: 'image/svg+xml', txt: 'text/plain', md: 'text/plain', csv: 'text/csv', xml: 'application/xml',
};
// The namespace is the security boundary. CSP additionally limits browser features to the disclosed static app contract.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; sandbox allow-scripts allow-same-origin allow-forms allow-modals";

type Params = Record<string, unknown>;
type Listener = (params: any, sessionId?: string) => void;
type Message = { id?: number; method?: string; sessionId?: string; params?: any; result?: any; error?: { message: string } };

/** Chromium's CDP pipe uses NUL-delimited JSON, without a debugging listener anywhere. */
class Pipe {
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private listeners = new Map<string, Listener[]>();
  private parts: Buffer[] = [];
  private size = 0;
  private failed?: Error;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly stop: (reason: Error) => void;
  constructor(child: ChildProcessWithoutNullStreams, stop: (reason: Error) => void) {
    this.child = child;
    this.stop = stop;
    child.stdout.on('data', (chunk: Buffer) => this.receive(chunk));
    child.stdin.on('error', () => this.fail(new BrowserInfrastructureError('Browser pipe closed')));
    child.once('error', e => this.fail(new BrowserInfrastructureError(`Browser could not launch: ${e.message}`)));
    child.once('exit', (code, signal) => this.fail(new BrowserInfrastructureError(`Browser exited (${signal ?? code})`)));
  }
  send(method: string, params: Params = {}, sessionId?: string): Promise<any> {
    if (this.failed) return Promise.reject(this.failed);
    if (this.pending.size >= 128 || this.child.stdin.writableLength > 4 * 1024 * 1024) {
      const error = new BrowserActionError('Too many pending browser operations; isolated browser stopped');
      this.fail(error);
      return Promise.reject(error);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ id, method, params, sessionId })}\0`, error => {
        if (error) this.fail(new BrowserInfrastructureError('Browser pipe write failed'));
      });
    });
  }
  on(method: string, fn: Listener): void {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn]);
  }
  get error(): Error | undefined { return this.failed; }
  fail(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    this.stop(error);
  }
  private receive(chunk: Buffer): void {
    if (this.failed) return;
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      this.parts.push(part);
      this.size += part.length;
      if (this.size > PIPE_LIMIT) {
        this.fail(new BrowserActionError('Browser produced more than the permitted observation size'));
        return;
      }
      if (end < 0) return;
      try {
        const m = JSON.parse(Buffer.concat(this.parts, this.size).toString('utf8')) as Message;
        this.parts = []; this.size = 0;
        if (m.id !== undefined) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          m.error ? p?.reject(/session with given id|target closed|target with given id/i.test(m.error.message)
            ? new BrowserInfrastructureError(m.error.message) : new BrowserActionError(m.error.message)) : p?.resolve(m.result);
        } else if (m.method) {
          for (const listener of this.listeners.get(m.method) ?? []) listener(m.params, m.sessionId);
        }
      } catch {
        this.fail(new BrowserInfrastructureError('Invalid browser pipe message'));
        return;
      }
      start = end + 1;
    }
  }
}

function sandboxArgs(): string[] {
  // FDs 3 and 4 are assigned from the two inherited stdio pipes *inside* bwrap. Chrome's logs go to stderr.
  return ['--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/opt/google/chrome', '/opt/google/chrome',
    '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64',
    '--proc', '/proc', '--dev', '/dev', '--size', String(256 * 1024 * 1024), '--tmpfs', '/tmp',
    '--dir', '/home', '--dir', '/home/bench', '--setenv', 'HOME', '/home/bench', '--setenv', 'PATH', '/usr/bin',
    '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'XDG_CONFIG_HOME', '/tmp/config', '--setenv', 'XDG_CACHE_HOME', '/tmp/cache',
    '--ro-bind-try', '/etc/fonts', '/etc/fonts', '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache', '--chdir', '/tmp',
    '/usr/bin/bash', '-c', 'exec 3<&0 4>&1; exec 1>&2; exec "$@"', 'browser', CHROME,
    '--headless=new', '--remote-debugging-pipe', '--disable-gpu', '--disable-dev-shm-usage',
    '--disable-background-networking', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-component-update', '--disable-default-apps', '--mute-audio', '--user-data-dir=/tmp/profile', 'about:blank'];
}

// Run in an isolated JavaScript world so candidate prototype patches cannot rewrite the inspection functions.
const DOM_HELPERS = String.raw`
  const clip = (v, n) => String(v ?? '').slice(0, n);
  const visible = e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && e.checkVisibility({checkOpacity:true, checkVisibilityCSS:true});
  };
  const label = e => e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.innerText || '').join(' ').trim() || [...(e.labels || [])].map(l => l.innerText).join(' ').trim() || (['BUTTON','A','OPTION','SUMMARY'].includes(e.tagName) || e.hasAttribute('role') ? e.innerText?.trim() : '') || e.getAttribute('title') || e.getAttribute('placeholder') || e.getAttribute('name') || e.id || '';
  const controlSelector = 'button,input:not([type=hidden]),select,textarea,a[href],summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=switch],[contenteditable]:not([contenteditable=false]),[tabindex]';
  const candidates = () => [...document.querySelectorAll('[data-testid],'+controlSelector)];
  const disabled = e => e.matches(':disabled') || !!e.closest('[aria-disabled=true],[inert]');
  const role = e => e.getAttribute('role') || ({BUTTON:'button',A:'link',SELECT:'combobox',TEXTAREA:'textbox',SUMMARY:'button'}[e.tagName] || (e.tagName === 'INPUT' ? ({checkbox:'checkbox',radio:'radio',button:'button',submit:'button',range:'slider',number:'spinbutton'}[e.type] || 'textbox') : ''));
  const find = target => {
    const es = candidates();
    let matches = es.filter(e => e.getAttribute('data-testid') === target);
    if (!matches.length) matches = es.filter(e => e.id === target || label(e) === target);
    const shown = matches.filter(visible);
    if (shown.length !== 1) return {error: shown.length ? 'Ambiguous visible target' : 'Target is missing or hidden'};
    if (disabled(shown[0])) return {error:'Target is disabled'};
    return {element:shown[0]};
  };
`;
const OBSERVE = String.raw`(() => {
  ${DOM_HELPERS}
  const raw = document.body?.innerText || '';
  const all = candidates().filter(e => e.hasAttribute('data-testid') || visible(e));
  let truncated = raw.length > 32000 || all.length > 400;
  let textBudget = 256 * 1024;
  let valueBudget = 512 * 1024;
  let optionBudget = 1200;
  const elements = all.slice(0, 400).map(e => {
    const r = e.getBoundingClientRect(), name = label(e), rawText = e.innerText || e.textContent || '';
    const maxText = Math.min(4096, textBudget), text = clip(rawText, maxText);
    textBudget -= text.length;
    const rawValue = 'value' in e ? String(e.value ?? '') : e.isContentEditable ? e.innerText || '' : '';
    const value = clip(rawValue, Math.min(128*1024, valueBudget));
    valueBudget -= value.length;
    const valueTruncated = value.length < rawValue.length;
    if (text.length < rawText.length || valueTruncated) truncated = true;
    const options = e.tagName === 'SELECT' ? Array.from(e.options).slice(0, Math.min(400, optionBudget)).map(o => ({value:clip(o.value,1024),label:clip(o.label,1024),disabled:o.disabled})) : undefined;
    if (options) { optionBudget -= options.length; if (options.length < e.options.length) truncated = true; }
    return {id:clip(e.getAttribute('data-testid') || name || e.id || '',1024),tag:e.tagName.toLowerCase(),role:role(e),label:clip(name,1024),text,value,valueTruncated,disabled:disabled(e),visible:visible(e),x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height),...(options ? {options} : {})};
  });
  return {text:clip(raw,32000),elements,scrollWidth:Math.max(document.documentElement.scrollWidth,document.body?.scrollWidth || 0),truncated};
})()`;

const KEYS: Record<string, { code: string; vk: number; text?: string; modifiers?: number }> = {
  Tab: { code: 'Tab', vk: 9 }, 'Shift+Tab': { code: 'Tab', vk: 9, modifiers: 8 }, Enter: { code: 'Enter', vk: 13, text: '\r' }, Escape: { code: 'Escape', vk: 27 },
  Space: { code: 'Space', vk: 32, text: ' ' }, ArrowLeft: { code: 'ArrowLeft', vk: 37 }, ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowRight: { code: 'ArrowRight', vk: 39 }, ArrowDown: { code: 'ArrowDown', vk: 40 }, Home: { code: 'Home', vk: 36 }, End: { code: 'End', vk: 35 },
  Backspace: { code: 'Backspace', vk: 8 }, Delete: { code: 'Delete', vk: 46 }, PageUp: { code: 'PageUp', vk: 33 }, PageDown: { code: 'PageDown', vk: 34 },
};

export class ProjectBrowser {
  private assets: Map<string, string>;
  private readonly unit = `forseti-project-browser-${randomUUID()}.scope`;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pipe: Pipe;
  private readonly exit: Promise<void>;
  private exited = false;
  private closePromise?: Promise<void>;
  private sessionId?: string;
  private targetId?: string;
  private path = '';
  private viewport: 'desktop' | 'phone' = 'desktop';
  private errors: string[] = [];
  private blocked: string[] = [];
  private requests = new Map<string, string>();
  private loadCount = 0;
  private busy = false;
  private frozen = false;
  private stderr = '';
  private constructor(files: Record<string, string>, signal?: AbortSignal) {
    this.assets = staticFiles(files);
    if (process.platform !== 'linux' || ![CHROME, BWRAP, SYSTEMD_RUN, SYSTEMCTL].every(existsSync)) {
      throw new BrowserInfrastructureError('Project browser requires Linux, bubblewrap, Chrome and user systemd scopes');
    }
    if (signal?.aborted) throw abortError();
    // Retain a failed scope until its result can distinguish a proven memory limit from infrastructure failure.
    this.child = spawn(SYSTEMD_RUN, ['--user', '--scope', '--quiet', `--unit=${this.unit}`,
      '-p', 'MemoryMax=1536M', '-p', 'MemorySwapMax=0', '-p', 'OOMPolicy=kill', '-p', 'TasksMax=256', '-p', 'CPUQuota=200%', '-p', 'TimeoutStopSec=3s',
      '--', BWRAP, ...sandboxArgs()], { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.exit = new Promise(resolve => {
      this.child.once('close', () => { this.exited = true; resolve(); });
    });
    this.child.stderr.on('data', data => { this.stderr = (this.stderr + String(data)).slice(-4000); });
    this.pipe = new Pipe(this.child, reason => {
      if (reason instanceof BrowserActionError) void this.close().catch(() => {});
    });
  }
  get closed(): boolean { return !!this.closePromise || this.exited; }
  static async open(files: Record<string, string>, options: { signal?: AbortSignal } = {}): Promise<ProjectBrowser> {
    const browser = new ProjectBrowser(files, options.signal);
    try {
      await browser.bounded(() => browser.initialize(), options.signal, 25_000, new BrowserInfrastructureError('Browser startup timed out'));
      return browser;
    } catch (e) {
      await browser.close();
      if (options.signal?.aborted || e instanceof DOMException && e.name === 'AbortError') throw abortError();
      throw new BrowserInfrastructureError(`Isolated browser startup failed: ${(e as Error).message}${browser.stderr ? ` (${browser.stderr.slice(-700)})` : ''}`);
    }
  }
  replaceFiles(files: Record<string, string>): void {
    if (this.closePromise) throw new BrowserInfrastructureError('Browser is closed');
    if (this.busy) throw new BrowserActionError('Browser is busy');
    this.assets = staticFiles(files);
  }
  async act(action: BrowserAction, signal?: AbortSignal): Promise<BrowserObservation> {
    return this.operation(async () => {
      switch (action.kind) {
        case 'open': await this.navigate(action.path ?? 'index.html', action.viewport ?? this.viewport); break;
        case 'reload':
          await this.ensureOrigin();
          this.errors = []; this.blocked = []; this.requests.clear();
          const before = this.loadCount;
          await this.send('Page.reload', { ignoreCache: true });
          await this.ready(before);
          break;
        case 'inspect': break;
        case 'click': await this.click(action.target); break;
        case 'fill': await this.fill(action.target, action.value); break;
        case 'select': await this.select(action.target, action.value); break;
        case 'press':
          if (action.target) await this.focus(action.target);
          await this.key(action.key);
          break;
        default: throw new BrowserActionError('Unknown browser action');
      }
      await delay(100);
      return this.observe();
    }, signal);
  }
  async screenshot(anchor?: string): Promise<Uint8Array> {
    return this.operation(async () => {
      await this.ensureOrigin();
      // Reviewing a frozen state may scroll without clicking a control or reloading the app.
      if (anchor === 'top') await this.evaluate("window.scrollTo({top:0,left:0,behavior:'instant'})");
      else if (anchor) await this.target(anchor, "e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}); return {}");
      if (anchor) await delay(75);
      const { data } = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
      const image = Buffer.from(data, 'base64');
      if (image.length > 8 * 1024 * 1024) throw new BrowserActionError('Screenshot exceeds size limit');
      return image;
    });
  }
  /** Freeze renderer timers between phases without losing the private browser profile. */
  async pause(): Promise<void> {
    if (this.closePromise) { await this.close(); return; }
    if (this.exited) {
      const limit = await this.exhaustedMemory();
      await this.close();
      if (limit) throw new BrowserActionError('Browser exceeded isolated memory limit; isolated browser stopped');
      throw new BrowserInfrastructureError('Unexpected isolated browser exit');
    }
    if (this.frozen) return;
    await this.operation(async () => {
      await this.send('Page.setWebLifecycleState', { state: 'frozen' });
      this.frozen = true;
    });
  }
  close(): Promise<void> {
    return this.closePromise ??= Promise.resolve().then(() => this.finish());
  }
  private async finish(): Promise<void> {
    this.pipe.fail(new BrowserInfrastructureError('Browser is closed'));
    this.child.stdin.destroy();
    if (!this.exited) this.child.kill('SIGKILL');
    // A scope may already have been collected. Stopping it also reaches any sandbox descendants.
    try { await runFile(SYSTEMCTL, ['--user', 'stop', this.unit], { timeout: 5000, maxBuffer: 4096 }); }
    catch (error) {
      const detail = `${(error as { stderr?: string }).stderr ?? ''}`;
      if (!/not loaded|not found|does not exist/i.test(detail)) {
        try { if (this.child.pid) process.kill(-this.child.pid, 'SIGKILL'); } catch { /* already gone */ }
        throw new BrowserInfrastructureError('Unable to confirm cleanup of the isolated browser scope');
      }
    }
    await Promise.race([this.exit, delay(2000)]);
    if (!this.exited) throw new BrowserInfrastructureError('Isolated browser did not exit after cancellation');
    // The failed unit is only a diagnostic for this attempt. Never leave a stale failed scope behind.
    try { await runFile(SYSTEMCTL, ['--user', 'reset-failed', this.unit], { timeout: 2000, maxBuffer: 4096 }); }
    catch (error) {
      if (!/not loaded|not found|does not exist/i.test(`${(error as {stderr?: string}).stderr ?? ''}`)) {
        throw new BrowserInfrastructureError('Unable to release isolated browser scope after cleanup');
      }
    }
  }
  private async bounded<T>(fn: () => Promise<T>, signal: AbortSignal | undefined, timeout: number, timeoutError: Error): Promise<T> {
    const combined = signal;
    if (combined?.aborted) { await this.close(); throw abortError(); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([fn(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeoutError), timeout);
        onAbort = () => reject(abortError());
        combined?.addEventListener('abort', onAbort, { once: true });
      })]);
    } catch (e) {
      if (e === timeoutError || combined?.aborted) {
        await this.close();
        if (combined?.aborted) throw abortError();
      }
      throw e;
    } finally {
      clearTimeout(timer);
      if (onAbort) combined?.removeEventListener('abort', onAbort);
    }
  }
  private async operation<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.closePromise) throw new BrowserInfrastructureError('Browser is closed');
    if (this.busy) throw new BrowserActionError('Browser is busy');
    this.busy = true;
    try { return await this.bounded(async () => {
      if (this.frozen) {
        await this.send('Page.setWebLifecycleState', { state: 'active' });
        this.frozen = false;
      }
      return fn();
    }, signal, ACTION_MS, new BrowserActionError('Page action timed out; isolated browser stopped')); }
    catch (error) {
      if (error instanceof BrowserInfrastructureError && !this.closePromise) {
        const limit = await this.exhaustedMemory();
        await this.close();
        if (limit) throw new BrowserActionError('Browser exceeded isolated memory limit; isolated browser stopped');
      }
      throw error;
    }
    finally { this.busy = false; }
  }
  private async exhaustedMemory(): Promise<boolean> {
    // An unexplained browser exit is not evidence of candidate error. Only the scope's own OOM verdict is.
    await Promise.race([this.exit, delay(500)]);
    try {
      const { stdout } = await runFile(SYSTEMCTL, ['--user', 'show', this.unit, '-p', 'Result', '--value'], { timeout: 1000, maxBuffer: 4096 });
      return stdout.trim() === 'oom-kill';
    } catch { return false; }
  }
  private send(method: string, params: Params = {}): Promise<any> { return this.pipe.send(method, params, this.sessionId); }
  private note(list: string[], value: string): void {
    value = value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 1000);
    if (list.length < 64 && !list.includes(value)) list.push(value);
  }
  private async initialize(): Promise<void> {
    const targets = (await this.pipe.send('Target.getTargets')).targetInfos as { targetId: string; type: string }[];
    this.targetId = targets.find(t => t.type === 'page')?.targetId ?? (await this.pipe.send('Target.createTarget', { url: 'about:blank' })).targetId;
    this.sessionId = (await this.pipe.send('Target.attachToTarget', { targetId: this.targetId, flatten: true })).sessionId;
    this.pipe.on('Target.targetCreated', p => {
      if (p.targetInfo.type === 'page' && p.targetInfo.targetId !== this.targetId) {
        this.note(this.blocked, 'Popup blocked');
        void this.pipe.send('Target.closeTarget', { targetId: p.targetInfo.targetId }).catch(() => {});
      }
    });
    await this.pipe.send('Target.setDiscoverTargets', { discover: true });
    await this.pipe.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    this.pipe.on('Fetch.requestPaused', (p, session) => {
      if (session === this.sessionId) void this.serve(p).catch(() => {});
    });
    this.pipe.on('Runtime.exceptionThrown', p => this.note(this.errors, p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
    this.pipe.on('Inspector.targetCrashed', () => this.pipe.fail(new BrowserInfrastructureError('Browser renderer crashed')));
    this.pipe.on('Runtime.consoleAPICalled', p => {
      if (p.type === 'error') this.note(this.errors, `console.error: ${p.args.map((a: any) => a.value ?? a.description).join(' ')}`);
    });
    this.pipe.on('Log.entryAdded', p => {
      if (/Content Security Policy|blocked|Refused to/i.test(p.entry.text) || p.entry.source === 'security' && p.entry.level === 'error') this.note(this.blocked, p.entry.text);
      else if (p.entry.level === 'error' && p.entry.source !== 'network') this.note(this.errors, p.entry.text);
    });
    this.pipe.on('Network.requestWillBeSent', p => {
      if (this.requests.size < 1024) this.requests.set(p.requestId, String(p.request.url).slice(0, 2048));
      try { if (new URL(p.request.url).origin !== ORIGIN && !/^(data|blob):/.test(p.request.url)) this.note(this.blocked, p.request.url); }
      catch { this.note(this.blocked, 'Invalid request URL'); }
    });
    this.pipe.on('Network.loadingFailed', p => {
      const url = this.requests.get(p.requestId);
      if (p.blockedReason) this.note(this.blocked, url ?? p.blockedReason);
      this.requests.delete(p.requestId);
    });
    this.pipe.on('Network.loadingFinished', p => this.requests.delete(p.requestId));
    this.pipe.on('Page.loadEventFired', () => { this.loadCount++; });
    this.pipe.on('Page.javascriptDialogOpening', () => { void this.send('Page.handleJavaScriptDialog', { accept: true, promptText: '' }).catch(() => {}); });
    for (const domain of ['Runtime', 'Log', 'Page', 'Network', 'Inspector']) await this.send(`${domain}.enable`);
    await this.send('Network.setCacheDisabled', { cacheDisabled: true });
    await this.send('Network.setBypassServiceWorker', { bypass: true });
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  }
  private async serve(p: { requestId: string; resourceType?: string; request: { url: string; method: string } }): Promise<void> {
    let url: URL;
    try { url = new URL(p.request.url); }
    catch { url = new URL('about:blank'); }
    if ((url.protocol === 'data:' || url.protocol === 'blob:' && url.origin === ORIGIN) && ['Image', 'Font'].includes(p.resourceType ?? '')) {
      await this.send('Fetch.continueRequest', { requestId: p.requestId });
      return;
    }
    if (url.origin !== ORIGIN || !['GET', 'HEAD'].includes(p.request.method)) {
      this.note(this.blocked, p.request.url);
      await this.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' });
      return;
    }
    let name: string;
    try { name = decodeURIComponent(url.pathname.slice(1)) || 'index.html'; }
    catch { name = ''; }
    const asset = this.assets.get(name);
    const ext = name.split('.').at(-1)?.toLowerCase() ?? '';
    const content = asset ?? 'Asset not found';
    // Chromium requests this automatically; a missing icon is not an app failure.
    const favicon = name === 'favicon.ico' && asset === undefined;
    if (asset === undefined && !favicon) this.note(this.errors, `Missing asset: ${name}`);
    await this.send('Fetch.fulfillRequest', {
      requestId: p.requestId, responseCode: favicon ? 204 : asset === undefined ? 404 : 200,
      responseHeaders: [
        { name: 'Content-Type', value: `${Object.hasOwn(MIME, ext) ? MIME[ext] : 'text/plain'}; charset=utf-8` },
        { name: 'Cache-Control', value: 'no-store' }, { name: 'X-Content-Type-Options', value: 'nosniff' },
        { name: 'Content-Security-Policy', value: CSP }, { name: 'Referrer-Policy', value: 'no-referrer' },
      ], body: Buffer.from(favicon || p.request.method === 'HEAD' ? '' : content, 'utf8').toString('base64'),
    });
  }
  private async ensureOrigin(): Promise<{ frame: { id: string; url: string } }> {
    const { frameTree } = await this.send('Page.getFrameTree');
    const frame = frameTree.frame as { id: string; url: string };
    if (new URL(frame.url).origin !== ORIGIN) throw new BrowserActionError('Page is outside the private project origin; open a project HTML file');
    const url = new URL(frame.url);
    this.path = url.pathname.slice(1) + url.search + url.hash;
    return { frame };
  }
  private async evaluate(expression: string): Promise<any> {
    const { frame } = await this.ensureOrigin();
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'forseti-project-inspect' });
    const r = await this.send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true, awaitPromise: false });
    if (r.exceptionDetails) throw new BrowserActionError('Unable to inspect the visible page state');
    return r.result.value;
  }
  private async navigate(path: string, viewport: 'desktop' | 'phone'): Promise<void> {
    if (typeof path !== 'string' || path.length > 1024 || path.startsWith('/') || path.includes('\\') || /^[a-z]+:/i.test(path)) throw new BrowserActionError('Expected a relative project asset path');
    let url: URL;
    try {
      if (decodeURIComponent(path.split(/[?#]/)[0]!).split('/').includes('..')) throw new Error('traversal');
      url = new URL(path, `${ORIGIN}/`);
    }
    catch { throw new BrowserActionError('Invalid project asset path'); }
    if (url.origin !== ORIGIN) throw new BrowserActionError('External navigation is disabled');
    let name: string;
    try { name = decodeURIComponent(url.pathname.slice(1)) || 'index.html'; }
    catch { throw new BrowserActionError('Invalid project asset path'); }
    if (!this.assets.has(name) || !/\.html?$/i.test(name)) throw new BrowserActionError(`No project HTML asset at ${name}`);
    if (!Object.hasOwn(VIEWPORTS, viewport)) throw new BrowserActionError('Unknown viewport');
    this.viewport = viewport;
    this.errors = []; this.blocked = []; this.requests.clear();
    await this.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORTS[viewport], deviceScaleFactor: 1, mobile: viewport === 'phone' });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: viewport === 'phone', maxTouchPoints: viewport === 'phone' ? 5 : 1 });
    const before = this.loadCount;
    const result = await this.send('Page.navigate', { url: url.href });
    if (result.errorText) throw new BrowserActionError(`Page could not load: ${result.errorText}`);
    await this.ready(result.loaderId ? before : undefined);
  }
  private async ready(before?: number): Promise<void> {
    // A load-event waiter would hang on same-document navigation. Readiness also covers reload.
    for (;;) {
      if (this.pipe.error) throw this.pipe.error;
      if (this.closed) throw new BrowserInfrastructureError('Browser closed while waiting for page load');
      try { if ((before === undefined || this.loadCount > before) && await this.evaluate('document.readyState') === 'complete') { await delay(150); return; } }
      catch (e) { if (e instanceof BrowserInfrastructureError || this.closePromise) throw e; }
      await delay(50);
    }
  }
  private async observe(): Promise<BrowserObservation> {
    const raw = await this.evaluate(OBSERVE) as { text: string; elements: BrowserElement[]; scrollWidth: number; truncated: boolean };
    const viewport = VIEWPORTS[this.viewport];
    return { path: this.path, text: raw.text, elements: raw.elements, viewport: { ...viewport }, overflow: raw.scrollWidth > viewport.width + 1,
      errors: [...this.errors], blocked: [...this.blocked], truncated: raw.truncated };
  }
  private async target(target: string, body: string, value?: string): Promise<any> {
    if (typeof target !== 'string' || !target || target.length > 1024) throw new BrowserActionError('Expected a visible control or exact data-testid');
    const result = await this.evaluate(`(() => { ${DOM_HELPERS} const found = find(${JSON.stringify(target)}); if (found.error) return found; const e = found.element; const value = ${JSON.stringify(value ?? '')}; ${body} })()`);
    if (result?.error) throw new BrowserActionError(`${result.error}: ${target}`);
    return result;
  }
  private async click(target: string): Promise<void> {
    const { x, y } = await this.target(target, String.raw`
      e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      const r = e.getBoundingClientRect(), x = Math.max(0,Math.min(innerWidth-1,r.x+r.width/2)), y = Math.max(0,Math.min(innerHeight-1,r.y+r.height/2));
      const hit = document.elementFromPoint(x,y);
      if (!hit || !(hit === e || e.contains(hit))) return {error:'Target is obscured'};
      return {x,y};
    `);
    if (this.viewport === 'phone') {
      await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
  }
  private async focus(target: string): Promise<void> {
    await this.target(target, "e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}); e.focus(); if (document.activeElement !== e) return {error:'Target cannot be focused'}; return {};");
  }
  private async fill(target: string, value: string): Promise<void> {
    if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_FILE) throw new BrowserActionError('Invalid field value or value exceeds limit');
    const result = await this.target(target, String.raw`
      e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      if (!(e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e.isContentEditable) || e.readOnly || ['file','checkbox','radio','button','submit','hidden'].includes(e.type)) return {error:'Target is not an editable field'};
      e.focus();
      if (e.isContentEditable || e instanceof HTMLTextAreaElement || ['text','search','url','tel','password','email'].includes(e.type)) {
        if (e.isContentEditable) { const range = document.createRange(); range.selectNodeContents(e); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }
        else e.select();
        return {typed:true};
      }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      setter.call(e,value); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));
      if (e.value !== value) return {error:'Field does not accept requested value'};
      return {typed:false};
    `, value);
    if (result.typed) {
      if (value) await this.send('Input.insertText', { text: value });
      else await this.key('Backspace');
    }
  }
  private async select(target: string, value: string): Promise<void> {
    if (typeof value !== 'string' || value.length > 4096) throw new BrowserActionError('Invalid option value');
    await this.target(target, String.raw`
      if (!(e instanceof HTMLSelectElement)) return {error:'Target is not a select'};
      const option = [...e.options].find(o => o.value === value);
      if (!option || option.disabled || option.parentElement?.disabled) return {error:'Option is absent or disabled'};
      e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}); e.focus();
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,value);
      e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return {};
    `, value);
  }
  private async key(key: string): Promise<void> {
    const k = Object.hasOwn(KEYS, key) ? KEYS[key] : /^[a-zA-Z0-9]$/.test(key) ? { code: /\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, vk: key.toUpperCase().charCodeAt(0), text: key } : undefined;
    if (!k) throw new BrowserActionError('Unsupported key; use Tab, Shift+Tab, Enter, Escape, Space, arrow keys or alphanumeric keys');
    const args = { key: key === 'Space' ? ' ' : key === 'Shift+Tab' ? 'Tab' : key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: k.modifiers ?? 0 };
    await this.send('Input.dispatchKeyEvent', { ...args, type: k.text ? 'keyDown' : 'rawKeyDown', ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    await this.send('Input.dispatchKeyEvent', { ...args, type: 'keyUp' });
  }
}
export const openProjectBrowser = ProjectBrowser.open;
