const API = 'http://127.0.0.1:9614';
let enabled = true;

function badge() {
  chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
  chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
}
chrome.storage.local.get('enabled').then((r) => { enabled = r.enabled !== false; badge(); });
chrome.action.onClicked.addListener(() => {
  enabled = !enabled;
  chrome.storage.local.set({ enabled });
  badge();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'turbodl', title: 'تحميل بواسطة TurboDL', contexts: ['link', 'video', 'audio', 'image'] });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.linkUrl || info.srcUrl;
  if (url) send(url, tab && tab.url).catch(() => {});
});

async function send(url, referrer, filename) {
  const headers = { 'User-Agent': navigator.userAgent };
  try {
    const cookies = await chrome.cookies.getAll({ url });
    if (cookies.length) headers.Cookie = cookies.map((c) => c.name + '=' + c.value).join('; ');
  } catch (e) {}
  if (referrer) headers.Referer = referrer;
  const r = await fetch(API + '/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, headers, filename }),
  });
  return r.ok;
}

chrome.downloads.onCreated.addListener(async (item) => {
  if (!enabled) return;
  const url = item.finalUrl || item.url;
  if (!/^https?:/i.test(url)) return;
  try {
    const ok = await send(url, item.referrer);
    if (ok) {
      await chrome.downloads.cancel(item.id);
      await chrome.downloads.erase({ id: item.id });
    }
  } catch (e) {
    // البرنامج مش شغال: كروم يكمل التحميل عادي
  }
});
