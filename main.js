const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { Download } = require('./downloader');

const PORT = 9614;
let win = null;
let settings = { dir: '', connections: 16, maxConcurrent: 3 };
const dls = new Map();

const userFile = (n) => path.join(app.getPath('userData'), n);

function loadSettings() {
  settings.dir = app.getPath('downloads');
  try { Object.assign(settings, JSON.parse(fs.readFileSync(userFile('settings.json'), 'utf8'))); } catch {}
}
function saveSettings() { fs.writeFileSync(userFile('settings.json'), JSON.stringify(settings)); }

let saveTimer = null;
function saveDownloads() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(userFile('downloads.json'), JSON.stringify([...dls.values()].map((d) => d.toJSON()))); } catch {}
  }, 800);
}

function wire(d) {
  d.on('save', saveDownloads);
  d.on('end', pump);
  dls.set(d.id, d);
}

function loadDownloads() {
  try {
    const arr = JSON.parse(fs.readFileSync(userFile('downloads.json'), 'utf8'));
    for (const o of arr) {
      if (o.status === 'downloading' || o.status === 'queued') o.status = 'paused';
      wire(new Download(o));
    }
  } catch {}
}

function pump() {
  const all = [...dls.values()];
  let free = settings.maxConcurrent - all.filter((d) => d.status === 'downloading').length;
  for (const d of all) {
    if (free <= 0) break;
    if (d.status === 'queued') { d.start(); free--; }
  }
}

function addDownload({ url, headers, filename, dir }) {
  if (!/^https?:\/\//i.test(url || '')) return null;
  const d = new Download({
    id: crypto.randomUUID(), url, headers: headers || {}, filename: filename || null,
    dir: dir || settings.dir, connections: settings.connections, status: 'queued',
  });
  wire(d);
  saveDownloads();
  pump();
  return d.id;
}

function startServer() {
  const okHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
  http.createServer((req, res) => {
    const origin = req.headers.origin || '';
    if (!okHosts.has(req.headers.host || '') || (origin && !origin.startsWith('chrome-extension://'))) {
      res.writeHead(403); return res.end();
    }
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && req.url === '/ping') { res.writeHead(200); return res.end('ok'); }
    if (req.method === 'POST' && req.url === '/add') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        try {
          const id = addDownload(JSON.parse(body));
          res.writeHead(id ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: !!id }));
          if (id && win) win.flashFrame(true);
        } catch { res.writeHead(400); res.end(); }
      });
      return;
    }
    res.writeHead(404); res.end();
  }).on('error', () => {}).listen(PORT, '127.0.0.1');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1000, height: 640, minWidth: 720, minHeight: 420, backgroundColor: '#14161c',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    loadSettings(); loadDownloads(); createWindow(); startServer();
    setInterval(() => {
      if (win) win.webContents.send('dl:update', [...dls.values()].map((d) => d.snapshot()));
    }, 400);
  });
  app.on('window-all-closed', () => {
    for (const d of dls.values()) if (d.status === 'downloading') d.pause();
    try { fs.writeFileSync(userFile('downloads.json'), JSON.stringify([...dls.values()].map((d) => d.toJSON()))); } catch {}
    app.quit();
  });
}

ipcMain.handle('dl:list', () => [...dls.values()].map((d) => d.snapshot()));
ipcMain.handle('dl:add', (_e, urls) => { (urls || []).forEach((u) => addDownload({ url: u.trim() })); });
ipcMain.handle('dl:pause', (_e, id) => { const d = dls.get(id); if (d) { d.pause(); pump(); } });
ipcMain.handle('dl:resume', (_e, id) => {
  const d = dls.get(id);
  if (d && ['paused', 'error'].includes(d.status)) { d.status = 'queued'; pump(); }
});
ipcMain.handle('dl:remove', (_e, id) => { const d = dls.get(id); if (d) { d.cancelAndClean(); dls.delete(id); saveDownloads(); pump(); } });
ipcMain.handle('dl:open', (_e, id) => { const d = dls.get(id); if (d && d.status === 'done') shell.openPath(d.filePath); });
ipcMain.handle('dl:folder', (_e, id) => {
  const d = dls.get(id);
  if (!d) return;
  if (d.status === 'done' && fs.existsSync(d.filePath)) shell.showItemInFolder(d.filePath); else shell.openPath(d.dir);
});
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, s) => { Object.assign(settings, s); saveSettings(); pump(); return settings; });
ipcMain.handle('settings:pickDir', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
