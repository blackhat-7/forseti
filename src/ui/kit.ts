import { stripVTControlCharacters } from 'node:util';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import type { AuthInfo, ModelConfig, Task, Tier } from '../types.ts';
import { modelLabel } from '../report.ts';

/** Shared look and small layout helpers for every screen. */
// Strip whole terminal strings first, then remaining controls (including bidi).
export function terminalText(value: unknown): string {
  return stripVTControlCharacters(String(value)
    .replace(/(?:\x1b[P_^X]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c|$)/g, ''))
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩]/g, '');
}
export const plain = (value: unknown) => terminalText(value).replace(/\n/g, ' ');
export function terminalReport(markdown: string): string {
  let headers: string[] = [];
  return terminalText(markdown).split('\n').flatMap(line => {
    if (!line.startsWith('|')) { headers = []; return [line]; }
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map(cell => cell.trim().replaceAll('\\|', '|'));
    if (!headers.length) { headers = cells; return []; }
    if (cells.every(cell => /^[-:]+$/.test(cell))) return [];
    return [cells[0], ...cells.slice(1).map((cell, i) => `  ${headers[i + 1]}: ${cell}`), ''];
  }).join('\n');
}
// Kanagawa Dragon: one warm near-black base, one blue-grey accent for anything interactive, and
// colour only where it carries meaning. Keys are the roles; comments are the palette's own names.
export type RGB = readonly [number, number, number];
export const PALETTE = {
  base: [24, 22, 22] /* dragonBlack3 */, text: [197, 201, 197] /* dragonWhite */, band: [40, 39, 39] /* dragonBlack4 */,
  border: [98, 94, 90] /* dragonBlack6 */, track: [40, 39, 39] /* dragonBlack4 */,
  accent: [139, 164, 176] /* dragonBlue2 */, cyan: [137, 146, 167] /* dragonViolet */, teal: [142, 164, 162] /* dragonAqua */,
  green: [135, 169, 135] /* dragonGreen2 */, amber: [196, 178, 138] /* dragonYellow */, rose: [196, 116, 110] /* dragonRed */,
  muted: [166, 166, 156] /* dragonGray */, faint: [115, 124, 115] /* dragonAsh */, gold: [230, 195, 132] /* carpYellow */,
} as const satisfies Record<string, RGB>;
export const ink = (r: number, g: number, b: number) => (s: string) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
const fg = (c: RGB) => `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;
const bgOf = (c: RGB) => `\x1b[48;2;${c[0]};${c[1]};${c[2]}m`;
const BASE_BG = bgOf(PALETTE.base);
export const BACKDROP = `${BASE_BG}${fg(PALETTE.text)}`;
// A selected row's band, one step lighter than the backdrop; UNBAND returns to it so the band
// never bleeds past the row it marks.
export const BAND = bgOf(PALETTE.band);
export const UNBAND = BASE_BG;
export const accent = ink(...PALETTE.accent);
export const cyan = ink(...PALETTE.cyan);
export const teal = ink(...PALETTE.teal);
export const green = ink(...PALETTE.green);
export const amber = ink(...PALETTE.amber);
export const rose = ink(...PALETTE.rose);
export const muted = ink(...PALETTE.muted);
export const faint = ink(...PALETTE.faint);
export const gold = ink(...PALETTE.gold);
/** Card frames: quieter than any text, so the frame groups without competing. */
export const edge = ink(...PALETTE.border);
/** One colour per model on the comparison chart, so a model reads as the same bar in every group. */
export const SERIES_RGB: RGB[] = [PALETTE.accent, [182, 146, 123] /* dragonOrange */, PALETTE.green, PALETTE.cyan, PALETTE.amber, [162, 146, 163] /* dragonPink */];
export const SERIES = SERIES_RGB.map(c => ink(...c));
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map(i => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as unknown as RGB;
/** Each character a step between two colours: the brand mark and the header rule. */
export function gradient(text: string, from: RGB, to: RGB): string {
  const chars = [...text], n = Math.max(1, chars.length - 1);
  return chars.map((c, i) => (c === ' ' ? c : fg(mix(from, to, i / n)) + c)).join('') + '\x1b[39m';
}
const EIGHTHS = '▏▎▍▌▋▊▉';
/**
 * A smooth bar on a dark track: brighter towards the right of the full width, so a longer bar also
 * ends brighter, with eighth-blocks for sub-cell precision. `extra` is a second, grey segment after
 * the fill (partial credit). Glyphs stay block characters so the bar reads the same as plain text.
 */
export function meter(rate: number, width: number, color: RGB, extra = 0, dim = false): string {
  if (width <= 0) return '';
  const cells = Math.max(0, Math.min(1, rate)) * width, full = Math.floor(cells);
  let eighth = Math.round((cells - full) * 8);
  const whole = eighth === 8 ? full + 1 : full;
  if (eighth === 8) eighth = 0;
  const rest = Math.max(whole + (eighth ? 1 : 0), Math.min(width, Math.round(Math.max(0, Math.min(1, extra)) * width)));
  const shade = (i: number) => (dim ? PALETTE.faint : mix(mix(color, PALETTE.base, 0.45), color, width > 1 ? i / (width - 1) : 1));
  let out = '';
  for (let i = 0; i < whole; i++) out += fg(shade(i)) + '█';
  if (eighth && whole < width) out += bgOf(PALETTE.track) + fg(shade(whole)) + EIGHTHS[eighth - 1] + BASE_BG;
  const used = whole + (eighth && whole < width ? 1 : 0);
  out += fg([87, 84, 80]) + '█'.repeat(Math.max(0, rest - used));
  out += fg(PALETTE.track) + '█'.repeat(Math.max(0, width - Math.max(used, rest)));
  return `${out}\x1b[39m`;
}
export const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
export const theme = { selectedPrefix: accent, selectedText: accent, description: muted, scrollInfo: faint, noMatch: amber };
export const italic = (s: string) => `\x1b[3m${s}\x1b[23m`;
export const tabs = ['Home', 'Live', 'Models', 'Tests', 'Runs', 'Settings'];
/** Plain names for what a test is graded on; the dimension ids are rubric vocabulary. */
export const GRADED_ON: Record<Task['dimensions'][number], string> = { correctness: 'correct answer', instructions: 'output format', tools: 'tool use', design: 'code design', hygiene: 'safe-code gate' };
export const THINKING: ModelConfig['thinking'][] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const JUDGE_FIELDS = ['Reviewer', 'Model', 'Thinking', 'Rounds'];
/** Settings rows: the reviewer fields, then the local server address. */
export const LOCAL_ROW = JUDGE_FIELDS.length;
/** Per-trial time limit. A ladder rather than free entry: these are the values worth choosing. */
export const TIMEOUTS = [60, 180, 300, 600, 900, 1800];
/** Tool-call turns per trial. Too low censors outcomes; too high spends plan quota on stragglers. */
export const TURNS = [12, 20, 40, 60, 100];
/** Tries a run makes at once. Saved to your config; local-server models still go one at a time. */
export const PARALLEL = [1, 2, 4, 8];
export const dot = (on: boolean) => (on ? green('●') : faint('○'));
/** "2026-09-20T14-31-08-443Z-6d55ccee" reads as "09-20 14:31"; anything else is shown as it is. */
export const runWhen = (id: string) => (/^\d{4}-\d{2}-\d{2}T/.test(id) ? `${id.slice(5, 10)} ${id.slice(11, 13)}:${id.slice(14, 16)}` : id);
/** "Claude sonnet · via Claude Code / 14-31-08" is provenance; a column needs "Claude sonnet". */
export const nick = (label: string) => modelLabel(plain(label).split(' / ')[0]!.split(' · ')[0]!.trim());
/** A task's difficulty as one coloured word, so a hard try is told apart from an easy one at a glance. */
export const TIER_INK = { basic: teal, standard: amber, hard: rose } as const;
export const tierTag = (tier?: Tier) => (tier ? TIER_INK[tier](tier) : '');
/** "under a minute", "46 min", "1 h 20 min": an estimate, so no false precision. */
export function remaining(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
/** Marks a line as the start of a card: its title and right-hand note follow. Never printed. */
export const CARD = '\u0000card\u0000';
/** Closes the open card early, so lines after it (tiles, side-by-side cards) pass through as drawn. */
export const END = '\u0000end\u0000';
export const pill = (s: string) => `${bgOf(PALETTE.accent)}${fg(PALETTE.base)}\x1b[1m${s}\x1b[22m\x1b[39m${BASE_BG}`;
/** A filled background chip: a state (PASS, SCORED, NOT RUN) or a dialog's y/n choice, never a tab. */
export const CHIP_GREEN = bgOf(PALETTE.green), CHIP_AMBER = bgOf(PALETTE.amber), CHIP_ROSE = bgOf(PALETTE.rose), CHIP_MUTED = bgOf(PALETTE.band), CHIP_ACCENT = bgOf(PALETTE.accent);
export const chip = (color: string, s: string) => `${color}${color === CHIP_MUTED ? fg(PALETTE.text) : fg(PALETTE.base)}\x1b[1m ${s} \x1b[22m\x1b[39m${UNBAND}`;
/** The footer's rule. */
export const hairline = (width: number) => edge('─'.repeat(Math.max(0, width)));
/** The header's rule: the accent fading into the frame colour, the one decorative touch on screen. */
export const glowline = (width: number) => gradient('─'.repeat(Math.max(0, width)), PALETTE.accent, PALETTE.border);
/** A status line reads as a toast: green settled, amber in progress or asking, rose gone wrong. */
export function toast(text: string): string {
  if (/^error:|failed|no answer from|run stopped:|^local server: /i.test(text)) return `${rose('✗')} ${rose(text)}`;
  if (/cancel|interrupted|already ended|refreshing|listing|starting run|press esc|not started|no prompt is sent/i.test(text)) return `${amber('◌')} ${amber(text)}`;
  return `${green('✓')} ${green(text)}`;
}
/**
 * Draws a rounded card around each section a heading opened, trimming blank lines at its edges
 * and leaving one blank line between cards. Lines outside any card pass through unchanged.
 */
/**
 * `where[i]` receives the output line that input line `i` landed on, or stays unset when the line
 * was trimmed, so something registered against an input line can be found again on screen.
 */
export function cards(lines: string[], outer: number, boxed = true, where: number[] = []): string[] {
  const out: string[] = [];
  let open: { title: string; right: string; body: [string, number][] } | undefined;
  const flush = () => {
    if (!open) return;
    const body = open.body.slice(open.body.findIndex(([l]) => width_(l) > 0));
    while (body.length && !width_(body.at(-1)![0])) body.pop();
    if (!open.body.some(([l]) => width_(l) > 0)) body.length = 0;
    while (out.length && !width_(out.at(-1)!)) out.pop();
    if (out.length) out.push('');
    if (!boxed) {
      out.push(truncateToWidth(bold(accent(open.title)) + (open.right ? faint(`  ${open.right}`) : ''), outer));
      for (const [line, i] of body) { where[i] = out.length; out.push(line); }
      open = undefined;
      return;
    }
    let title = truncateToWidth(open.title, Math.max(1, outer - 8)), right = open.right;
    if (width_(title) + width_(right) + 9 > outer) right = '';
    const fill = Math.max(1, outer - 5 - width_(title) - (right ? width_(right) + 2 : 0));
    out.push(edge('╭─ ') + bold(accent(title)) + edge(` ${'─'.repeat(fill)}`) + (right ? ` ${muted(right)} ` : '') + edge('╮'));
    for (const [line, i] of body) { const t = truncateToWidth(line, outer - 4); where[i] = out.length; out.push(`${edge('│')} ${t}${' '.repeat(Math.max(0, outer - 4 - width_(t)))} ${edge('│')}`); }
    out.push(edge(`╰${'─'.repeat(Math.max(0, outer - 2))}╯`));
    open = undefined;
  };
  for (const [i, line] of lines.entries()) {
    if (line === END) { flush(); continue; }
    if (line.startsWith(CARD)) { flush(); const [title = '', right = ''] = line.slice(CARD.length).split('\u0000'); open = { title, right, body: [] }; }
    else if (open) open.body.push([line, i]);
    else { where[i] = out.length; out.push(line); }
  }
  flush();
  return out;
}
/**
 * Cards side by side, each given as card lines (a CARD heading, then its body), sharing `outer`
 * evenly with one column between them. Shorter cards are padded with blank lines below.
 */
export function besides(blocks: string[][], outer: number, boxed = true): string[] {
  if (!boxed) return blocks.flatMap((b, i) => [...(i ? [''] : []), ...cards(b, outer, false)]);
  const n = blocks.length, w = Math.floor((outer - (n - 1)) / n);
  const drawn = blocks.map(b => cards(b, w));
  const tall = Math.max(...drawn.map(d => d.length));
  // Boxed cards grow to the tallest one, so a row of tiles has one bottom edge.
  const even = drawn.map((d, k) => {
    if (d.length === tall) return d;
    const body = d.slice(0, -1), filler = `${edge('│')}${' '.repeat(Math.max(0, w - 2))}${edge('│')}`;
    return [...body, ...Array.from({ length: tall - d.length }, () => filler), d.at(-1)!];
  });
  return Array.from({ length: tall }, (_, i) => even.map(d => padTo(d[i] ?? '', w + 1)).join('').trimEnd());
}
/** "r run   P at once" → each key in the accent, its meaning faint, so the eye finds keys first. */
export function keyHints(text: string, width: number): string {
  const items = text.split(/ {3,}/).filter(Boolean).map(item => { const [key = '', ...rest] = item.split(/ (?=[a-z(])/); return rest.length ? `${bold(accent(key))} ${muted(rest.join(' '))}` : faint(key); });
  let out = '';
  for (const item of items) { const next = out ? `${out}   ${item}` : item; if (width_(next) > width) break; out = next; }
  return out;
}
/** Truncates or pads to a column, so feed rows line up at any width. */
export function padTo(text: string, w: number): string {
  const t = truncateToWidth(text, Math.max(1, w - 1));
  return t + ' '.repeat(Math.max(0, w - width_(t)));
}
/** "45s", "4.2m", "1h 20m": short enough for a feed column, exact enough to plan around. */
export function duration(ms: number): string {
  const s = ms / 1000;
  return s < 60 ? `${Math.max(1, Math.round(s))}s` : s < 3600 ? `${(s / 60).toFixed(1)}m` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
}
export function statusInk(status: string): (s: string) => string {
  if (['passed', 'completed'].includes(status)) return green;
  if (['failed', 'cancelled', 'interrupted'].includes(status)) return amber;
  if (status === 'running') return accent;
  return muted;
}
export function billingInk(billing: AuthInfo['billing']): string {
  if (billing === 'subscription') return teal('subscription');
  if (billing === 'control') return faint('synthetic control');
  if (billing === 'local') return teal('no charge');
  return amber(billing);
}
/** Controls already say "synthetic control" in their mode; never print it twice. */
export function authLine(auth: AuthInfo): string {
  const pill = auth.ready ? green('READY') : rose('NOT READY');
  return auth.billing === 'control' ? `${pill}   ${faint(plain(auth.mode))}` : `${pill}   ${muted(plain(auth.mode))}   ${billingInk(auth.billing)}`;
}
/** Fixed label/value/hint columns so settings read as a table instead of ad-hoc spacing. */
export function field(label: string, value: string, hint: string): string {
  const pad = (n: number) => ' '.repeat(Math.max(2, n));
  return `${muted(label)}${pad(14 - label.length)}${value}${pad(14 - width_(value))}${faint(hint)}`;
}
/**
 * States in one line which credential every call will use. An API key is never implied: if one
 * would be used it is named here, before anything runs, and it still has to clear the billing
 * prompt afterwards.
 */
export function creditLine(entries: { label: string; auth: AuthInfo }[]): string {
  const live = entries.filter(e => e.auth.billing !== 'control');
  if (!live.length) return faint('Synthetic controls only. No model is called and no credential is used.');
  const keyed = live.filter(e => ['metered', 'unknown'].includes(e.auth.billing));
  if (!keyed.length) {
    const local = live.filter(e => e.auth.billing === 'local').length;
    const who = local === live.length ? 'Your own local server only' : local ? 'Subscription logins and your own local server' : 'Subscription logins only';
    return teal(`${who} (${count(live.length, 'call site')}). No API key will be used.`);
  }
  return amber(`${count(keyed.length, 'call site')} would use a metered API key: ${keyed.map(e => e.label).join(', ')}`);
}
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const tries = (n: number) => `${n} ${n === 1 ? 'try' : 'tries'}`;
export const width_ = (s: string) => visibleWidth(stripVTControlCharacters(s));
export const pct = (rate: number | null) => (rate === null ? 'n/a' : `${Math.round(rate * 100)}%`);
export const rateInk = (rate: number | null) => (rate === null ? faint : rate === 1 ? green : rate >= 0.5 ? amber : rose);
/** Long prose stays readable on ultrawide terminals instead of running the full width. */
export const MAX_TEXT = 94;
export const LIST_WIDTH = 44;
/** Side-by-side panes on wide terminals; stacked when there is not room for both. */
export function twoColumn(left: string[], right: string[], inner: number, leftWidth: number): string[] {
  if (!right.length) return left;
  if (inner < leftWidth + 32) return [...left, '', ...right];
  return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => {
    // A faint rule between the list and its details keeps two columns from reading as one.
    const cell = truncateToWidth(left[i] ?? '', leftWidth - 3);
    return `${cell}${' '.repeat(Math.max(1, leftWidth - 2 - width_(cell)))}${edge('│')} ${right[i] ?? ''}`;
  });
}
/**
 * Every table in the UI: a left-aligned name column, then right-aligned figures. Numbers in one
 * column line up under their heading, which is what makes three models readable at a glance.
 */
export function table(rows: string[][], widths: number[]): string[] {
  return rows.map(cells => cells.map((cell, i) => {
    const text = truncateToWidth(cell, widths[i]!);
    const pad = ' '.repeat(Math.max(0, widths[i]! - width_(text)));
    return i === 0 ? text + pad : pad + text;
  }).join('  ').trimEnd());
}
