// Reloads the extension when its files change on disk, so edits show up in
// Chrome without a trip to chrome://extensions. The helper fingerprints the
// extension folder (/extension-version); the first fingerprint seen after a
// load is the loaded one (chrome.storage.session empties on every reload).
import { call } from "./panel/api.js";

const KEY = "loadedVersion";

export async function reloadIfChanged() {
  let version;
  try {
    ({ version } = await call("/extension-version"));
  } catch {
    return; // helper off or unpaired: try again next time
  }
  const { [KEY]: loaded } = await chrome.storage.session.get(KEY);
  if (!loaded) return chrome.storage.session.set({ [KEY]: version });
  if (version !== loaded) chrome.runtime.reload();
}

/** After a reload, open job tabs still run the old content scripts, which can no longer talk to the
 *  extension. Inject the new ones in place instead of refreshing, so a half-filled form survives. */
export async function reinjectContentScripts() {
  for (const { matches, js, all_frames } of chrome.runtime.getManifest().content_scripts ?? []) {
    for (const tab of await chrome.tabs.query({ url: matches })) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: Boolean(all_frames) }, files: js }).catch(() => {}); // a tab mid-navigation or on an error page: it loads fresh scripts anyway
    }
  }
}
