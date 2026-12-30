import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// A small single-workspace JSON store. Writes are serialized and atomic
// (write to a temp file, then rename) so a crash cannot leave half a state
// file behind. It is deliberately simple: one DeSiTel backend serves one
// workspace, and there are no user accounts or per-person encryption.
export function createStateStore(filePath) {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  let cached = null;
  let queue = Promise.resolve();
  let tempCounter = 0;

  async function read() {
    if (cached) return cached;
    let raw;
    try {
      raw = await readFile(resolved, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('The stored DeSiTel state file is not valid JSON.');
    }
    if (!parsed || typeof parsed !== 'object' || !parsed.state || typeof parsed.state !== 'object' || Array.isArray(parsed.state)) {
      throw new Error('The stored DeSiTel state file has an unexpected shape.');
    }
    cached = {
      state: parsed.state,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    };
    return cached;
  }

  async function write(state) {
    const payload = {
      version: 1,
      updatedAt: new Date().toISOString(),
      state,
    };
    const job = queue.catch(() => {}).then(async () => {
      await mkdir(dir, { recursive: true });
      const tmp = `${resolved}.${process.pid}.${++tempCounter}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
        await rename(tmp, resolved);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
      cached = { state: payload.state, updatedAt: payload.updatedAt };
      return cached;
    });
    queue = job;
    await job;
    return cached;
  }

  async function clear() {
    const job = queue.catch(() => {}).then(async () => {
      try {
        await rm(resolved, { force: true });
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      cached = null;
    });
    queue = job;
    await job;
  }

  return { filePath: resolved, read, write, clear };
}
