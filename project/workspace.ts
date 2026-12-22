import { Buffer } from 'node:buffer';
import { atomicJson, MAX_ENTRIES, MAX_FILE, MAX_FILES } from '../src/files.ts';

const MAX_BYTES = 512 * 1024;
const MAX_DEPTH = 16;
const READ_CHARS = 32_000;

export function projectPath(path: string): string {
  const parts = path.split('/');
  if (!path || path.length > 512 || parts.length > MAX_DEPTH || parts.some(p =>
    !p || p === '.' || p === '..' || p.length > 128 || /[\\\0-\x1f\x7f]/.test(p))) {
    throw new Error('Use a relative workspace file path of at most 16 components.');
  }
  return path;
}

function validateFiles(files: Map<string, string>): void {
  if (files.size > MAX_FILES) throw new Error(`Workspace allows at most ${MAX_FILES} files.`);
  let bytes = 0;
  const entries = new Set<string>();
  for (const [name, value] of files) {
    const path = projectPath(name), body = Buffer.from(value, 'utf8');
    if (body.toString('utf8') !== value || value.includes('\0')) throw new Error('Project files must be valid UTF-8 text.');
    if (body.length > MAX_FILE) throw new Error(`File ${path} exceeds 128 KiB.`);
    bytes += body.length;
    const components = path.split('/');
    for (let n = 1; n <= components.length; n++) {
      const part = components.slice(0, n).join('/');
      if (n !== components.length && files.has(part)) throw new Error(`File and directory conflict: ${part}`);
      entries.add(part);
    }
  }
  if (bytes > MAX_BYTES) throw new Error('Workspace exceeds 512 KiB.');
  if (entries.size > MAX_ENTRIES) throw new Error(`Workspace exceeds ${MAX_ENTRIES} entries.`);
}

/** The only writer is the trusted tool adapter. Browser assets are read-only snapshots of this map. */
export class ProjectWorkspace {
  private contents: Map<string, string>;
  private readonly directory: string;
  revision = 0;
  constructor(directory: string, initial: Record<string, string>) {
    this.directory = directory;
    this.contents = new Map(Object.entries(initial));
    validateFiles(this.contents);
    atomicJson(directory, 'workspace.json', this.snapshot());
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries([...this.contents].sort(([a], [b]) => a.localeCompare(b)));
  }
  list(): string {
    return [...this.contents.keys()].sort().join('\n') || '(empty)';
  }
  read(path: string, offset = 0): string {
    const value = this.contents.get(projectPath(path));
    if (value === undefined) throw new Error(`File does not exist: ${path}`);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > value.length) throw new Error('Invalid character offset.');
    const end = Math.min(value.length, offset + READ_CHARS);
    return `${path} [characters ${offset}–${end} of ${value.length}]${end < value.length ? `; read offset ${end} for more` : ''}\n${value.slice(offset, end)}`;
  }
  write(path: string, content: string): void {
    const next = new Map(this.contents);
    next.set(projectPath(path), content);
    this.commit(next);
  }
  replace(path: string, oldText: string, newText: string): void {
    const value = this.contents.get(projectPath(path));
    if (value === undefined) throw new Error(`File does not exist: ${path}`);
    const at = value.indexOf(oldText);
    if (!oldText || at < 0 || value.indexOf(oldText, at + 1) >= 0) throw new Error('The old text must occur exactly once.');
    this.write(path, value.slice(0, at) + newText + value.slice(at + oldText.length));
  }
  delete(path: string): void {
    const next = new Map(this.contents);
    if (!next.delete(projectPath(path))) throw new Error(`File does not exist: ${path}`);
    this.commit(next);
  }
  private commit(next: Map<string, string>): void {
    validateFiles(next);
    atomicJson(this.directory, 'workspace.json', Object.fromEntries(next));
    this.contents = next;
    this.revision++;
  }
}
