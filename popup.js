const STORE_KEY = "xfrData";
const STATUS_KEY = "xfrStatus";
const DEFAULTS_KEY = "xfrSettings";

const ui = {
  connection: document.querySelector("#connection"),
  tabs: [...document.querySelectorAll(".mode-tab")],
  modeCopy: document.querySelector("#mode-copy"),
  referenceControls: document.querySelector("#reference-controls"),
  inactiveControls: document.querySelector("#inactive-controls"),
  referenceHandle: document.querySelector("#reference-handle"),
  inactiveYears: document.querySelector("#inactive-years"),
  defaultKeep: document.querySelector("#default-keep"),
  defaultUnfollow: document.querySelector("#default-unfollow"),
  capture: document.querySelector("#capture-following"),
  scan: document.querySelector("#scan"),
  modeNote: document.querySelector("#mode-note"),
  progressPanel: document.querySelector("#progress-panel"),
  progressTitle: document.querySelector("#progress-title"),
  progressCount: document.querySelector("#progress-count"),
  progressDetail: document.querySelector("#progress-detail"),
  progressFill: document.querySelector("#progress-fill"),
  pause: document.querySelector("#pause-run"),
  resume: document.querySelector("#resume-run"),
  stop: document.querySelector("#stop-run"),
  delay: document.querySelector("#delay-seconds"),
  batch: document.querySelector("#batch-size"),
  cooldown: document.querySelector("#cooldown-seconds"),
  filter: document.querySelector("#filter"),
  users: document.querySelector("#users"),
  log: document.querySelector("#run-log"),
  summary: document.querySelector("#result-summary"),
  clear: document.querySelector("#clear-data"),
  run: document.querySelector("#start-unfollow")
};

let mode = "following";
let data = { users: [], myFollowing: [], reference: "", mode: "following", defaultLabel: "keep", updatedAt: "" };
let currentTabId = null;
let activityControl = { paused: false, stopped: false };

const MODE_TEXT = {
  following: "Scan your own Following page. The full list is loaded as X scrolls, then each account gets a Keep or Unfollow label.",
  reference: "Capture your following list first. Then open account A’s Followers page and scan it to keep only accounts present in both lists.",
  inactive: "Scan your own Following page, then check each profile’s Replies timeline. The latest post or reply date is used as the activity signal."
};

function normalizedHandle(value) { return String(value || "").trim().replace(/^@/, "").toLowerCase(); }
function escapeHtml(value) { return String(value || "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch])); }

async function getActiveXTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\//i.test(tab.url || "")) throw new Error("Open X in the active tab first.");
  return tab;
}

async function sendToTab(message, tabId = currentTabId) {
  if (!tabId) throw new Error("Open an X tab first.");
  try { return await chrome.tabs.sendMessage(tabId, message); }
  catch { throw new Error("X is still loading. Refresh the X tab, then open the extension again."); }
}

async function loadData() {
  const stored = await chrome.storage.local.get([STORE_KEY, DEFAULTS_KEY, STATUS_KEY]);
  data = stored[STORE_KEY] || data;
  const settings = stored[DEFAULTS_KEY] || {};
  if (settings.defaultLabel) data.defaultLabel = settings.defaultLabel;
  if (settings.delaySeconds) ui.delay.value = settings.delaySeconds;
  if (settings.batchSize) ui.batch.value = settings.batchSize;
  if (settings.cooldownSeconds) ui.cooldown.value = settings.cooldownSeconds;
  if (settings.inactiveYears) ui.inactiveYears.value = settings.inactiveYears;
  if (data.reference) ui.referenceHandle.value = data.reference;
  if (stored[STATUS_KEY]) renderStatus(stored[STATUS_KEY]);
  render();
}

async function saveData() {
  data.updatedAt = new Date().toISOString();
  await chrome.storage.local.set({ [STORE_KEY]: data });
  render();
}

async function saveSettings() {
  await chrome.storage.local.set({ [DEFAULTS_KEY]: {
    defaultLabel: data.defaultLabel,
    delaySeconds: Number(ui.delay.value),
    batchSize: Number(ui.batch.value),
    cooldownSeconds: Number(ui.cooldown.value),
    inactiveYears: Number(ui.inactiveYears.value)
  } });
}

function setMode(next) {
  mode = next;
  data.mode = next;
  ui.tabs.forEach(tab => tab.classList.toggle("selected", tab.dataset.mode === mode));
  ui.modeCopy.textContent = MODE_TEXT[mode];
  ui.referenceControls.classList.toggle("hidden", mode !== "reference");
  ui.inactiveControls.classList.toggle("hidden", mode !== "inactive");
  ui.capture.classList.toggle("hidden", mode !== "reference");
  if (mode === "reference") {
    ui.scan.textContent = "Scan A’s followers page";
    ui.modeNote.textContent = data.myFollowing?.length ? `Captured ${data.myFollowing.length} follows. Open @${data.reference || "A"}’s Followers page.` : "First capture your following list from your own Following page.";
  } else if (mode === "inactive") {
    ui.scan.textContent = "Scan and check inactivity";
    ui.modeNote.textContent = "Activity checks open a background X tab and read the Replies timeline.";
  } else {
    ui.scan.textContent = "Scan following page";
    ui.modeNote.textContent = "Open your profile’s Following page before scanning.";
  }
}

function render() {
  const selectedFilter = ui.filter.value;
  ui.defaultKeep.classList.toggle("active", data.defaultLabel === "keep");
  ui.defaultKeep.classList.toggle("keep", data.defaultLabel === "keep");
  ui.defaultUnfollow.classList.toggle("active", data.defaultLabel === "unfollow");
  ui.defaultUnfollow.classList.toggle("unfollow", data.defaultLabel === "unfollow");
  const allUsers = data.users || [];
  const filtered = selectedFilter === "all" ? allUsers : selectedFilter === "inactive" ? allUsers.filter(user => user.inactive) : allUsers.filter(user => user.label === selectedFilter);
  const unfollowCount = allUsers.filter(user => user.label === "unfollow" && !user.unfollowed).length;
  ui.summary.textContent = `${allUsers.length} accounts · ${unfollowCount} marked to unfollow`;
  ui.run.textContent = `Start unfollow · ${unfollowCount} selected`;
  ui.run.disabled = !unfollowCount;
  if (!filtered.length) {
    ui.users.innerHTML = '<div class="empty">No accounts in this queue yet.</div>';
    return;
  }
  ui.users.innerHTML = filtered.map(user => {
    const status = user.unfollowed ? "Unfollowed" : (user.label === "unfollow" ? "Unfollow" : "Keep");
    const date = user.latestActivity ? `${user.inactive ? "Inactive · " : ""}Latest post/reply ${new Date(user.latestActivity).toLocaleDateString()}` : (user.activityUnknown ? "Activity unavailable" : user.activityChecked ? "No post/reply returned" : user.reason || "From following list");
    const avatar = user.avatar ? `<img class="avatar" src="${escapeHtml(user.avatar)}" alt="">` : `<span class="avatar">${escapeHtml((user.displayName || user.handle || "?").slice(0, 1).toUpperCase())}</span>`;
    return `<article class="user-row" data-handle="${escapeHtml(user.handle)}">
      ${avatar}<div class="user-main"><div class="user-name">${escapeHtml(user.displayName || user.handle)}</div><div class="user-handle">@${escapeHtml(user.handle)}</div><div class="user-meta ${user.inactive ? "inactive-flag" : ""}">${escapeHtml(date)}</div></div>
      <button class="label-button ${user.unfollowed ? "keep" : user.label}" data-action="toggle-label" data-handle="${escapeHtml(user.handle)}" ${user.unfollowed ? "disabled" : ""}>${status}</button>
    </article>`;
  }).join("");
}

function renderStatus(status) {
  if (!status || !["scan", "unfollow", "paused", "done", "error", "activity"].includes(status.phase)) return;
  ui.progressPanel.classList.remove("hidden");
  const phaseName = status.phase === "unfollow" ? "Unfollow run" : status.phase === "scan" ? "Scanning X" : status.phase === "activity" ? "Checking activity" : status.phase === "paused" ? "Paused" : status.phase === "done" ? "Complete" : "Error";
  ui.progressTitle.textContent = phaseName;
  ui.progressCount.textContent = status.total ? `${status.current || 0} / ${status.total}` : `${status.current || 0} accounts`;
  ui.progressDetail.textContent = status.detail || "";
  ui.progressFill.style.width = status.total ? `${Math.min(100, Math.round((status.current || 0) / status.total * 100))}%` : "8%";
  if (Array.isArray(status.log) && status.log.length) {
    ui.log.innerHTML = status.log.slice(-80).reverse().map(entry => `<div class="log-entry ${entry.ok ? "ok" : entry.type === "error" ? "error" : ""}">${escapeHtml(new Date(entry.at).toLocaleTimeString())} · ${escapeHtml(entry.message)}</div>`).join("");
  }
  const running = status.phase === "unfollow" || status.phase === "activity" || status.phase === "scan";
  ui.pause.classList.toggle("hidden", !running || status.paused);
  ui.resume.classList.toggle("hidden", !running || !status.paused);
  ui.stop.classList.toggle("hidden", !running);
}

function defaultLabelUser(user) {
  return { ...user, label: data.defaultLabel || "keep" };
}

function mergeUsers(users, label = data.defaultLabel) {
  const old = new Map((data.users || []).map(user => [normalizedHandle(user.handle), user]));
  const next = new Map();
  for (const user of users) {
    const key = normalizedHandle(user.handle);
    if (!key) continue;
    next.set(key, { ...old.get(key), ...user, label: old.get(key)?.label || label || "keep" });
  }
  data.users = [...next.values()];
}

async function beginScan() {
  await saveSettings();
  data.reference = normalizedHandle(ui.referenceHandle.value);
  try {
    const tab = await getActiveXTab();
    currentTabId = tab.id;
    const result = await sendToTab({ type: "xfr-scan-list" });
    if (result?.error) throw new Error(result.error);
    if (mode === "following") {
      if (result.kind !== "following") throw new Error("Open your own Following page before using My follows.");
      if (!result.viewer || normalizedHandle(result.owner) !== normalizedHandle(result.viewer)) throw new Error("This is not the signed-in account’s Following page. Open your own profile first.");
      mergeUsers(result.users, data.defaultLabel);
    } else if (mode === "reference") {
      if (!data.myFollowing?.length) throw new Error("Capture your following list first.");
      if (result.kind !== "followers") throw new Error("Open the reference account’s Followers page first.");
      if (data.reference && normalizedHandle(result.owner) !== normalizedHandle(data.reference)) throw new Error(`This page is @${result.owner}; the reference account is @${data.reference}.`);
      const own = new Map(data.myFollowing.map(user => [normalizedHandle(user.handle), user]));
      const common = result.users.filter(user => own.has(normalizedHandle(user.handle))).map(user => ({ ...own.get(normalizedHandle(user.handle)), ...user, reason: `Also follows @${data.reference || result.owner || "A"}` }));
      mergeUsers(common, data.defaultLabel);
    } else {
      if (result.kind !== "following") throw new Error("Open your own Following page before checking inactivity.");
      if (!result.viewer || normalizedHandle(result.owner) !== normalizedHandle(result.viewer)) throw new Error("This is not the signed-in account’s Following page. Open your own profile first.");
      mergeUsers(result.users, data.defaultLabel);
      await saveData();
      await checkInactive([...data.users]);
      return;
    }
    await saveData();
    ui.progressPanel.classList.remove("hidden");
    renderStatus({ phase: "done", current: data.users.length, total: data.users.length, detail: `Loaded ${data.users.length} accounts` });
    if (mode === "reference") ui.modeNote.textContent = `Captured ${data.myFollowing.length} follows; found ${result.users.length} followers of @${data.reference || result.owner || "A"}; ${data.users.length} are common.`;
  } catch (error) {
    ui.progressPanel.classList.remove("hidden");
    renderStatus({ phase: "error", detail: error.message });
  }
}

async function captureFollowing() {
  try {
    const tab = await getActiveXTab();
    currentTabId = tab.id;
    const result = await sendToTab({ type: "xfr-scan-list" });
    if (result?.error) throw new Error(result.error);
    if (result.kind !== "following") throw new Error("Open your own Following page to capture your list.");
    if (!result.viewer || normalizedHandle(result.owner) !== normalizedHandle(result.viewer)) throw new Error("This is not the signed-in account’s Following page. Open your own profile first.");
    data.myFollowing = result.users;
    data.reference = normalizedHandle(ui.referenceHandle.value);
    await saveData();
    ui.modeNote.textContent = `Captured ${result.users.length} follows. Now open @${data.reference || "A"}’s Followers page and scan it.`;
    ui.progressPanel.classList.remove("hidden");
    renderStatus({ phase: "done", current: result.users.length, total: result.users.length, detail: "Following list captured for the reference intersection" });
  } catch (error) {
    ui.progressPanel.classList.remove("hidden");
    renderStatus({ phase: "error", detail: error.message });
  }
}

function parseYear(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? null : date; }

async function checkInactive(users) {
  activityControl = { paused: false, stopped: false };
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - Number(ui.inactiveYears.value || 1));
  let current = 0;
  const pending = users.filter(user => !user.unfollowed);
  renderStatus({ phase: "activity", current, total: pending.length, detail: "Opening profiles one at a time" });
  for (const user of pending) {
    while (activityControl.paused && !activityControl.stopped) await new Promise(resolve => setTimeout(resolve, 300));
    if (activityControl.stopped) break;
    const stored = await chrome.storage.local.get(STATUS_KEY);
    if (stored[STATUS_KEY]?.stopped) break;
    current++;
    renderStatus({ phase: "activity", current, total: pending.length, detail: `Checking @${user.handle} replies` });
    let tabId;
    try {
      const tab = await chrome.tabs.create({ url: `https://x.com/${encodeURIComponent(user.handle)}/with_replies`, active: false });
      tabId = tab.id;
      const activity = await waitForActivity(tabId);
      const entry = data.users.find(item => normalizedHandle(item.handle) === normalizedHandle(user.handle));
      if (entry) {
        entry.latestActivity = activity.latest || "";
        entry.activityChecked = true;
        const latestDate = parseYear(activity.latest);
        entry.inactive = !!latestDate && latestDate < cutoff;
        entry.activityUnknown = !latestDate;
        if (entry.inactive && entry.label === "keep" && data.defaultLabel === "keep") entry.reason = `No post/reply found in ${ui.inactiveYears.value} year(s)`;
      }
    } catch (error) {
      const entry = data.users.find(item => normalizedHandle(item.handle) === normalizedHandle(user.handle));
      if (entry) { entry.activityUnknown = true; entry.activityChecked = true; entry.activityError = error.message; }
    } finally {
      if (tabId) await chrome.tabs.remove(tabId).catch(() => {});
      await saveData();
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  }
  await chrome.storage.local.set({ [STATUS_KEY]: { phase: "done", current, total: pending.length, detail: `Activity checked for ${current} accounts` } });
  renderStatus({ phase: "done", current, total: pending.length, detail: `Activity checked for ${current} accounts` });
}

function waitForActivity(tabId) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const timeout = setTimeout(() => finish(new Error("Profile did not load in time")), 18000);
    function finish(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (error) reject(error); else resolve(value);
    }
    async function read() {
      try {
        await new Promise(r => setTimeout(r, 1600));
        const result = await chrome.tabs.sendMessage(tabId, { type: "xfr-profile-activity" });
        if (result?.error) finish(new Error(result.error)); else finish(null, result || { latest: "" });
      } catch { /* Wait for the content script to attach after navigation. */ }
    }
    function onUpdated(id, info) { if (id === tabId && info.status === "complete") read(); }
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId, tab => { if (!chrome.runtime.lastError && tab?.status === "complete") read(); });
  });
}

async function startUnfollow() {
  const targets = data.users.filter(user => user.label === "unfollow" && !user.unfollowed);
  if (!targets.length) return;
  const confirmed = window.confirm(`Start unfollowing ${targets.length} selected accounts? This changes your X following list. You can stop the run from the extension.`);
  if (!confirmed) return;
  try {
    const tab = await getActiveXTab();
    currentTabId = tab.id;
    const settings = { delaySeconds: ui.delay.value, batchSize: ui.batch.value, cooldownSeconds: ui.cooldown.value };
    const result = await sendToTab({ type: "xfr-unfollow", users: targets, settings });
    if (result?.error) throw new Error(result.error);
    const successes = new Set(result.success || []);
    data.users = data.users.map(user => successes.has(user.handle) ? { ...user, unfollowed: true, label: "keep" } : user);
    await saveData();
    renderStatus(result);
  } catch (error) {
    renderStatus({ phase: "error", detail: error.message });
  }
}

async function controlRun(action) {
  try {
    const currentStatus = (await chrome.storage.local.get(STATUS_KEY))[STATUS_KEY];
    if (currentStatus?.phase === "activity") {
      if (action === "pause") activityControl.paused = true;
      if (action === "resume") activityControl.paused = false;
      if (action === "stop") activityControl.stopped = true;
      const status = { ...currentStatus, paused: activityControl.paused, stopped: activityControl.stopped, detail: activityControl.stopped ? "Stopping after current profile" : activityControl.paused ? "Paused" : "Resuming" };
      await chrome.storage.local.set({ [STATUS_KEY]: status });
      renderStatus(status);
      return;
    }
    const tab = await getActiveXTab();
    await sendToTab({ type: "xfr-control", action }, tab.id);
    const stored = await chrome.storage.local.get(STATUS_KEY);
    if (stored[STATUS_KEY]) {
      const status = stored[STATUS_KEY];
      if (action === "stop") { status.stopped = true; status.detail = "Stopping after current action"; }
      if (action === "pause") { status.paused = true; status.detail = "Paused"; }
      if (action === "resume") { status.paused = false; status.detail = "Resuming"; }
      await chrome.storage.local.set({ [STATUS_KEY]: status });
      renderStatus(status);
    }
  } catch (error) { renderStatus({ phase: "error", detail: error.message }); }
}

ui.tabs.forEach(tab => tab.addEventListener("click", () => { setMode(tab.dataset.mode); saveData(); }));
ui.scan.addEventListener("click", beginScan);
ui.capture.addEventListener("click", captureFollowing);
ui.defaultKeep.addEventListener("click", async () => { data.defaultLabel = "keep"; data.users = data.users.map(user => user.unfollowed ? user : { ...user, label: "keep" }); await saveSettings(); await saveData(); });
ui.defaultUnfollow.addEventListener("click", async () => { data.defaultLabel = "unfollow"; data.users = data.users.map(user => user.unfollowed ? user : { ...user, label: "unfollow" }); await saveSettings(); await saveData(); });
ui.users.addEventListener("click", async event => {
  const button = event.target.closest('[data-action="toggle-label"]');
  if (!button) return;
  const handle = normalizedHandle(button.dataset.handle);
  data.users = data.users.map(user => normalizedHandle(user.handle) === handle ? { ...user, label: user.label === "unfollow" ? "keep" : "unfollow" } : user);
  await saveData();
});
ui.run.addEventListener("click", startUnfollow);
ui.pause.addEventListener("click", () => controlRun("pause"));
ui.resume.addEventListener("click", () => controlRun("resume"));
ui.stop.addEventListener("click", () => controlRun("stop"));
ui.filter.addEventListener("change", render);
ui.referenceHandle.addEventListener("change", async () => { data.reference = normalizedHandle(ui.referenceHandle.value); await saveData(); setMode(mode); });
for (const input of [ui.delay, ui.batch, ui.cooldown, ui.inactiveYears]) input.addEventListener("change", saveSettings);
ui.clear.addEventListener("click", async () => {
  const sure = window.confirm("Clear saved lists, labels, and run history from this browser?");
  if (!sure) return;
  data = { users: [], myFollowing: [], reference: "", mode, defaultLabel: "keep", updatedAt: "" };
  await chrome.storage.local.remove([STORE_KEY, STATUS_KEY]);
  await chrome.storage.local.set({ [DEFAULTS_KEY]: { defaultLabel: "keep", delaySeconds: 2, batchSize: 10, cooldownSeconds: 60, inactiveYears: 1 } });
  render();
  renderStatus({ phase: "done", detail: "Local data cleared" });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[STATUS_KEY]) renderStatus(changes[STATUS_KEY].newValue);
});

async function init() {
  await loadData();
  setMode(data.mode || "following");
  try {
    const tab = await getActiveXTab();
    currentTabId = tab.id;
    const info = await sendToTab({ type: "xfr-page-info" }, tab.id);
    ui.connection.textContent = info.kind === "other" ? "X open · choose a list page" : `X open · ${info.kind} page`;
    ui.connection.classList.add("good");
  } catch (error) {
    ui.connection.textContent = "Open x.com in the active tab";
    ui.connection.classList.add("bad");
  }
}

init();
