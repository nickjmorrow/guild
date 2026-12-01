// The Guild browser: a Chrome for Testing window with its own profile and the Guild extension loaded, that
// Claude drives over CDP (Chrome's remote-control protocol). Branded Chrome ignores --load-extension since
// v137, so this runs Playwright's Chrome for Testing build. It never submits: `click` refuses submit/apply.
//
// node helper/guild-browser.ts launch              start it (or say it's already up) and pair the extension
// node helper/guild-browser.ts open <url>          open a URL in a new tab
// node helper/guild-browser.ts fields              list the current tab's form fields (all frames) with refs
// node helper/guild-browser.ts fill <ref> <value>  type into a text field or choose a <select> option
// node helper/guild-browser.ts pick <ref> <text>   open a combobox, type, click the matching option
// node helper/guild-browser.ts upload <ref> <file> put a file on a file input
// node helper/guild-browser.ts click <ref|text>    click a field or a control by its text (never submit)
// node helper/guild-browser.ts shot <out.png>      screenshot the current tab
// node helper/guild-browser.ts text                print the current tab's visible text
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Frame, type Page } from "playwright";
import { writeManifest } from "../scripts/build-extension.ts";
import { isSubmitControl } from "./submit-guard.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CDP_PORT = 9333;
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;
const PROFILE_DIR = join(root, "data", "browser-profile");
const EXTENSION_DIR = join(root, "extension");
const CURRENT_TAB_FILE = join(PROFILE_DIR, "guild-current-tab");
const FIELD_SELECTOR = "input:not([type=hidden]), textarea, select, [role=combobox]";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function isUp() {
  return fetch(`${CDP_URL}/json/version`).then(
    (r) => r.ok,
    () => false,
  );
}

async function launch() {
  if (await isUp()) return console.log(`Guild browser already running (${CDP_URL})`);
  writeManifest(root);
  const args = [`--user-data-dir=${PROFILE_DIR}`, `--remote-debugging-port=${CDP_PORT}`, `--load-extension=${EXTENSION_DIR}`, "--no-first-run", "--no-default-browser-check"];
  spawn(chromium.executablePath(), args, { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 50 && !(await isUp()); i++) await new Promise((r) => setTimeout(r, 200));
  if (!(await isUp())) fail("The Guild browser didn't start");
  // Opening the side panel page once pairs the extension with the helper (it saves the helper's token).
  const { extensionId } = JSON.parse(readFileSync(join(root, "config.local.json"), "utf8"));
  const browser = await chromium.connectOverCDP(CDP_URL);
  const page = await browser.contexts()[0].newPage();
  await page.goto(`chrome-extension://${extensionId}/panel/panel.html`);
  await page.waitForTimeout(2000);
  await page.close();
  console.log(`Guild browser running (${CDP_URL}), profile ${PROFILE_DIR}`);
}

async function targetId(page: Page) {
  const session = await page.context().newCDPSession(page);
  const { targetInfo } = await session.send("Target.getTargetInfo");
  await session.detach();
  return targetInfo.targetId;
}

/** The tab `open` last opened; failing that, the newest web tab. */
async function currentPage(): Promise<Page> {
  if (!(await isUp())) fail("The Guild browser isn't running: node helper/guild-browser.ts launch");
  const browser = await chromium.connectOverCDP(CDP_URL);
  const pages = browser
    .contexts()[0]
    .pages()
    .filter((p) => /^https?:/.test(p.url()));
  let saved = "";
  try {
    saved = readFileSync(CURRENT_TAB_FILE, "utf8").trim();
  } catch {}
  for (const page of pages) if (saved && (await targetId(page)) === saved) return page;
  return pages.at(-1) ?? fail("No tab open");
}

/** Refs look like f<frame index>:<field index>; `fields` writes them onto the elements as data-gb-ref. */
async function locate(page: Page, ref: string) {
  const match = /^f(\d+):(\d+)$/.exec(ref);
  if (!match) fail(`Not a field ref: ${ref} (run fields first; refs look like f0:3)`);
  const frame = page.frames()[Number(match[1])] ?? fail(`No frame ${match[1]}`);
  return frame.locator(`[data-gb-ref="${ref}"]`);
}

async function listFields(frame: Frame, frameIndex: number) {
  return frame
    .evaluate(
      ({ selector, frameIndex }) => {
        const labelOf = (el: Element) => {
          const id = el.getAttribute("id");
          const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
          const text = byFor?.textContent || el.closest("label")?.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "";
          return text.replace(/\s+/g, " ").trim().slice(0, 80);
        };
        return [...document.querySelectorAll(selector)]
          .filter((el) => (el as HTMLElement).offsetParent !== null || (el as HTMLInputElement).type === "file")
          .map((el, i) => {
            const ref = `f${frameIndex}:${i}`;
            el.setAttribute("data-gb-ref", ref);
            const input = el as HTMLInputElement;
            const kind = el.getAttribute("role") === "combobox" ? "combobox" : el.tagName === "INPUT" ? input.type : el.tagName.toLowerCase();
            const value =
              kind === "checkbox" || kind === "radio"
                ? input.checked
                  ? "checked"
                  : ""
                : kind === "file"
                  ? [...(input.files ?? [])].map((f) => f.name).join(", ")
                  : kind === "select"
                    ? ((el as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? "")
                    : (input.value ?? "");
            const required = input.required || el.getAttribute("aria-required") === "true";
            return `${ref}\t${kind}${required ? "*" : ""}\t${labelOf(el)}\t${String(value).slice(0, 60)}`;
          });
      },
      { selector: FIELD_SELECTOR, frameIndex },
    )
    .catch(() => [] as string[]);
}

const [command, ...rest] = process.argv.slice(2);

switch (command) {
  case "launch":
    await launch();
    break;
  case "open": {
    if (!rest[0]) fail("Usage: open <url>");
    if (!(await isUp())) await launch();
    const browser = await chromium.connectOverCDP(CDP_URL);
    const page = await browser.contexts()[0].newPage();
    writeFileSync(CURRENT_TAB_FILE, await targetId(page));
    await page.bringToFront();
    await page.goto(rest[0], { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    console.log(`${await page.title()} | ${page.url()}`);
    break;
  }
  case "fields": {
    const page = await currentPage();
    const frames = page.frames();
    for (let i = 0; i < frames.length; i++) {
      const lines = await listFields(frames[i], i);
      if (lines.length) console.log(`# frame ${i} ${frames[i].url()}\n${lines.join("\n")}`);
    }
    break;
  }
  case "fill": {
    const [ref, value] = rest;
    if (!ref || value === undefined) fail("Usage: fill <ref> <value>");
    const field = await locate(await currentPage(), ref);
    const tag = await field.evaluate((el) => el.tagName);
    if (tag === "SELECT") await field.selectOption({ label: value });
    else await field.fill(value);
    console.log(`filled ${ref}`);
    break;
  }
  case "pick": {
    const [ref, text] = rest;
    if (!ref || !text) fail("Usage: pick <ref> <option text>");
    const page = await currentPage();
    const field = await locate(page, ref);
    await field.click();
    await field.pressSequentially(text, { delay: 30 });
    const frame = page.frames()[Number(ref.slice(1).split(":")[0])];
    const option = frame.getByRole("option", { name: text }).first();
    await option.waitFor({ timeout: 5000 }).catch(() => fail(`No option "${text}" showed up for ${ref}`));
    await option.click();
    console.log(`picked "${text}" for ${ref}`);
    break;
  }
  case "upload": {
    const [ref, file] = rest;
    if (!ref || !file) fail("Usage: upload <ref> <file>");
    await (await locate(await currentPage(), ref)).setInputFiles(resolve(file));
    console.log(`uploaded ${file} to ${ref}`);
    break;
  }
  case "click": {
    const target = rest.join(" ");
    if (!target) fail("Usage: click <ref|text>");
    if (isSubmitControl(target, false)) fail(`Refusing to click "${target}": the user submits himself`);
    const page = await currentPage();
    const control = /^f\d+:\d+$/.test(target) ? await locate(page, target) : page.getByText(target, { exact: true }).first();
    await control.waitFor({ timeout: 5000 }).catch(() => fail(`Nothing to click matches "${target}"`));
    const { text, submitsForm } = await control.evaluate((el) => ({
      text: (el.textContent || (el as HTMLInputElement).value || "").trim(),
      submitsForm: !!el.closest("form") && (el as HTMLButtonElement).type === "submit",
    }));
    const label = text || target;
    if (isSubmitControl(label, submitsForm)) fail(`Refusing to click "${label}": the user submits himself`);
    await control.click();
    console.log(`clicked ${label.slice(0, 60)}`);
    break;
  }
  case "shot": {
    if (!rest[0]) fail("Usage: shot <out.png>");
    await (await currentPage()).screenshot({ path: rest[0], fullPage: true });
    console.log(`saved ${rest[0]}`);
    break;
  }
  case "text":
    console.log(await (await currentPage()).innerText("body"));
    break;
  default:
    fail(
      "Usage: node helper/guild-browser.ts launch | open <url> | fields | fill <ref> <value> | pick <ref> <text> | upload <ref> <file> | click <ref|text> | shot <out.png> | text",
    );
}
process.exit(0);
