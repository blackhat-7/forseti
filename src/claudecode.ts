import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { safeError, toolLimit } from './adapter.ts';
import { files, inside } from './files.ts';
import { MCP_ALLOWED, MCP_SERVER } from './mcpserver.ts';
import { TERMINAL } from './world.ts';
import type { LiveEvent, ModelConfig, RunOptions, Task, ToolEvent, Trial } from './types.ts';

/** Model aliases the CLI accepts. Full IDs also work; these are what we offer in the catalog. */
export const CLAUDE_CODE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const;
/**
 * The CLI's own file tools, plus Forseti's sandboxed Python over MCP. Each lane keeps its native
 * way of reading and writing files, because `Edit`/`Glob`/`Grep` against `read_file`/`write_file`
 * is one capability in two dialects, and swapping them would measure which tools a client is
 * tuned for. Running code is not a dialect difference: the Pi lane can execute arbitrary Python
 * and so verify itself against `check_public.py`, and without an equivalent here the two lanes'
 * scores and stall counts were not comparable. `Bash` stays denied — it is unsandboxed and
 * networked — and the Pi lane's own interpreter is supplied instead.
 */
export const CLAUDE_CODE_ALLOWED = `Read,Write,Edit,Glob,Grep,Agent,${MCP_ALLOWED}`;
/**
 * Actually removes tools. `--allowedTools` only pre-approves; without this the session still
 * carries Bash and web access, which this lane must not have: they run outside the Python
 * sandbox and could reach the network or the private verifiers. Subagents stay: they are part of
 * what the client offers, get the same tools and sandbox as the main agent, and denying them
 * measured a weaker client.
 */
export const CLAUDE_CODE_DENIED = 'Bash,WebFetch,WebSearch,NotebookEdit,Workflow,SendMessage,RemoteTrigger,CronCreate,CronDelete,CronList,ScheduleWakeup,EnterWorktree,ExitWorktree';

/**
 * A reviewer only reads the prompt and answers, so it gets no tools at all — not even Read.
 * `--allowedTools` alone would only pre-approve; the tools have to be denied to be absent.
 */
export const CLAUDE_CODE_JUDGE_DENIED = `${CLAUDE_CODE_DENIED},Agent,Task,Read,Write,Edit,Glob,Grep,TodoWrite,BashOutput,KillShell`;

let binary: string | undefined;
export function claudeCodeBinary(): string {
  if (binary) return binary;
  const found = spawnSync('/usr/bin/which', ['claude'], { encoding: 'utf8' });
  if (found.status !== 0) throw new Error('Claude Code CLI not found on PATH. Install it with `npm install -g @anthropic-ai/claude-code` and run `claude` once to log in.');
  return (binary = realpathSync(found.stdout.trim()));
}

/** The flags are part of the result: they are recorded per run so an old run stays reproducible. */
export function claudeCodeArgs(model: string, maxTurns: number, mcpConfig = 'MCP_CONFIG', allowed = CLAUDE_CODE_ALLOWED): string[] {
  return [
    '-p',
    '--model', model,
    // One JSON event per line as it happens, including partial messages, so a live screen can
    // follow the try token by token. The final `result` line is the same as `json` output's.
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    // `--restricted`, not `--safe-mode`: safe mode disables every customization including MCP
    // servers, so Forseti could not hand this lane its own tools. Restricted mode ignores the
    // host's settings files, removes the built-in code runners and confines file tools to the
    // working directory, and a check confirms it does not pull in this repo's CLAUDE.md.
    // Unlike `--bare` it keeps the subscription login.
    '--restricted',
    // Only the server named on the next flag; the host's MCP configuration is ignored.
    '--strict-mcp-config',
    '--mcp-config', mcpConfig,
    '--disable-slash-commands',
    // Locked-down: anything that would prompt is denied rather than waiting for a human.
    '--permission-mode', 'dontAsk',
    '--permission-prompts', 'none',
    '--allowedTools', allowed,
    '--disallowedTools', CLAUDE_CODE_DENIED,
    ...(maxTurns ? ['--max-turns', String(maxTurns)] : []),
  ];
}

/**
 * `--max-turns 1` looked right — a reviewer reads and answers — but denying a tool does not stop
 * the model reaching for one. A single rejected tool call then consumed the only turn and the CLI
 * exited with no result, so the reviewer scored nothing. Three turns lets a stray attempt bounce
 * off the denial and still leave room to answer; it cannot loop, because there is no tool to use.
 */
export function claudeCodeJudgeArgs(model: string): string[] {
  return [
    '-p', '--model', model, '--output-format', 'json',
    '--safe-mode', '--disable-slash-commands',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--disallowedTools', CLAUDE_CODE_JUDGE_DENIED,
    '--max-turns', '3',
  ];
}

/** The MCP server's append-only log of every tool call, in the same shape the Pi lane records. */
export function readTrace(path: string): ToolEvent[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap(line => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line) as ToolEvent]; } catch { return []; }
  });
}
/** Shared child-process plumbing: bounded output, killed on abort or deadline. `onLine` sees each stdout line as it arrives. */
function runCli(command: string[], args: string[], prompt: string, cwd: string, timeoutMs: number, signal: AbortSignal, onLine: (line: string) => void = () => {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_PROFILE']) delete env[key];
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    if (signal.aborted) { resolve({ stdout: '', stderr: '', code: null }); return; }
    const child = spawn(command[0], [...command.slice(1), ...args, prompt], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', size = 0, pending = '';
    let killTimer: NodeJS.Timeout | undefined;
    const kill = (sig: NodeJS.Signals) => {
      if (!child.pid) return;
      try { process.kill(-child.pid, sig); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
    };
    // A wrapper or tool server can keep the pipes open after the CLI exits.
    const stop = () => {
      if (killTimer) return;
      kill('SIGTERM');
      killTimer = setTimeout(() => kill('SIGKILL'), 2000);
    };
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    const consume = (data: Buffer, isError: boolean) => {
      size += data.length;
      // Streamed partial messages repeat per token, so a long session is megabytes of output.
      if (size > 64 * 1024 * 1024) { stop(); return; }
      if (isError) { err += data.toString(); return; }
      out += data.toString();
      const lines = (pending + data.toString()).split('\n');
      pending = lines.pop()!;
      lines.forEach(onLine);
    };
    child.stdout.on('data', (d: Buffer) => consume(d, false));
    child.stderr.on('data', (d: Buffer) => consume(d, true));
    const cleanup = () => {
      clearTimeout(timer);
      if (killTimer) { clearTimeout(killTimer); kill('SIGKILL'); }
      signal.removeEventListener('abort', stop);
    };
    child.on('error', e => { cleanup(); reject(e); });
    child.on('close', c => { if (pending) onLine(pending); cleanup(); resolve({ stdout: out, stderr: err, code: c }); });
  });
}

/**
 * One reviewer call through the user's own Claude Code login, for people whose only working
 * model access is their Claude plan. It is a different client from the Pi adapter, which is why
 * the reviewer's provider is part of the comparison key.
 *
 * Every failure throws: the caller turns that into a note on the trial, never a model failure.
 */
export async function reviewWithClaudeCode(model: string, prompt: string, cwd: string, timeoutMs: number, signal: AbortSignal): Promise<string> {
  const { stdout, stderr, code } = await runCli([claudeCodeBinary()], claudeCodeJudgeArgs(model), prompt, cwd, timeoutMs, signal);
  const parsed = resultMessage(stdout);
  const detail = [parsed?.result, stderr.trim()].find(t => t) ?? '';
  if (!parsed || typeof parsed.result !== 'string' || parsed.is_error || code !== 0) {
    throw new Error(safeError(detail || `Claude Code reviewer exited ${code} with no result. stdout started: ${stdout.slice(0, 300) || '(empty)'}`));
  }
  return parsed.result;
}

/**
 * `--output-format json` emits the whole session as a JSON array whose last `result` entry
 * carries the answer; older/simple runs emit that object on its own; `stream-json` emits one
 * event per line. Accept all three.
 */
export function resultMessage(stdout: string): CliResult | undefined {
  let data: unknown;
  try { data = JSON.parse(stdout); } catch {
    data = stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    if (!(data as unknown[]).length) return undefined;
  }
  if (Array.isArray(data)) return data.findLast(m => (m as { type?: string })?.type === 'result') as CliResult | undefined;
  return data && typeof data === 'object' ? (data as CliResult) : undefined;
}

type CliResult = {
  result?: string; is_error?: boolean; subtype?: string; num_turns?: number; stop_reason?: string;
  total_cost_usd?: number; duration_ms?: number; duration_api_ms?: number;
  /** Per model, priced by the CLI at API rates. A local model behind a wrapper is priced as if it were Claude. */
  modelUsage?: Record<string, { costUSD?: number }>;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
};
/** What one `stream-json` line shows of the try, in the shape the Pi lane streams. */
export function liveEvents(line: string): LiveEvent[] {
  let m: { type?: string; event?: { type?: string; content_block?: { type?: string; name?: string }; delta?: { type?: string; text?: string; thinking?: string; partial_json?: string } }; message?: { content?: unknown } };
  try { m = JSON.parse(line); } catch { return []; }
  const e = m.event, d = e?.delta;
  if (m.type === 'stream_event') {
    if (e?.type === 'message_start') return [{ k: 'turn' }];
    if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') return [{ k: 'tool', name: String(e.content_block.name ?? '').replace(/^mcp__\w+__/, '') }];
    if (d?.type === 'text_delta') return [{ k: 'say', s: String(d.text ?? '') }];
    if (d?.type === 'thinking_delta') return [{ k: 'think', s: String(d.thinking ?? '') }];
    if (d?.type === 'input_json_delta') return [{ k: 'args', s: String(d.partial_json ?? '') }];
    return [];
  }
  if (m.type !== 'user' || !Array.isArray(m.message?.content)) return [];
  return (m.message.content as { type?: string; is_error?: boolean; content?: unknown }[]).filter(b => b?.type === 'tool_result')
    .map(b => ({ k: 'result', ok: !b.is_error, s: (typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '')).slice(0, 2000) }));
}
/** Subagents the main agent started: its Agent tool calls, outside any subagent's own messages. */
export function subagentCalls(stdout: string): number {
  return stdout.split('\n').reduce((n, line) => {
    let m: { type?: string; parent_tool_use_id?: string | null; message?: { content?: { type?: string; name?: string }[] } };
    try { m = JSON.parse(line); } catch { return n; }
    if (m.type !== 'assistant' || m.parent_tool_use_id || !Array.isArray(m.message?.content)) return n;
    return n + m.message.content.filter(b => b?.type === 'tool_use' && (b.name === 'Agent' || b.name === 'Task')).length;
  }, 0);
}
const LIMIT = /usage limit|session limit|weekly limit|rate.?limit|hit your (opus|sonnet|haiku|fable) limit|spend limit/i;
const AUTH = /not logged in|\/login|authentication|unauthori[sz]ed|oauth|invalid api key|credential/i;

export function classify(text: string, exitCode: number | null): Trial['status'] {
  if (LIMIT.test(text)) return 'rate_limited';
  if (AUTH.test(text)) return 'auth_error';
  return exitCode === 0 ? 'failed' : 'provider_error';
}

/**
 * Runs one trial through the user's own Claude Code CLI, under their subscription login.
 * No credential file is read, copied or refreshed here; the first-party client authenticates
 * itself. API-key variables are stripped so this lane can never silently bill a metered key.
 */
export async function runClaudeCode(
  work: string, scratch: string, model: ModelConfig, task: Task, options: RunOptions, trial: Trial,
  signal: AbortSignal, notify: (phase: string) => void, record: (event: unknown) => void, live: (event: LiveEvent) => void = () => {},
  world?: { module: string; report: string; seed: number },
): Promise<void> {
  const root = realpathSync(work);
  // Both files live beside the workspace, never inside it: anything under `work` is part of the
  // submission, would be graded as an added file and would be readable by the model.
  const tracePath = inside(scratch, 'tools.jsonl');
  const configPath = inside(scratch, 'mcp.json');
  // A world task's server is the terminal onto the estate, named like one, in place of Python.
  const server = world ? TERMINAL.server : MCP_SERVER;
  writeFileSync(configPath, JSON.stringify({ mcpServers: { [server]: {
    command: process.execPath,
    args: [fileURLToPath(new URL('mcpserver.ts', import.meta.url)), root, tracePath, ...(world ? [world.module, world.report, `--seed=${world.seed}`] : []), ...(options.maxTurns ? (task.tools ? [`--calls=${toolLimit(task)}`] : []) : ['--calls=Infinity'])],
    // The task's only way to run code: listed from the first turn, not behind ToolSearch.
    alwaysLoad: true,
  } } }), { mode: 0o600 });
  const prompt = world ? task.prompt : `${task.prompt}\n\nWork only inside this directory. Public files:\n${Object.keys(files(root)).join('\n') || '(empty)'}`;
  const args = claudeCodeArgs(model.model, options.maxTurns, configPath, world ? `Read,Write,Edit,Glob,Grep,Agent,mcp__${TERMINAL.server}__${TERMINAL.name}` : CLAUDE_CODE_ALLOWED);
  const command = model.command ?? [claudeCodeBinary()];
  record({ type: 'claude-code', binary: claudeCodeBinary(), ...(model.command ? { command } : {}), args });
  notify(`claude code · ${model.model}`);

  const start = performance.now();
  const { stdout, stderr, code } = await runCli(command, args, prompt, root, options.timeout * 1000, signal, line => liveEvents(line).forEach(live));
  trial.modelMs = performance.now() - start;
  // Recovered whatever the outcome: the trace is the only record of what the model did, and a
  // censored or failed trial is exactly when it is worth having.
  trial.trace = readTrace(tracePath);
  trial.toolMs = trial.trace.reduce((sum, e) => sum + e.ms, 0);
  trial.modelMs = Math.max(0, trial.modelMs - trial.toolMs);
  if (signal.aborted) return;

  const parsed = resultMessage(stdout);
  // Keep the raw streams: a silent or malformed exit is only diagnosable if they are recorded.
  record({ type: 'claude-code-result', code, subtype: parsed?.subtype, turns: parsed?.num_turns, usage: parsed?.usage, modelUsage: parsed?.modelUsage, subagents: subagentCalls(stdout), stdout: stdout.slice(0, 4000), stderr: stderr.slice(0, 2000) });
  // What the Claude models in the session would have cost at API rates; a local model is free.
  if (parsed?.modelUsage) trial.estimatedCost = Object.entries(parsed.modelUsage).filter(([m]) => m.startsWith('claude-')).reduce((sum, [, u]) => sum + (u.costUSD ?? 0), 0);
  // `??` would stop at an empty string, which is exactly what a silent CLI failure produces.
  // Only the result text and stderr are classified: matching over the whole session transcript
  // turns any mention of a limit inside the model's own reasoning into a fake rate_limited.
  const detail = [parsed?.result, stderr.trim()].find(t => t) ?? '';

  trial.turns = parsed?.num_turns ?? 0;
  if (parsed?.usage) {
    const u = parsed.usage;
    trial.tokens = {
      input: u.input_tokens ?? 0, output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0,
    };
  }
  if (!parsed || typeof parsed.result !== 'string') {
    // Hitting --max-turns mid-tool-use exits 1 with no result message. That is the turn budget
    // running out, which censors the outcome exactly like a deadline; calling it a harness error
    // makes a tight budget look like Forseti broke.
    if (options.maxTurns && parsed && (parsed.stop_reason === 'tool_use' || (parsed.num_turns ?? 0) >= options.maxTurns)) {
      trial.status = 'budget';
      trial.error = `Turn budget of ${options.maxTurns} exhausted after ${parsed.num_turns ?? 0} turns while still calling tools; counted as unsolved.`;
      return;
    }
    // No parseable result is a harness failure, not a wrong answer. Counting it as a model
    // failure would report 0% correctness for something the model never got to attempt.
    trial.status = detail ? classify(detail, code) : 'harness_error';
    trial.error = safeError(detail || `Claude Code exited ${code} with no result message. stdout started: ${stdout.slice(0, 300) || '(empty)'}`);
    return;
  }
  if (parsed.is_error || code !== 0) {
    trial.error = safeError(detail);
    trial.status = classify(`${detail} ${parsed.subtype ?? ''}`, code);
    return;
  }
  trial.answer = parsed.result;
}
