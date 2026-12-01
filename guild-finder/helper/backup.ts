import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

export const KEEP_BACKUPS = 14;
const BACKUP_NAME = /^guild-\d{4}-\d{2}-\d{2}\.db$/;

/** Local calendar date, so the day turns over at midnight on this Mac. */
function localDate(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Copies the database into dir as guild-YYYY-MM-DD.db once a day, then keeps only the newest KEEP_BACKUPS.
 *  Returns the new copy's path, or null when today's already exists. */
export function backupDaily(store: { backupTo(path: string): void }, dir: string, now = new Date()): string | null {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `guild-${localDate(now)}.db`);
  if (existsSync(path)) return null;
  // Written under a temp name and renamed when whole, so a copy that fails partway is never taken for
  // the day's backup (or synced half-written).
  const partial = `${path}.partial`;
  try {
    store.backupTo(partial);
    renameSync(partial, path);
  } catch (e) {
    rmSync(partial, { force: true });
    throw e;
  }
  const copies = readdirSync(dir)
    .filter((f) => BACKUP_NAME.test(f))
    .sort();
  for (const old of copies.slice(0, -KEEP_BACKUPS)) rmSync(join(dir, old));
  return path;
}
