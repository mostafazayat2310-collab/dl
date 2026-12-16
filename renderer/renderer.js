const $ = (s) => document.querySelector(s);
const rows = new Map();
const ST = { queued: 'في الانتظار', downloading: 'جاري التحميل', paused: 'متوقف', done: 'مكتمل ✓', error: 'خطأ' };

function bytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}
function eta(s) {
  if (!s || !isFinite(s)) return '--';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? h + 'h ' : '') + (m ? m + 'm ' : '') + x + 's';
}

function makeRow(id) {
  const el = document.createElement('div');
  el.className = 'item';
  el.dataset.id = id;
  el.innerHTML = `<div class="top"><div class="name"></div><div class="btns">
    <button data-act="toggle"></button><button data-act="open">فتح</button>
    <button data-act="folder">الفولدر</button><button data-act="remove">حذف</button></div></div>
    <div class="bar"><div class="fill"></div></div>
    <div class="info"><span class="st"></span><span class="sz"></span><span class="sp"></span><span class="et"></span></div>`;
  return el;
}

function render(list) {
  const ids = new Set(list.map((d) => d.id));
  for (const [id, el] of rows) if (!ids.has(id)) { el.remove(); rows.delete(id); }
  let total = 0;
  for (const d of [...list].sort((a, b) => b.addedAt - a.addedAt)) {
    let el = rows.get(d.id);
    if (!el) { el = makeRow(d.id); rows.set(d.id, el); $('#list').appendChild(el); }
    el.classList.remove('queued', 'downloading', 'paused', 'done', 'error');
    el.classList.add(d.status);
    el.querySelector('.name').textContent = d.filename || d.url;
    const pct = d.status === 'done' ? 100 : d.total ? (d.downloaded / d.total) * 100 : 0;
    el.querySelector('.fill').style.width = pct + '%';
    el.querySelector('.st').textContent = ST[d.status] + (d.status === 'error' && d.error ? ' - ' + d.error : '');
    el.querySelector('.sz').textContent = bytes(d.downloaded) + (d.total ? ' / ' + bytes(d.total) + ` (${pct.toFixed(1)}%)` : '');
    el.querySelector('.sp').textContent = d.status === 'downloading' ? bytes(d.speed) + '/s' : '';
    el.querySelector('.et').textContent = d.status === 'downloading' && d.total ? 'متبقي ' + eta(d.eta) : '';
    const t = el.querySelector('[data-act=toggle]');
    t.style.display = d.status === 'done' ? 'none' : '';
    t.textContent = d.status === 'downloading' || d.status === 'queued' ? 'إيقاف' : 'استئناف';
    el.querySelector('[data-act=open]').style.display = d.status === 'done' ? '' : 'none';
    if (d.status === 'downloading') total += d.speed;
  }
  $('#totalSpeed').textContent = bytes(total) + '/s';
  $('#empty').style.display = list.length ? 'none' : '';
}

$('#list').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const id = b.closest('.item').dataset.id;
  const act = b.dataset.act;
  if (act === 'toggle') b.textContent === 'إيقاف' ? api.pause(id) : api.resume(id);
  else if (act === 'open') api.open(id);
  else if (act === 'folder') api.folder(id);
  else if (act === 'remove') api.remove(id);
});

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('.modal').classList.remove('show')));
$('#addBtn').onclick = () => { $('#urls').value = ''; $('#addModal').classList.add('show'); $('#urls').focus(); };
$('#addOk').onclick = async () => {
  const urls = $('#urls').value.split(/\s+/).filter((u) => /^https?:\/\//i.test(u));
  if (urls.length) await api.add(urls);
  $('#addModal').classList.remove('show');
};
$('#setBtn').onclick = async () => {
  const s = await api.getSettings();
  $('#dirInput').value = s.dir; $('#conn').value = s.connections; $('#maxc').value = s.maxConcurrent;
  $('#setModal').classList.add('show');
};
$('#pickDir').onclick = async () => { const d = await api.pickDir(); if (d) $('#dirInput').value = d; };
$('#setOk').onclick = async () => {
  await api.setSettings({ dir: $('#dirInput').value, connections: +$('#conn').value, maxConcurrent: +$('#maxc').value });
  $('#setModal').classList.remove('show');
};

api.onUpdate(render);
api.list().then(render);
