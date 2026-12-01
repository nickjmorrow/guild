import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureToken, loadConfig } from "./config.ts";
import { makeAsk } from "./claude.ts";
import { startServer } from "./server.ts";
import { openStore } from "./store.ts";
import { makeAnswerContext } from "./context.ts";
import { startPrepWorker } from "./prepare.ts";
import { buildPdf } from "./tailor/build.ts";
import { backupDaily } from "./backup.ts";
import { answerKey } from "./answers.ts";
import { pollInbox } from "./inbox.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BACKUP_CHECK_MS = 60 * 60 * 1000;
/** The Apps Script records new emails every 15 minutes; checking as often keeps History within ~30 minutes of Gmail. */
const INBOX_CHECK_MS = 15 * 60 * 1000;

/** A startup failure (bad config, port taken) will not fix itself: log one line and exit 0 so launchd
 *  (KeepAlive only on unsuccessful exit) does not restart-loop. Runtime crashes still exit nonzero and restart. */
function fatal(message: string): never {
  console.error(`guild-finder cannot start: ${message}`);
  process.exit(0);
}

try {
  ensureToken(join(root, "config.local.json"));
  const config = loadConfig(root);
  const store = openStore(join(root, "data", "guild.db"));
  // Questions saved under older key rules move to today's keys and groups, so reworded duplicates merge.
  store.rekeyAnswers((question) => answerKey(question, store));
  store.rekeyJobs();
  // Checked hourly, so a Mac that slept through midnight still gets the day's copy.
  const backup = () => {
    try {
      const path = backupDaily(store, config.backupDir);
      if (path) console.log(`guild-finder: backed up the database to ${path}`);
    } catch (e) {
      console.error(`guild-finder: backup failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  backup();
  setInterval(backup, BACKUP_CHECK_MS).unref();
  const inbox = () => pollInbox(config, store, fetch).catch((e) => console.error(`guild-finder: inbox check failed: ${e instanceof Error ? e.message : String(e)}`));
  void inbox();
  setInterval(inbox, INBOX_CHECK_MS).unref();
  const ask = makeAsk();
  const cacheDir = join(root, "cache", "company");
  const answerContext = makeAnswerContext(config, { ask, fetchFn: fetch, cacheDir });
  const worker = startPrepWorker({ store, config, ask, fetchFn: fetch, build: buildPdf, answerContext });
  const server = startServer(config, { store, ask, fetchFn: fetch, cacheDir, kick: () => void worker.kick() });
  server.on("listening", () => void worker.kick());
  server.on("error", (e: NodeJS.ErrnoException) => fatal(e.code === "EADDRINUSE" ? `port ${config.port} is already in use` : e.message));
  server.on("listening", () => console.log(`guild-finder listening on 127.0.0.1:${config.port}`));
} catch (e) {
  fatal(e instanceof Error ? e.message : String(e));
}
