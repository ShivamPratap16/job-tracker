// Saves the current page (or a right-clicked link / selected text) as a lead, then shows a small
// "Saved ✓" notice inside the page. Runs in the extension, so LinkedIn's and X's page rules don't block it.
importScripts("config.js");

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "save", title: "Save to Job Tracker", contexts: ["page", "link", "selection"] });
});

chrome.action.onClicked.addListener((tab) => save(tab));
chrome.contextMenus.onClicked.addListener((info, tab) => save(tab, info.linkUrl, info.selectionText));

async function selectedText(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => String(getSelection()).slice(0, 1500) });
    return r?.result || "";
  } catch {
    return ""; // chrome:// pages and the Web Store can't be scripted
  }
}

// On X/LinkedIn the post text is the useful part; take the post under the URL if nothing is selected.
async function postText(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const el = document.querySelector('article [data-testid="tweetText"]') ||
          document.querySelector(".feed-shared-update-v2__description, .update-components-text, .jobs-description__content");
        return el ? el.innerText.slice(0, 1500) : "";
      },
    });
    return r?.result || "";
  } catch {
    return "";
  }
}

async function save(tab, linkUrl, selection) {
  const text = selection || (await selectedText(tab.id)) || (await postText(tab.id));
  const lead = { url: linkUrl || tab.url, title: linkUrl ? "" : tab.title, text };
  let msg, ok = true;
  try {
    const r = await fetch(`${self.TRACKER.url}/api/ingest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${self.TRACKER.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ lead }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    msg = j.duplicate ? `Already in tracker · ${j.app.company}` : `Saved to tracker · ${j.app.company}`;
  } catch (e) {
    ok = false;
    msg = `Not saved: ${e.message}`;
  }
  chrome.action.setBadgeBackgroundColor({ color: ok ? "#1d7a4e" : "#a8323a" });
  chrome.action.setBadgeText({ text: ok ? "✓" : "!", tabId: tab.id });
  setTimeout(() => chrome.action.setBadgeText({ text: "", tabId: tab.id }), 2500);
  chrome.scripting.executeScript({ target: { tabId: tab.id }, func: toast, args: [msg, ok] }).catch(() => {});
}

// Injected into the page: a small notice in the bottom-right corner that fades out by itself.
function toast(msg, ok) {
  document.getElementById("jt-toast-host")?.remove();
  const host = document.createElement("div");
  host.id = "jt-toast-host";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    .t{position:fixed;right:20px;bottom:20px;z-index:2147483647;display:flex;align-items:center;gap:10px;
      font:600 14px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;background:#17202a;
      padding:12px 16px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.35);
      transform:translateY(12px);opacity:0;transition:transform .2s ease,opacity .2s ease;max-width:360px}
    .t.in{transform:none;opacity:1}
    .d{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-size:13px;flex:none;background:${ok ? "#1d7a4e" : "#a8323a"}}
    @media (prefers-reduced-motion:reduce){.t{transition:none}}
  </style><div class="t" role="status"><span class="d">${ok ? "✓" : "!"}</span><span class="m"></span></div>`;
  root.querySelector(".m").textContent = msg;
  document.documentElement.appendChild(host);
  const t = root.querySelector(".t");
  requestAnimationFrame(() => t.classList.add("in"));
  setTimeout(() => { t.classList.remove("in"); setTimeout(() => host.remove(), 250); }, ok ? 2200 : 4000);
}
