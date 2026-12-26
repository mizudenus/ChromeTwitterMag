(() => {
  if (window.__xFollowReviewLoaded) return;
  window.__xFollowReviewLoaded = true;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const reserved = new Set([
    "home", "explore", "notifications", "messages", "settings", "compose",
    "search", "i", "intent", "tos", "privacy", "help", "login", "logout",
    "signup", "hashtag", "share", "account", "jobs", "download", "premium"
  ]);

  function pageKind() {
    const path = location.pathname.replace(/\/$/, "");
    if (/\/following$/.test(path)) return "following";
    if (/\/followers$/.test(path)) return "followers";
    if (/\/with_replies$/.test(path)) return "profile";
    return "other";
  }

  function parseHandle(href) {
    if (!href) return "";
    const match = href.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
    if (!match || reserved.has(match[1].toLowerCase())) return "";
    return match[1];
  }

  function visibleUsers() {
    const cells = [...document.querySelectorAll('[data-testid="UserCell"]')];
    const found = new Map();
    for (const cell of cells) {
      let handle = "";
      for (const link of cell.querySelectorAll('a[href]')) {
        handle = parseHandle(new URL(link.href, location.href).pathname);
        if (handle) break;
      }
      if (!handle) continue;
      const texts = [...cell.querySelectorAll("span")].map(n => n.textContent.trim()).filter(Boolean);
      const displayName = texts.find(t => !t.startsWith("@") && t.length < 100) || handle;
      const avatar = cell.querySelector('img[src]')?.src || "";
      found.set(handle.toLowerCase(), {
        handle,
        displayName,
        avatar,
        url: `https://x.com/${handle}`,
        source: pageKind()
      });
    }
    return [...found.values()];
  }

  function updateStoredStatus(status) {
    chrome.storage.local.set({ xfrStatus: status });
    chrome.runtime.sendMessage({ type: "xfr-status", status }).catch(() => {});
  }

  function routeOwner() {
    const match = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/(?:following|followers)$/);
    return match?.[1] || "";
  }

  function loggedInHandle() {
    const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    return profileLink ? parseHandle(new URL(profileLink.href, location.href).pathname) : "";
  }

  async function scanList() {
    const kind = pageKind();
    if (kind !== "following" && kind !== "followers") {
      throw new Error("Open your Following page or the reference account’s Followers page in this tab, then scan again.");
    }
    const users = new Map();
    let unchanged = 0;
    let previousSize = -1;
    const maxPasses = 600;
    for (let pass = 0; pass < maxPasses; pass++) {
      for (const user of visibleUsers()) users.set(user.handle.toLowerCase(), user);
      updateStoredStatus({ phase: "scan", current: users.size, total: 0, detail: `Loaded ${users.size} accounts from X` });
      if (users.size === previousSize) unchanged++; else unchanged = 0;
      if (unchanged >= 5) break;
      previousSize = users.size;
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      await sleep(900);
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    await sleep(250);
    return { kind, owner: routeOwner(), viewer: loggedInHandle(), users: [...users.values()] };
  }

  function getFollowingButton(cell) {
    const buttons = [...cell.querySelectorAll('button,[role="button"]')];
    return buttons.find(button => {
      const label = `${button.getAttribute("aria-label") || ""} ${button.textContent || ""}`.trim().toLowerCase();
      const testId = button.getAttribute("data-testid") || "";
      return /unfollow/i.test(testId) || /^following\b/.test(label) || /\bfollowing\b/.test(label);
    });
  }

  function findCell(handle) {
    const wanted = handle.toLowerCase();
    return [...document.querySelectorAll('[data-testid="UserCell"]')].find(cell => {
      return [...cell.querySelectorAll("a[href]")].some(link => parseHandle(new URL(link.href, location.href).pathname).toLowerCase() === wanted);
    });
  }

  function visibleWarning() {
    const text = document.body?.innerText?.slice(-12000).toLowerCase() || "";
    const phrases = ["rate limit", "try again later", "you are unable to", "temporarily limited", "something went wrong", "too many requests"];
    return phrases.find(phrase => text.includes(phrase)) || "";
  }

  async function clickUnfollow(handle) {
    let cell = findCell(handle);
    for (let pass = 0; !cell && pass < 100; pass++) {
      window.scrollBy({ top: Math.max(450, window.innerHeight * 0.75), behavior: "instant" });
      await sleep(500);
      cell = findCell(handle);
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4 && pass > 8) break;
    }
    if (!cell) return { ok: false, error: "Account was not found on the current Following page." };
    const button = getFollowingButton(cell);
    if (!button) return { ok: false, error: "X did not show a Following button for this account." };
    button.click();
    await sleep(450);
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog) {
      const confirm = [...dialog.querySelectorAll('button,[role="button"]')].find(el => /unfollow/i.test(el.textContent || el.getAttribute("aria-label") || ""));
      if (confirm) {
        confirm.click();
        await sleep(650);
      } else {
        return { ok: false, error: "X opened a confirmation dialog that the extension could not identify." };
      }
    }
    const warning = visibleWarning();
    if (warning) return { ok: false, rateLimited: true, error: `X warning detected: ${warning}` };
    const refreshedCell = findCell(handle);
    if (refreshedCell && getFollowingButton(refreshedCell)) return { ok: false, error: "X did not confirm the unfollow." };
    return { ok: true };
  }

  async function runUnfollow(users, settings) {
    if (pageKind() !== "following") throw new Error("For an unfollow run, open your own Following page in the active tab.");
    const owner = routeOwner();
    const viewer = loggedInHandle();
    if (!owner || !viewer || owner.toLowerCase() !== viewer.toLowerCase()) throw new Error("The open Following page does not match the signed-in X account. Open your own profile’s Following page before running.");
    const wanted = [...new Set(users.map(u => u.handle))];
    let stopped = false;
    let paused = false;
    const status = { phase: "unfollow", current: 0, total: wanted.length, detail: "Starting queue", success: [], errors: [], paused: false, stopped: false, log: [] };
    updateStoredStatus(status);
    const delay = Math.max(1000, Number(settings.delaySeconds || 2) * 1000);
    const batchSize = Math.max(1, Number(settings.batchSize || 10));
    const cooldown = Math.max(5000, Number(settings.cooldownSeconds || 60) * 1000);
    window.__xfrControl = {
      pause() { paused = true; status.paused = true; status.detail = "Paused"; updateStoredStatus(status); },
      resume() { paused = false; status.paused = false; status.detail = "Resuming"; updateStoredStatus(status); },
      stop() { stopped = true; status.stopped = true; status.detail = "Stopping after current action"; updateStoredStatus(status); }
    };
    for (let i = 0; i < wanted.length; i++) {
      while (paused && !stopped) await sleep(300);
      if (stopped) break;
      status.detail = `Unfollowing @${wanted[i]}`;
      status.current = i;
      updateStoredStatus(status);
      const result = await clickUnfollow(wanted[i]);
      if (result.ok) {
        status.success.push(wanted[i]);
        status.log.push({ at: new Date().toISOString(), type: "success", ok: true, message: `Unfollowed @${wanted[i]}` });
      } else {
        status.errors.push({ handle: wanted[i], error: result.error });
        status.log.push({ at: new Date().toISOString(), type: "error", ok: false, message: `@${wanted[i]} · ${result.error}` });
      }
      status.current = i + 1;
      if (result.rateLimited) {
        status.phase = "paused";
        status.paused = true;
        status.detail = `${result.error}. Run stopped; review X and resume manually if appropriate.`;
        updateStoredStatus(status);
        return { ...status };
      }
      updateStoredStatus(status);
      if (i < wanted.length - 1) {
        if ((i + 1) % batchSize === 0) {
          status.detail = `Batch complete (${i + 1}/${wanted.length}); cooldown`;
          updateStoredStatus(status);
          await sleep(cooldown);
        } else {
          await sleep(delay);
        }
      }
    }
    status.phase = "done";
    status.detail = status.stopped ? "Stopped" : `Finished: ${status.success.length} unfollowed, ${status.errors.length} skipped or failed`;
    updateStoredStatus(status);
    return { ...status };
  }

  async function profileActivity() {
    if (!/\/with_replies\/?$/.test(location.pathname)) throw new Error("Profile activity scan needs an X profile opened on its Replies timeline.");
    for (let i = 0; i < 30; i++) {
      const times = [...document.querySelectorAll('article time[datetime]')];
      if (times.length) {
        const dates = times.map(node => node.dateTime || node.getAttribute("datetime")).filter(value => !Number.isNaN(new Date(value).getTime()));
        dates.sort((a, b) => new Date(b).getTime() - new Date(a).getTime());
        return { latest: dates[0] || "", count: times.length };
      }
      await sleep(500);
    }
    return { latest: "", count: 0 };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "xfr-page-info") {
      sendResponse({ kind: pageKind(), owner: routeOwner(), viewer: loggedInHandle(), url: location.href });
      return;
    }
    if (message?.type === "xfr-scan-list") {
      scanList().then(sendResponse).catch(error => sendResponse({ error: error.message }));
      return true;
    }
    if (message?.type === "xfr-unfollow") {
      runUnfollow(message.users || [], message.settings || {}).then(sendResponse).catch(error => sendResponse({ error: error.message }));
      return true;
    }
    if (message?.type === "xfr-control") {
      const control = window.__xfrControl;
      control?.[message.action]?.();
      sendResponse({ ok: !!control });
      return;
    }
    if (message?.type === "xfr-profile-activity") {
      profileActivity().then(sendResponse).catch(error => sendResponse({ error: error.message }));
      return true;
    }
  });
})();
