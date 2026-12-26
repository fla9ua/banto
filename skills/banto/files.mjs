// Replacing a file in Banto's folder, so that a reader never sees half of it.
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Writes to a temporary file next to it, then calls place(temporary path). Only the user can read the result.
export function writeVia(dir, name, text, place) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${name}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
  try {
    const handle = openSync(temp, 'wx', 0o600);
    try {
      writeFileSync(handle, text);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    place(temp);
  } catch (e) {
    try { unlinkSync(temp); } catch { /* never made */ }
    throw e;
  }
}

export const replaceFile = (dir, name, text) => writeVia(dir, name, text, (temp) => {
  for (let tries = 1; ; tries++) {
    try {
      return renameSync(temp, join(dir, name));
    } catch (e) {
      // Windows refuses for a moment while another process has the file open.
      if (tries >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      pause(20);
    }
  }
});
