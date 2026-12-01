import { reinjectContentScripts, reloadIfChanged } from "./dev-reload.js";
import { autoFill, fillExperience, onSubmitted } from "./auto-fill.js";
import { call, fetchBytes } from "./panel/api.js";

// Clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e));

// Reload when the code changes. The panel checks every second while it's open; this alarm covers the
// rest of the time (30s is the shortest period Chrome allows).
const CHECK = "reload-if-changed";
chrome.alarms.get(CHECK).then((alarm) => alarm || chrome.alarms.create(CHECK, { periodInMinutes: 0.5 }));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CHECK) reloadIfChanged();
});
chrome.runtime.onInstalled.addListener(() => {
  reinjectContentScripts();
  reloadIfChanged();
});

// Fill application pages as they open, and keep what the user typed when he submits. Replies go to the frame
// that asked (a Greenhouse form can be an iframe inside a company's careers page).
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!sender.tab) return;
  const deps = { call, fetchBytes, send: (m) => chrome.tabs.sendMessage(sender.tab.id, m, { frameId: sender.frameId }) };
  if (msg?.type === "page-ready") {
    // The side panel shows this report for the tab.
    autoFill(msg, deps).then((report) => chrome.storage.session.set({ [`autofill:${sender.tab.id}`]: { ...report, url: msg.job?.url } }));
  }
  if (msg?.type === "experience-ready") fillExperience(msg, deps);
  if (msg?.type === "submitted") onSubmitted(msg, deps);
});
