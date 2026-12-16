const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sanitize(n) {
  return (n || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 200) || 'download';
}
function nameFromDisposition(h) {
  if (!h) return null;
  let m = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(h);
  if (m) { try { return decodeURIComponent(m[1].trim().replace(/^"|"$/g, '')); } catch {} }
  m = /filename\s*=\s*"([^"]+)"/i.exec(h) || /filename\s*=\s*([^;]+)/i.exec(h);
  return m ? m[1].trim() : null;
}
function nameFromUrl(u) {
  try { return decodeURIComponent(path.basename(new URL(u).pathname)) || null; } catch { return null; }
}
function uniquePath(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p) && !fs.existsSync(p + '.part')) return p;
  const ext = path.extname(name), base = path.basename(name, ext);
  for (let i = 1; ; i++) {
    p = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(p) && !fs.existsSync(p + '.part')) return p;
  }
}

class Download extends EventEmitter {
  constructor(o) {
    super();
    this.id = o.id;
    this.url = o.url;
    this.headers = o.headers || {};
    this.dir = o.dir;
    this.connections = o.connections || 16;
    this.filename = o.filename || null;
    this.filePath = o.filePath || null;
    this.total = o.total || 0;
    this.range = !!o.range;
    this.chunks = o.chunks || null;
    this.status = o.status || 'queued';
    this.error = o.error || null;
    this.addedAt = o.addedAt || Date.now();
    this.speed = 0;
    this.downloaded = this.status === 'done' ? this.total : this.chunks ? this.chunks.reduce((s, c) => s + c.written, 0) : 0;
    this.timer = null;
  }

  toJSON() {
    const { id, url, headers, dir, connections, filename, filePath, total, range, chunks, status, error, addedAt } = this;
    return { id, url, headers, dir, connections, filename, filePath, total, range, chunks, status, error, addedAt };
  }

  snapshot() {
    const eta = this.speed > 1 && this.total ? (this.total - this.downloaded) / this.speed : 0;
    return {
      id: this.id, filename: this.filename, filePath: this.filePath, url: this.url,
      total: this.total, downloaded: this.downloaded, speed: this.speed, eta,
      status: this.status, error: this.error, addedAt: this.addedAt,
    };
  }

  async start() {
    if (this.status === 'downloading' || this.status === 'done') return;
    this.status = 'downloading';
    this.error = null;
    this.failure = null;
    this.abort = new AbortController();
    this.emit('save');
    try {
      if (!this.chunks) await this.probe();
      await this.run();
      if (this.status === 'downloading') {
        fs.renameSync(this.filePath + '.part', this.filePath);
        this.downloaded = this.total || this.downloaded;
        this.status = 'done';
        this.speed = 0;
      }
    } catch (e) {
      if (this.status === 'downloading') { this.status = 'error'; this.error = e.message; }
    } finally {
      this.stopTimer();
      this.speed = 0;
      this.emit('save');
      this.emit('end');
    }
  }

  reqHeaders(extra) {
    return { ...this.headers, 'Accept-Encoding': 'identity', ...extra };
  }

  async probe() {
    const res = await fetch(this.url, {
      headers: this.reqHeaders({ Range: 'bytes=0-0' }),
      redirect: 'follow', signal: this.abort.signal,
    });
    if (!res.ok && res.status !== 206) throw new Error('HTTP ' + res.status);
    if (res.url) this.url = res.url;
    let total = 0, range = false;
    const cr = res.headers.get('content-range');
    if (res.status === 206 && cr) {
      const m = /\/(\d+)$/.exec(cr);
      if (m) { total = +m[1]; range = true; }
    } else {
      total = +(res.headers.get('content-length') || 0);
    }
    const cd = res.headers.get('content-disposition');
    res.body && res.body.cancel().catch(() => {});
    this.total = total;
    this.range = range;
    if (!this.filename) this.filename = sanitize(nameFromDisposition(cd) || nameFromUrl(this.url) || 'download');
    fs.mkdirSync(this.dir, { recursive: true });
    this.filePath = uniquePath(this.dir, this.filename);
    this.filename = path.basename(this.filePath);
    this.makeChunks();
    this.createPart();
  }

  makeChunks() {
    this.downloaded = 0;
    if (this.range && this.total > 0) {
      const size = Math.min(16 * MB, Math.max(1 * MB, Math.ceil(this.total / (this.connections * 4))));
      this.chunks = [];
      for (let s = 0; s < this.total; s += size) {
        this.chunks.push({ start: s, end: Math.min(s + size, this.total) - 1, written: 0, done: false });
      }
    } else {
      this.chunks = [{ start: 0, end: this.total ? this.total - 1 : -1, written: 0, done: false, single: true }];
    }
  }

  createPart() {
    const part = this.filePath + '.part';
    fs.writeFileSync(part, '');
    if (this.total) fs.truncateSync(part, this.total);
  }

  async run() {
    const part = this.filePath + '.part';
    if (!fs.existsSync(part)) { this.makeChunks(); this.createPart(); }
    const fh = await fs.promises.open(part, 'r+');
    try {
      this.startTimer();
      const pending = this.chunks.filter((c) => !c.done);
      let idx = 0;
      const worker = async () => {
        while (idx < pending.length && this.status === 'downloading') {
          const c = pending[idx++];
          try { await this.runChunk(c, fh); }
          catch (e) {
            if (this.status === 'downloading') { this.failure = e; this.abort.abort(); }
            return;
          }
        }
      };
      const n = this.chunks[0].single ? 1 : Math.min(this.connections, pending.length || 1);
      await Promise.all(Array.from({ length: n }, worker));
      if (this.failure) throw this.failure;
    } finally {
      await fh.close().catch(() => {});
    }
  }

  async runChunk(c, fh) {
    let attempt = 0;
    while (true) {
      try {
        await this.fetchChunk(c, fh);
        c.done = true;
        this.emit('save');
        return;
      } catch (e) {
        if (this.status !== 'downloading') throw e;
        if (++attempt > 6) throw e;
        await sleep(Math.min(1000 * attempt, 5000));
      }
    }
  }

  async fetchChunk(c, fh) {
    let headers;
    if (c.single) {
      this.downloaded -= c.written;
      c.written = 0;
      headers = this.reqHeaders();
    } else {
      headers = this.reqHeaders({ Range: `bytes=${c.start + c.written}-${c.end}` });
    }
    const res = await fetch(this.url, { headers, redirect: 'follow', signal: this.abort.signal });
    if (c.single ? !res.ok : res.status !== 206) throw new Error('HTTP ' + res.status);
    const reader = res.body.getReader();
    let buf = [], bl = 0;
    const flush = async () => {
      if (!bl) return;
      const b = Buffer.concat(buf, bl);
      buf = []; bl = 0;
      await fh.write(b, 0, b.length, c.start + c.written);
      c.written += b.length;
      this.downloaded += b.length;
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        let v = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        if (c.end >= 0) {
          const allow = c.end + 1 - (c.start + c.written + bl);
          if (allow <= 0) break;
          if (v.length > allow) v = v.subarray(0, allow);
        }
        buf.push(v); bl += v.length;
        if (bl >= 256 * 1024) await flush();
      }
      await flush();
    } finally {
      try { await flush(); } catch {}
      reader.cancel().catch(() => {});
    }
    if (c.end >= 0 && c.written !== c.end - c.start + 1) throw new Error('incomplete chunk');
    if (c.single && !this.total) this.total = c.written;
  }

  startTimer() {
    this.stopTimer();
    let last = this.downloaded, lastT = Date.now();
    this.timer = setInterval(() => {
      const now = Date.now();
      const inst = ((this.downloaded - last) * 1000) / Math.max(1, now - lastT);
      this.speed = this.speed ? this.speed * 0.6 + inst * 0.4 : inst;
      last = this.downloaded; lastT = now;
    }, 500);
  }
  stopTimer() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  pause() {
    if (this.status === 'downloading') { this.status = 'paused'; this.abort && this.abort.abort(); }
    else if (this.status === 'queued') this.status = 'paused';
    this.speed = 0;
    this.emit('save');
  }

  cancelAndClean() {
    if (this.status === 'downloading') { this.status = 'canceled'; this.abort && this.abort.abort(); }
    this.stopTimer();
    if (this.filePath && this.status !== 'done') {
      setTimeout(() => { try { fs.unlinkSync(this.filePath + '.part'); } catch {} }, 500);
    }
  }
}

module.exports = { Download, sanitize };
