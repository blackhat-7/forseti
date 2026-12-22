import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectWorkspace } from '../project/workspace.ts';

test('project file writes are bounded, atomic, and byte-preserving', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forseti-project-'));
  try {
    const workspace = new ProjectWorkspace(dir, { 'index.html': 'Café 🎭' });
    workspace.replace('index.html', 'Café', 'Stage');
    workspace.write('nested/app.js', 'console.log("日本語")');
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8')), workspace.snapshot());
    const before = workspace.snapshot();
    for (const [path, body] of [['../secret', 'x'], ['/tmp/z', 'x'], ['nested', 'x'], ['bad', '\ud800'], ['big', 'a'.repeat(128 * 1024 + 1)]]) {
      assert.throws(() => workspace.write(path!, body!));
      assert.deepEqual(workspace.snapshot(), before);
    }
    assert.throws(() => workspace.replace('index.html', 'wrong', 'none'));
    workspace.delete('nested/app.js');
    assert.deepEqual(workspace.snapshot(), { 'index.html': 'Stage 🎭' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('aggregate limits reject a write before committing it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forseti-project-'));
  try {
    const workspace = new ProjectWorkspace(dir, {});
    const big = 'x'.repeat(128 * 1024);
    for (let n = 0; n < 4; n++) workspace.write(`f${n}.txt`, big);
    assert.throws(() => workspace.write('overflow.txt', 'x'));
    assert.equal(Object.keys(workspace.snapshot()).length, 4);
    assert.equal(workspace.revision, 4);
    assert.equal(workspace.read('f0.txt', 32_000).includes('read offset 64000'), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
