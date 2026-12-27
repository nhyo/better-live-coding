import * as fs from 'node:fs/promises';

const RETRY_MS = 50;
const GIVE_UP_MS = 2000;

/** Replaces a file in one step, so that a crash never leaves half of it. */
export async function replaceFile(target: string, text: string): Promise<void> {
  const temporary = `${target}.tmp`;
  await fs.writeFile(temporary, text, 'utf8');
  try {
    await renameWhenFree(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Windows refuses to rename a file while another program, such as a virus scanner, reads it. That is over in a moment. */
export async function renameWhenFree(from: string, to: string): Promise<void> {
  const end = Date.now() + GIVE_UP_MS;
  for (;;) {
    try {
      return await fs.rename(from, to);
    } catch (error) {
      const busy = ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '');
      if (!busy || process.platform !== 'win32' || Date.now() >= end) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}
