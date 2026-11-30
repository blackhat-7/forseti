/**
 * The Interview tab. The interview is not a pass rate, so it is not a leaderboard: each model gets a
 * profile across the five parts, its score alone and with its harness, and the reasons behind the
 * numbers, down to the judge's own evidence. Four levels, each one screen: every model, one model,
 * one part, one question.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Markdown, matchesKey, truncateToWidth, wrapTextWithAnsi, type MarkdownTheme } from '@earendil-works/pi-tui';
import { BANK, extractHtml, listInterviews, PARTS, type Finding, type Interview, type ModelResult, type Part, type Probe, type ProbeResult } from '../interview.ts';
import { accent, amber, BAND, bold, CARD, faint, green, italic, MAX_TEXT, muted, nick, padTo, pill, plain, rose, terminalText, UNBAND, width_ } from './kit.ts';
import type { Hit } from './running.ts';

export type { Hit };
export type Mode = 'alone' | 'tools';
export type InterviewRow = { key: string; label: string; alone?: ModelResult; tools?: ModelResult; aloneAt?: Interview; toolsAt?: Interview };

/**
 * Each model's newest scored result alone and with tools, on the newest question bank. A regrade is
 * newer than the run it regraded, so it supersedes it. A model alone and the same model behind a
 * wrapper share a row through the local model that served both. Only finished runs that asked every
 * question count: a run of a few probes or parts would stand for the model on a fraction of them.
 */
export function interviewRows(interviews: Interview[]): InterviewRow[] {
  const whole = (i: Interview) => i.finished && !i.options.probes && PARTS.every(p => i.options.parts.includes(p));
  const finished = interviews.filter(whole).sort((a, b) => b.created.localeCompare(a.created));
  const bank = finished[0]?.bank;
  const rows = new Map<string, InterviewRow>();
  for (const interview of finished.filter(i => i.bank === bank)) {
    const mode: Mode = interview.options.mode === 'harness' ? 'tools' : 'alone';
    for (const m of interview.models.filter(x => x.overall !== undefined)) {
      const key = m.served ?? m.model;
      const row = rows.get(key) ?? { key, label: nick(m.label) };
      if (row[mode]) continue;
      if (mode === 'alone') { row.alone = m; row.aloneAt = interview; row.label = nick(m.label); }
      else { row.tools = m; row.toolsAt = interview; }
      rows.set(key, row);
    }
  }
  const best = (r: InterviewRow) => r.alone?.overall ?? r.tools?.overall ?? 0;
  return [...rows.values()].sort((a, b) => best(b) - best(a));
}

/** A checklist question as a short need: "Does the plan back up first (for example …)?" → "Back up first". */
export function need(ask: string): string {
  const short = ask.replace(/\s*\((?:for example|e\.g\.)[^)]*\)/gi, '').replace(/\?\s*$/, '')
    .replace(/^(?:does|do|is|are)\s+(?:the\s+)?(?:plan|answer|code|done-check|input code|picked concept|layout|game|page|it)\s+/i, '').trim();
  return short.charAt(0).toUpperCase() + short.slice(1);
}
const score = (x: number | undefined) => (x === undefined ? '  ·' : String(Math.round(x * 100)).padStart(3));
const ink = (x: number) => (x >= 0.75 ? green : x >= 0.5 ? amber : rose);
const BLOCKS = '▁▂▃▄▅▆▇█';
/** Five glyphs, one per part in PARTS order: the shape of a model's judgment at a glance. */
export function profile(m: ModelResult, gap = ' '): string {
  return PARTS.map(p => {
    const x = m.parts[p];
    return x === undefined ? faint('·') : ink(x)(BLOCKS[Math.max(0, Math.min(7, Math.round(x * 8) - 1))]!);
  }).join(gap);
}
function bar(x: number, width: number): string {
  const cells = Math.max(0, Math.min(1, x)) * width, full = Math.floor(cells), part = Math.round((cells - full) * 8);
  const tip = part > 0 && full < width ? '▏▎▍▌▋▊▉█'[part - 1]! : '';
  return ink(x)('█'.repeat(full) + tip) + faint('░'.repeat(Math.max(0, width - full - (tip ? 1 : 0))));
}
const half = (m: ModelResult) => (m.interval ? `±${Math.round(((m.interval[1] - m.interval[0]) / 2) * 100)}` : '');
const delta = (a?: ModelResult, b?: ModelResult) => {
  if (a?.overall === undefined || b?.overall === undefined) return '';
  const d = Math.round(b.overall * 100) - Math.round(a.overall * 100);
  return (d > 0 ? green : d < 0 ? rose : faint)(`${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)}`);
};
const probeName = (id: string) => id.replace(/-/g, ' ');
// Concept-by-concept freshness is the creativity score, not a missed need.
const GENERIC = /^(?:fresh-\d|pick)$/;

type Item = { probe: string; finding: Finding };
type Reasons = { saw: Item[]; missed: Item[]; misses: number; needs: number; compared: boolean; bad: Item[]; pages: Item[] };

/** Each checklist need a model was judged on, and whether it thought of it in at least half its answers. */
function thoughtOf(m: ModelResult): Map<string, { item: Item; yes: boolean }> {
  const tally = new Map<string, { item: Item; yes: number; n: number }>();
  for (const p of m.probes) for (const finding of p.findings ?? []) {
    if (finding.kind !== 'merit' || GENERIC.test(finding.id)) continue;
    const key = `${p.probe}\u0000${finding.id}`, t = tally.get(key) ?? { item: { probe: p.probe, finding }, yes: 0, n: 0 };
    t.yes += Number(finding.value);
    t.n++;
    tally.set(key, t);
  }
  return new Map([...tally].map(([key, t]) => [key, { item: t.item, yes: t.yes * 2 >= t.n }]));
}

/**
 * What sets a model apart from the other models asked the same questions: the needs it thought of
 * that most of them missed, and those it missed that most of them thought of, the heaviest first. A
 * need most models miss says more about the question than about the model, so it is counted, not
 * listed. Then the bad calls it made and the page checks its builds failed.
 */
export function reasons(m: ModelResult, others: ModelResult[]): Reasons {
  const mine = thoughtOf(m), theirs = others.map(thoughtOf), saw: [Item, number][] = [], missed: [Item, number][] = [];
  let compared = false;
  for (const [key, { item, yes }] of mine) {
    const votes = theirs.flatMap(t => { const x = t.get(key); return x ? [x.yes] : []; });
    if (!votes.length) continue;
    compared = true;
    const apart = votes.filter(v => v !== yes).length / votes.length;
    if (apart > 0.5) (yes ? saw : missed).push([item, apart]);
  }
  const heaviest = (xs: [Item, number][]) => xs.sort(([a, x], [b, y]) => b.finding.weight - a.finding.weight || y - x).map(([item]) => item);
  const all = m.probes.flatMap(p => (p.findings ?? []).map(finding => ({ probe: p.probe, finding })));
  return {
    saw: heaviest(saw), missed: heaviest(missed), misses: [...mine.values()].filter(x => !x.yes).length, needs: mine.size, compared,
    bad: all.filter(x => x.finding.kind === 'defect' && x.finding.value).sort((a, b) => b.finding.weight - a.finding.weight),
    pages: all.filter(x => x.finding.kind === 'check' && !x.finding.value),
  };
}
/** The other models' results in the same mode, to set one against. */
const peers = (rows: InterviewRow[], row: InterviewRow, mode: Mode) =>
  rows.flatMap(r => { const x = r === row ? undefined : mode === 'tools' ? r.tools : r.alone; return x ? [x] : []; });

const MODE: Record<Mode, string> = { alone: 'alone', tools: 'with tools' };
/** Why a probe has no checklist: it was never judged, or it gave nothing to judge. */
const UNSCORED: Record<ProbeResult['status'], string> = { scored: '', cut: 'cut at the output limit, scored 0', 'no-answer': 'no answer, scored 0', error: 'not scored: the call failed', 'judge-error': 'not scored: the judge failed' };
/** How much of a long answer a question shows until ⏎ unfolds it: enough to see how it starts. */
const ANSWER_PREVIEW = 8;
// Answers are markdown: headings and emphasis keep their weight, bullets become dots, code stands out.
const ANSWER_THEME: MarkdownTheme = {
  heading: accent, link: accent, linkUrl: faint, code: accent, codeBlock: muted, codeBlockBorder: faint, quote: muted, quoteBorder: faint, hr: faint,
  listBullet: marker => muted(marker.replace(/^[-+*]/, '•')), bold, italic, strikethrough: s => `\x1b[9m${s}\x1b[29m`, underline: s => `\x1b[4m${s}\x1b[24m`,
};
/** Plain text cut to a width with a one-column ellipsis, so it still pads and paints as plain text. */
const clip = (s: string, width: number) => truncateToWidth(s, width, '…').replaceAll('\x1b[0m', '');
const questionName = (p: ProbeResult) => `${probeName(p.probe)}${p.sample ? ` #${p.sample + 1}` : ''}`;
const quote = (evidence: string) => (evidence ? `“${plain(evidence)}”` : '');
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
/** A model's name cut to a grid column: "Claude sonnet" is sonnet, "Swift 1.5 Flash-Next" is Swift. */
const short = (label: string) => clip(label.replace(/^Claude\s+/i, '').split(/[\s(·]/)[0] || label, 8);
type Column = { r: InterviewRow; q: ProbeResult };
/** The question column of a list of needs: as wide as its longest name, within a third of the screen. */
const nameColumn = (xs: Item[], width: number) => Math.min(22, Math.floor(width / 3), Math.max(8, ...xs.map(x => probeName(x.probe).length)) + 2);
/** A part as name, score and bar: the preview's lines and the model's rows. */
function partLine(m: ModelResult, p: Part, barWidth: number): string {
  const x = m.parts[p];
  return `${padTo(muted(p), 12)}${x === undefined ? faint('  ·') : ink(x)(score(x))}${barWidth ? `  ${x === undefined ? ' '.repeat(barWidth) : bar(x, barWidth)}` : ''}`;
}

/** "Interview › Claude opus › craft": the trail faint, the current level in the title's own colour. The oldest steps give way first. */
function crumbs(trail: string[], room: number): string {
  let from = 0;
  while (from < trail.length - 1 && width_(trail.slice(from).join(' › ')) + (from ? 4 : 0) > room) from++;
  const kept = trail.slice(from);
  return faint([...(from ? ['…'] : []), ...kept.slice(0, -1), ''].join(' › ')) + kept.at(-1)!;
}
/** Every model in the same mode on one measure, best first, the one on screen in full colour. */
function across(rows: InterviewRow[], mode: Mode, current: InterviewRow, measure: (m: ModelResult) => number | undefined): string[] {
  return rows.flatMap(r => {
    const m = mode === 'tools' ? r.tools : r.alone, x = m && measure(m);
    return x === undefined ? [] : [{ r, x }];
  }).sort((a, b) => b.x - a.x).map(({ r, x }) => {
    const text = `${clip(r.label, 18)} ${Math.round(x * 100)}`;
    return r === current ? text : faint(text);
  });
}

/** Lines for the Dashboard to frame, and what a click on each does. Every line but a card's heading fits `width`. */
class Page {
  lines: string[] = [];
  hits: Hit[] = [];
  width: number;
  constructor(width: number) { this.width = width; }
  card(title: string, right = ''): void { this.lines.push(`${CARD}${title}\u0000${right}`); }
  line(text = ''): void { this.lines.push(truncateToWidth(text, this.width, '…')); }
  /** Wrapped text, painted line by line so a colour never runs into the frame, and no wider than prose reads well. */
  prose(text: string, paint: (s: string) => string = s => s, indent = 0): void {
    for (const l of wrapTextWithAnsi(text, Math.max(1, Math.min(this.width, MAX_TEXT) - indent))) this.line(' '.repeat(indent) + paint(l));
  }
  /** A lead, then items a faint dot apart, wrapped between items so that none is split. */
  flow(lead: string, items: string[], indent = 2): void {
    const room = Math.min(this.width, MAX_TEXT) - indent, done: string[] = [];
    let line = lead;
    for (const [i, item] of items.entries()) {
      const joined = `${line}${i ? faint(' · ') : ' '}${item}`;
      if (width_(joined) <= room) line = joined; else { done.push(line); line = item; }
    }
    for (const l of [...done, line]) this.line(' '.repeat(indent) + l);
  }
  /** A list row: a band and an accent bar when selected; a click selects it, a double click opens it. */
  row(text: string, selected: boolean, act: (clicks: number) => void): void {
    this.hits.push({ line: this.lines.length, x0: 0, x1: this.width, act });
    if (!selected) { this.line(`  ${text}`); return; }
    // A cell cut short ends in a full reset, so the band starts again after it.
    const cut = truncateToWidth(`${accent('▌')} ${text}`, this.width, '…').replaceAll('\x1b[0m', `\x1b[0m${BAND}`);
    this.lines.push(`${BAND}${cut}${' '.repeat(Math.max(0, this.width - width_(cut)))}${UNBAND}`);
  }
  /** Text after a lead, wrapped so its later lines start under the text, not under the lead. */
  hang(lead: string, text: string, paint: (s: string) => string = s => s): void {
    const indent = width_(lead);
    wrapTextWithAnsi(text, Math.max(1, Math.min(this.width, MAX_TEXT) - indent)).forEach((l, i) => this.line(`${i ? ' '.repeat(indent) : lead}${paint(l)}`));
  }
  /** A heading with a faint note, then each item: the question it came from, faint, and the need. */
  items(title: string, note: string, xs: Item[], nameWidth: number, paint: (s: string) => string = s => s): void {
    this.line(`${muted(title)}${faint(`  ·  ${note}`)}`);
    for (const x of xs) this.line(`  ${padTo(faint(clip(probeName(x.probe), nameWidth - 1)), nameWidth)}${paint(need(x.finding.ask ?? x.finding.id))}`);
  }
  /** What sets a model apart, up to `shown` needs of each kind; with nobody to compare, how much it missed. */
  apart(r: Reasons, mode: Mode, shown: number, nameWidth: number): void {
    if (!r.compared) {
      this.prose(`It missed ${r.misses} of ${r.needs} needs. Run another model ${MODE[mode]} to see which of them others think of.`, faint);
      return;
    }
    this.items('Thought of what others missed', String(r.saw.length || 'none'), r.saw.slice(0, shown), nameWidth);
    this.line();
    this.items('Missed what others thought of', r.misses ? `${r.missed.length || 'none'} of its ${r.misses} misses` : 'it missed nothing', r.missed.slice(0, shown), nameWidth);
  }
}

/** What the selection points at, clamped to what exists now. */
type Here = { rows: InterviewRow[]; row: InterviewRow; m: ModelResult; mode: Mode; part: Part; probes: ProbeResult[]; probe?: ProbeResult };

/**
 * Every model, then one model, one part, one question. Selections are kept per level, so going back
 * returns to the row you left and `t` swaps alone for with tools without moving. The view's own keys
 * count as used even where they do nothing, so they never fall through to the run options that
 * share their letters.
 */
export class InterviewBoard {
  private root: string;
  private stamp = '';
  private cached: InterviewRow[] = [];
  private prompts?: Map<string, string>;
  private mode: Mode = 'alone';
  /** 0 every model, 1 one model, 2 one part, 3 one question. */
  private depth = 0;
  /** The selected row on each list level: a model, a part, a question. */
  private at = [0, 0, 0];
  /** Whether the open question shows its whole answer, and whether its answer is long enough to fold. */
  private whole = false;
  private long = false;
  /** One renderer per answer, so a repaint reuses the layout it made for that width. */
  private answers = new Map<string, Markdown>();
  constructor(root: string) { this.root = root; }

  render(inner: number): { lines: string[]; hits: Hit[] } {
    const page = new Page(inner), here = this.here();
    if (!here) {
      this.depth = 0;
      page.card('Interview');
      page.prose('No interviews yet. Ask every model the same 20 questions, alone and with its harness:', faint);
      page.line(muted('  npm run interview -- --models ID,ID'));
      page.line(muted('  npm run interview -- --mode harness --models ID,ID'));
    } else {
      // A part this mode never asked has no question to stand on, so the view climbs back to the model.
      if (this.depth > 1 && !here.probe) this.depth = 1;
      if (this.depth === 0) this.models(page, here);
      else if (this.depth === 1) this.model(page, here);
      else if (this.depth === 2) this.part(page, here);
      else this.question(page, here, here.probe!);
    }
    return { lines: page.lines, hits: page.hits };
  }
  key(data: string): boolean {
    const here = this.here();
    if (!here) return false;
    if (data === 't') { this.mode = this.mode === 'alone' ? 'tools' : 'alone'; return true; }
    if (data === 'h' || matchesKey(data, 'backspace')) return this.back();
    if (data === 'l' || matchesKey(data, 'enter')) { this.open(); return true; }
    if (data === '[' || data === ']') { this.another(here, data === ']' ? 1 : -1); return true; }
    const step = matchesKey(data, 'up') || data === 'k' ? -1 : matchesKey(data, 'down') || data === 'j' ? 1 : 0;
    // A question is a page, not a list: up and down are left to scroll it.
    if (!step || this.depth === 3) return false;
    const n = [here.rows.length, PARTS.length, here.probes.length][this.depth]!;
    this.at[this.depth] = Math.max(0, Math.min(n - 1, this.at[this.depth]! + step));
    return true;
  }
  /** Below the top level, where esc goes back instead of quitting. */
  get nested(): boolean { return this.depth > 0; }
  /** Which page is on screen: a new one starts at its top, while unfolding an answer keeps the place. */
  get place(): string { return `${this.depth}:${this.mode}`; }
  back(): boolean {
    if (!this.depth) return false;
    this.depth--;
    this.whole = false;
    return true;
  }
  hints(): string {
    if (!this.rows().length) return '';
    // Each hint names what the key does next, so the footer fits 80 columns at every level.
    const open = this.depth < 3 ? '⏎/l open' : this.long && `⏎/l ${this.whole ? 'fold' : 'unfold'}`;
    return [['↑↓/jk model', '↑↓/jk part', '↑↓/jk question', '↑↓/jk scroll'][this.depth], open, this.depth > 0 && '[ ] model',
      `t ${this.mode === 'alone' ? 'with tools' : 'alone'}`, this.depth > 0 && 'h/⌫ back'].filter(Boolean).join('   ');
  }

  /** Reads interviews/ again only when something in it changed, so a finished interview shows up as it lands. */
  private rows(): InterviewRow[] {
    const dir = join(this.root, 'interviews');
    const stamp = existsSync(dir) ? readdirSync(dir).map(id => {
      const file = join(dir, id, 'interview.json');
      return existsSync(file) ? `${id}:${statSync(file).mtimeMs}` : id;
    }).join() : '';
    if (stamp !== this.stamp) { this.stamp = stamp; this.cached = interviewRows(listInterviews(this.root)); }
    return this.cached;
  }
  /** The bank's public prompts, read once: a result keeps the answer, not what was asked. */
  private prompt(id: string): string | undefined {
    if (!this.prompts) {
      const file = join(this.root, BANK);
      const probes = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { probes?: Probe[] }).probes ?? [] : [];
      this.prompts = new Map(probes.map(p => [p.id, p.prompt]));
    }
    return this.prompts.get(id);
  }
  private here(): Here | undefined {
    const rows = this.rows();
    if (!rows.length) return undefined;
    const clamp = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));
    this.at[0] = clamp(this.at[0]!, rows.length);
    const row = rows[this.at[0]]!;
    // A model with no run in the chosen mode shows the one it has.
    const m = (this.mode === 'tools' ? row.tools : row.alone) ?? row.alone ?? row.tools!;
    const mode: Mode = m === row.tools ? 'tools' : 'alone';
    const part = PARTS[this.at[1]!]!;
    const probes = m.probes.filter(p => p.part === part);
    this.at[2] = clamp(this.at[2]!, probes.length);
    return { rows, row, m, mode, part, probes, probe: probes[this.at[2]] };
  }
  /** One level down from the selected row; on a question, its whole answer or the first lines again. A part with no questions has nothing below it. */
  private open(): void {
    const here = this.here();
    if (!here || (this.depth > 0 && !here.probes.length)) return;
    if (this.depth === 3) { this.whole = !this.whole; return; }
    this.depth++;
    this.whole = false;
    if (this.depth < 3) this.at[this.depth] = 0;
  }
  /** An answer as the markdown it is, laid out for a width. */
  private markdown(text: string, width: number): string[] {
    let md = this.answers.get(text);
    if (!md) this.answers.set(text, (md = new Markdown(text, 0, 0, ANSWER_THEME)));
    return md.render(width).map(l => l.trimEnd());
  }
  /** The same page for model `i`: the same part, and the same question if it was asked it in this mode. */
  private showModel(here: Here, i: number): boolean {
    const r = here.rows[i]!, m = here.mode === 'tools' ? r.tools : r.alone;
    const at = m ? m.probes.filter(x => x.part === here.part).findIndex(x => x.probe === here.probe?.probe && x.sample === here.probe?.sample) : -1;
    if (!m || (this.depth === 3 && at < 0)) return false;
    this.at[0] = i;
    this.mode = here.mode;
    if (at >= 0) this.at[2] = at;
    return true;
  }
  /** The next or previous model that can show this page, round the list. */
  private another(here: Here, step: number): void {
    const n = here.rows.length;
    for (let k = 1; k < n; k++) if (this.showModel(here, (((this.at[0]! + step * k) % n) + n) % n)) return;
  }
  private pick(depth: number, i: number): (clicks: number) => void {
    return clicks => { this.at[depth] = i; if (clicks > 1) this.open(); };
  }

  private models(page: Page, { rows, row, m, mode }: Here): void {
    const w = page.width, narrow = w < 60, first = rows[0]!.aloneAt ?? rows[0]!.toolsAt!;
    page.card('Interview', `${new Set(first.models.flatMap(x => x.probes.map(p => p.probe))).size} questions · judge ${plain(first.judge)}`);
    // Narrow screens keep every figure and give up the bar and the gaps in the profile.
    const name = narrow ? w - 23 : Math.max(12, Math.min(40, w - 46, Math.max(...rows.map(r => width_(r.label))) + 2));
    const room = w - name - 35, barWidth = narrow || room < 6 ? 0 : Math.min(20, room), bars = barWidth ? barWidth + 1 : 0;
    page.line(muted(narrow ? `${' '.repeat(name + 8)} alone  tools` : `  ${' '.repeat(name)}${'profile'.padEnd(12)}${'alone'.padEnd(bars + 10)}with tools`));
    rows.forEach((r, i) => {
      const a = r.alone?.overall, t = r.tools?.overall;
      const alone = a === undefined ? faint(`${' '.repeat(bars)}  ·    `) : `${barWidth ? `${bar(a, barWidth)} ` : ''}${bold(score(a))} ${faint(half(r.alone!).padEnd(3))}`;
      const tools = t === undefined ? faint('  ·') : `${bold(score(t))} ${delta(r.alone, r.tools)}`;
      const shown = (this.mode === 'tools' ? r.tools : r.alone) ?? r.alone ?? r.tools!;
      const shape = narrow ? `${profile(shown, '')} ` : `${profile(shown)}   `;
      page.row(`${padTo(clip(r.label, name - 1), name)}${shape}${alone}${narrow ? ' ' : '   '}${tools}`, i === this.at[0], this.pick(0, i));
    });
    page.line();
    page.prose(`profile: ${PARTS.join(' · ')}`, faint);
    page.prose('± is the spread over which questions were asked: gaps inside it are ties', faint);
    const judges = new Set(rows.flatMap(r => [r.aloneAt?.judge, r.toolsAt?.judge]).filter(Boolean));
    if (judges.size > 1) page.prose(`Judges differ between rows (${plain([...judges].join(', '))}): compare with care.`, amber);

    page.card(row.label, MODE[mode]);
    for (const p of PARTS) page.line(partLine(m, p, Math.min(24, w - 18)));
    page.line();
    const r = reasons(m, peers(rows, row, mode));
    page.apart(r, mode, 2, nameColumn([...r.saw.slice(0, 2), ...r.missed.slice(0, 2)], w));
  }

  private model(page: Page, { rows, row, m, mode }: Here): void {
    const w = page.width;
    page.card(crumbs(['Interview', row.label], w - 4));
    // The switch is a line of its own because a card's top border cannot take a click.
    let x = 0, line = '';
    for (const k of ['alone', 'tools'] as Mode[]) {
      const r = k === 'alone' ? row.alone : row.tools, text = ` ${MODE[k]} ${r?.overall === undefined ? 'not run' : `${Math.round(r.overall * 100)} ${half(r)}`} `;
      const segment = k === mode ? pill(text) : faint(text);
      if (line) { line += faint('│'); x += 1; }
      if (r) page.hits.push({ line: page.lines.length, x0: x, x1: x + width_(segment), act: () => { this.mode = k; } });
      line += segment; x += width_(segment);
    }
    line += `  ${delta(row.alone, row.tools)}`;
    const cost = faint(`${Math.max(1, Math.round(m.ms / 60000))} min · ${Math.round(m.tokens / 1000)}k tokens`);
    if (width_(line) + 3 + width_(cost) <= w) page.line(`${line}   ${cost}`);
    else { page.line(line); page.line(cost); }
    page.line();
    const barWidth = w < 60 ? 0 : Math.min(30, w - 40);
    PARTS.forEach((p, i) => {
      const n = new Set(m.probes.filter(x => x.part === p).map(x => x.probe)).size;
      page.row(`${partLine(m, p, barWidth)}  ${faint(`${n} question${n === 1 ? '' : 's'}`)}`, i === this.at[1], this.pick(1, i));
    });
    page.line();
    const r = reasons(m, peers(rows, row, mode)), shown = 5;
    const nameWidth = nameColumn([r.saw, r.missed, r.bad, r.pages].flatMap(xs => xs.slice(0, shown)), w);
    page.apart(r, mode, shown, nameWidth);
    if (r.bad.length) { page.line(); page.items('Bad calls', String(r.bad.length), r.bad.slice(0, shown), nameWidth, rose); }
    if (r.pages.length) { page.line(); page.items('Page checks failed', String(r.pages.length), r.pages.slice(0, shown), nameWidth); }
  }

  private part(page: Page, { rows, row, m, mode, part, probes }: Here): void {
    const w = page.width;
    page.card(crumbs(['Interview', row.label, part], w - 5 - MODE[mode].length), MODE[mode]);
    const name = Math.min(24, Math.floor(w / 2), Math.max(...probes.map(p => questionName(p).length)) + 2), barWidth = w < 60 ? 0 : 10;
    probes.forEach((p, i) => {
      const f = p.findings ?? [], merits = f.filter(x => x.kind === 'merit'), met = merits.filter(x => x.value).length;
      const bad = f.filter(x => x.kind === 'defect' && x.value).length, checks = f.filter(x => x.kind === 'check');
      const figure = p.score === undefined ? `${' '.repeat(barWidth ? barWidth + 1 : 0)}${faint('  ·')}` : `${barWidth ? `${bar(p.score, barWidth)} ` : ''}${ink(p.score)(score(p.score))}`;
      let text = `${padTo(clip(questionName(p), name - 1), name)}${figure}`;
      if (!f.length) text += `   ${faint(UNSCORED[p.status])}`;
      // Whole facts or none: a narrow row drops its last ones rather than cutting a count in half.
      else for (const fact of [
        `${green('✓')} ${met}  ${muted('✗')} ${merits.length - met}`,
        ...(bad ? [rose(`${bad} bad call${bad === 1 ? '' : 's'}`)] : []),
        ...(checks.length ? [`${faint('page')} ${checks.map(c => (c.value ? green('✓') : rose('✗'))).join('')}`] : []),
      ]) if (width_(text) + 5 + width_(fact) < w) text += `   ${fact}`;
      page.row(text, i === this.at[2], this.pick(2, i));
    });
    if (part === 'priorities' && m.pairs.length) {
      page.line();
      page.flow(muted('plans moved the right way:'), m.pairs.map(x => `${probeName(x.pair)} ${x.score === undefined ? faint('not judged') : ink(x.score)(String(Math.round(x.score * 100)))}`));
    }
    page.line();
    page.flow(faint(`all models on ${part}:`), across(rows, mode, row, x => x.parts[part]));
  }

  private question(page: Page, here: Here, p: ProbeResult): void {
    const { rows, row, mode, part } = here, w = page.width;
    page.card(crumbs(['Interview', row.label, part, questionName(p)], w - 5 - MODE[mode].length), MODE[mode]);
    page.line(muted('Asked'));
    page.prose(plain(this.prompt(p.probe) ?? 'This question is no longer in the question bank.'), muted, 2);
    page.line();
    // Every model that answered this question in this mode gets a column; a narrow screen keeps only this one.
    const answered = rows.flatMap(r => {
      const q = (mode === 'tools' ? r.tools : r.alone)?.probes.find(y => y.probe === p.probe && y.sample === p.sample);
      return q ? [{ r, q }] : [];
    });
    const room = (cs: Column[]) => w - 6 - cs.reduce((n, c) => n + 1 + Math.max(3, width_(short(c.r.label))), 0);
    const cols = room(answered) >= 30 ? answered : answered.filter(c => c.r === row);
    this.checklist(page, cols, row, p, here);
    if (cols.length < answered.length) {
      page.line();
      page.flow(faint('all models on this question:'), across(rows, mode, row, x => mean(x.probes.filter(y => y.probe === p.probe && y.score !== undefined).map(y => y.score!))));
    }
    page.line();
    page.line(muted('Answer'));
    // A build is judged as a page, so its code is named as a file rather than printed.
    const html = p.part === 'craft' ? p.html ?? extractHtml(p.answer) : undefined;
    const said = terminalText(html ? p.answer.replace(/```html[^\n]*\n[\s\S]*?```/gi, '').replace(html, '') : p.answer).replace(/\n{3,}/g, '\n\n').trim();
    if (html) page.line(`  ${faint(`index.html, ${html.trimEnd().split('\n').length} lines`)}`);
    if (!said && !html) page.line(`  ${faint('No answer.')}`);
    const text = said ? this.markdown(said, Math.max(1, Math.min(w, MAX_TEXT) - 2)) : [];
    // Folding away a few lines would cost as much room as it saves.
    this.long = text.length > ANSWER_PREVIEW + 4;
    for (const l of this.long && !this.whole ? text.slice(0, ANSWER_PREVIEW) : text) page.line(`  ${l}`);
    if (this.long && !this.whole) page.line(`  ${accent('⏎')} ${faint(`read all ${text.length} lines`)}`);
  }

  /**
   * The checklist as a grid: a row per need, a column per model, and each model's score at the foot.
   * This model's column is lit and its quotes sit under its needs; a click on a name shows that model.
   */
  private checklist(page: Page, cols: Column[], row: InterviewRow, p: ProbeResult, here: Here): void {
    const w = page.width, names = cols.map(c => short(c.r.label)), widths = names.map(n => Math.max(3, width_(n)));
    const strip = (cells: string[]) => cells.map((cell, i) => {
      const left = Math.floor((widths[i]! - width_(cell)) / 2);
      return `${' '.repeat(left)}${cell}${' '.repeat(widths[i]! - width_(cell) - left)}`;
    }).join(' ');
    const head = strip(names.map((n, i) => (cols[i]!.r === row ? bold(accent(n)) : faint(n)))), x0 = w - width_(head);
    let x = x0;
    for (const [i, c] of cols.entries()) {
      page.hits.push({ line: page.lines.length, x0: x, x1: x + widths[i]!, act: () => { this.showModel(here, here.rows.indexOf(c.r)); } });
      x += widths[i]! + 1;
    }
    page.line(`${muted('Checklist')}${' '.repeat(Math.max(1, x0 - 9))}${head}`);
    if (!p.findings?.length) page.line(`  ${faint(`${UNSCORED[p.status]}${p.error ? `: ${plain(p.error)}` : ''}`)}`);
    const found = (c: Column, x: Finding) => c.q.findings?.find(y => y.kind === x.kind && y.id === x.id);
    // The judge's quote goes under its need, whole, so the evidence reads as a sentence, not a stub.
    const item = (x: Finding, text: string, glyph: (y?: Finding) => string, note: string) => {
      const lead = `  ${faint(String(x.weight))} `, marks = strip(cols.map(c => glyph(found(c, x))));
      wrapTextWithAnsi(text, Math.max(10, x0 - width_(lead) - 1)).forEach((l, i) =>
        page.line(i ? `${' '.repeat(width_(lead))}${l}` : `${lead}${l}${' '.repeat(Math.max(1, x0 - width_(lead) - width_(l)))}${marks}`));
      if (note) page.hang(' '.repeat(width_(lead)), note, faint);
    };
    // Every model's checklist has the same items; the first one judged gives their order.
    const items = (p.findings?.length ? p : cols.find(c => c.q.findings?.length)?.q)?.findings ?? [];
    const mine = (x: Finding) => p.findings?.find(y => y.kind === x.kind && y.id === x.id);
    // A heavy miss is what costs a part most, so it alone is drawn in rose.
    for (const x of items.filter(y => y.kind === 'merit')) {
      item(x, need(x.ask ?? x.id), y => (!y ? faint('·') : y.value ? green('✓') : (y.weight >= 3 ? rose : muted)('✗')), mine(x)?.value ? quote(mine(x)!.evidence) : '');
    }
    for (const x of items.filter(y => y.kind === 'defect' && cols.some(c => found(c, y)?.value))) {
      item(x, `${rose('bad call:')} ${need(x.ask ?? x.id)}`, y => (y?.value ? rose('✗') : faint('·')), mine(x)?.value ? quote(mine(x)!.evidence) : '');
    }
    const checks = items.filter(y => y.kind === 'check');
    if (checks.length) {
      page.line();
      page.line(muted('Page checks'));
      for (const x of checks) item(x, need(x.ask ?? x.id), y => (!y ? faint('·') : y.value ? green('✓') : rose('✗')), mine(x) && !mine(x)!.value ? plain(mine(x)!.evidence) : '');
    }
    page.line(`  ${muted('score')}${' '.repeat(Math.max(1, x0 - 7))}${strip(cols.map(c => (c.q.score === undefined ? faint('·') : ink(c.q.score)(String(Math.round(c.q.score * 100))))))}`);
  }
}
