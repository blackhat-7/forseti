import test from 'node:test';
import assert from 'node:assert/strict';

type Io = { sh: { readFile(path: string): string | null; relative(path: string): string; isDir(path: string): boolean } };
type Result = { out?: string[]; err?: string[]; code?: number };
const { TOOLS, unifiedDiff } = await import(new URL('../suites/personal/private/ops/shell.mjs', import.meta.url).href) as {
  TOOLS: Record<string, (args: string[], io: Io) => Result>;
  unifiedDiff: (a: string[], b: string[], from?: string, to?: string) => string[];
};
const workspace = (texts: Record<string, string>): Io => ({ sh: { readFile: p => texts[p] ?? null, relative: p => p, isDir: () => false } });
const text = (lines: string[]) => `${lines.join('\n')}\n`;
/** Applies a unified diff to `a` the way patch does, checking every line it keeps or removes. */
function patch(a: string[], diff: string[]): string[] {
  const out: string[] = [];
  let at = 0;
  for (const line of diff.slice(2)) {
    const hunk = /^@@ -(\d+),\d+ \+\d+,\d+ @@$/.exec(line);
    if (hunk) { while (at < Number(hunk[1]) - 1) out.push(a[at++]!); continue; }
    if (line[0] === '+') { out.push(line.slice(1)); continue; }
    assert.equal(a[at], line.slice(1), `the diff ${line[0] === '-' ? 'removes' : 'keeps'} a line the file does not have there`);
    if (line[0] === ' ') out.push(a[at]!);
    at++;
  }
  return [...out, ...a.slice(at)];
}
const listing = (n: number) => Array.from({ length: n }, (_, i) => `gs://uploads/u/2026/11/${String(i).padStart(6, '0')}.heic`);

test('diff -q answers whether two files differ, as GNU diff does', () => {
  const io = workspace({ 'a.txt': 'one\ntwo\n', 'b.txt': 'one\n2\n', 'c.txt': 'one\ntwo\n' });
  assert.deepEqual(TOOLS.diff!(['-q', 'a.txt', 'b.txt'], io), { out: ['Files a.txt and b.txt differ'], code: 1 });
  assert.deepEqual(TOOLS.diff!(['--brief', 'a.txt', 'c.txt'], io), { out: [], code: 0 });
});

test('small diffs keep their exact output', () => {
  const io = workspace({ 'a.txt': 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n', 'b.txt': 'one\ntwo\n3\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n' });
  assert.deepEqual(TOOLS.diff!(['a.txt', 'b.txt'], io), {
    out: ['--- a.txt', '+++ b.txt', '@@ -1,6 +1,6 @@', ' one', ' two', '-three', '+3', ' four', ' five', ' six', '@@ -8,3 +8,4 @@', ' eight', ' nine', ' ten', '+eleven'], code: 1,
  });
  assert.deepEqual(unifiedDiff(['x', 'a', 'b', 'x'], ['x', 'b', 'a', 'x'], 'p', 'q'), ['--- p', '+++ q', '@@ -1,4 +1,4 @@', ' x', '-a', ' b', '+a', ' x']);
});

test('a diff of two long listings stays small and shows only what changed', () => {
  // The full table would take 1.6 GB here; a model once diffed two listings of 64,467 lines.
  const a = listing(20_000);
  const b = a.filter((_, i) => ![5, 9_000, 17_500].includes(i));
  const replaced = b.splice(12_000, 1, 'gs://uploads/u/2026/11/late.heic')[0]!;
  const before = process.resourceUsage().maxRSS;
  const diff = unifiedDiff(a, b);
  assert.ok(process.resourceUsage().maxRSS - before < 300_000, 'the diff took hundreds of megabytes');
  assert.deepEqual(patch(a, diff), b);
  assert.deepEqual(diff.filter(l => /^[-+][^-+]/.test(l)).sort(), ['+gs://uploads/u/2026/11/late.heic', `-${replaced}`, `-${a[17_500]}`, `-${a[5]}`, `-${a[9_000]}`].sort());
});

test('large diffs stay correct with repeated lines and no line that is unique on both sides', () => {
  const a = Array.from({ length: 3_000 }, (_, i) => (i % 2 ? 'y' : 'x'));
  const b = Array.from({ length: 3_000 }, (_, i) => (i % 2 ? 'x' : 'y'));
  assert.deepEqual(patch(a, unifiedDiff(a, b)), b);
  let seed = 7;
  const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
  // Half the lines repeat and half are unique, so the parts between anchors hold repeats.
  const words = ['a', 'b', 'c'];
  const line = (k: number) => (next() < 0.5 ? `u${k}` : words[Math.floor(next() * words.length)]!);
  for (let round = 0; round < 5; round++) {
    const x = Array.from({ length: 2_200 + round * 500 }, (_, k) => line(k));
    const y = x.flatMap((l, k) => (next() < 0.03 ? [] : next() < 0.03 ? [l, line(-k)] : [l]));
    assert.deepEqual(patch(x, unifiedDiff(x, y)), y);
  }
});

test('wc reads a long listing that would overflow a spread', () => {
  assert.deepEqual(TOOLS.wc!(['-l', 'big.txt'], workspace({ 'big.txt': text(listing(200_000)) })), { out: ['200000 big.txt'], err: [] });
});
