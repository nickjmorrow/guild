import { readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, sep } from "node:path";

/** Fingerprint of the unpacked extension's files (path, size, mtime). The extension compares it with the
 *  one it was loaded with and reloads itself when they differ. Tests and dotfiles don't count: Chrome never loads them. */
export function extensionVersion(dir: string): string {
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => !path.split(sep).some((part) => part.startsWith(".")) && path.split(sep)[0] !== "test")
    .sort();
  const hash = createHash("sha256");
  for (const path of files) {
    const stat = statSync(join(dir, path));
    if (stat.isFile()) hash.update(`${path}\0${stat.size}\0${stat.mtimeMs}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}
