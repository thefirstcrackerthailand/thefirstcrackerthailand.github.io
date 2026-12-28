/* MJ POS — เว็บเจ้าของร้าน : แท็บ "พนักงาน" (ลงเวลาเข้า-ออกงาน)
 * ข้อมูลอยู่ใน Firestore ผ่าน Cloud Function "att" — ตรวจสิทธิ์ด้วยบัญชี Google ที่ล็อกอิน (ต้องอยู่ใน OWNER_EMAILS)
 */
(function () {
'use strict';
const M = window.MJ; if (!M) return;
const { st, esc, toast, $ } = M;
const CFG = window.OWNER_CONFIG || {};
const pad = n => String(n).padStart(2, '0');
const ymd = d => { d = new Date(d); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const hm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const hrs = ms => { const m = Math.round(ms / 60e3); return Math.floor(m / 60) + ':' + pad(m % 60); };
const TH_M = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const thDay = s => { const [y, m, d] = s.split('-').map(Number); return d + ' ' + TH_M[m - 1]; };

const S = {
  sub: 'report', from: ymd(Date.now() - 6 * 864e5), to: ymd(Date.now()), branch: 'all',
  logs: null, staff: null, branches: null, err: '', busy: false, loadedKey: '',
};

async function call(action, body) {
  if (st.demo) return demo(action, body);
  if (!st.token || st.tokenExp < Date.now() + 30e3) await M.requestToken('');
  const r = await fetch(CFG.attApi, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + st.token }, body: JSON.stringify({ action, ...(body || {}) }) });
  const j = await r.json().catch(() => ({ error: 'เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง (' + r.status + ')' }));
  if (!r.ok) throw new Error(j.error || ('ผิดพลาด ' + r.status));
  return j;
}

/* ---------- โหลด ---------- */
async function load(force) {
  const key = S.sub + '|' + S.from + '|' + S.to;
  if (S.busy || (!force && S.loadedKey === key)) return;
  S.busy = true; S.err = '';
  try {
    if (!S.staff || force) S.staff = (await call('staff')).staff;
    if (!S.branches || force) S.branches = (await call('branches')).branches;
    if (S.sub === 'report') S.logs = (await call('report', { from: S.from, to: S.to })).logs;
    S.loadedKey = key;
  } catch (e) { S.err = e.message; S.loadedKey = key; }
  S.busy = false; M.render();
}

/* ---------- จับคู่เข้า-ออก ---------- */
function shifts() {
  const by = {};
  (S.logs || []).filter(l => S.branch === 'all' || l.branch === S.branch).forEach(l => { (by[l.staffId] = by[l.staffId] || []).push(l); });
  const out = [];
  Object.values(by).forEach(list => {
    list.sort((a, b) => a.at - b.at);
    let open = null;
    list.forEach(l => {
      if (l.type === 'IN') { if (open) out.push({ in: open }); open = l; }
      else { if (open && l.at - open.at < 20 * 3600e3) { out.push({ in: open, out: l }); open = null; } else out.push({ out: l }); }
    });
    if (open) out.push({ in: open });
  });
  return out.map(s => {
    const a = s.in || s.out;
    return { ...s, name: a.name, staffId: a.staffId, branch: a.branch, day: a.day, at: a.at, ms: s.in && s.out ? s.out.at - s.in.at : 0 };
  }).sort((a, b) => b.at - a.at);
}

/* ---------- หน้าจอ ---------- */
function subTabs() {
  return '<div class="seg" style="margin-bottom:12px">' + [['report', 'รายงานเวลาทำงาน'], ['staff', 'รายชื่อพนักงาน'], ['wifi', 'Wi-Fi สาขา']].map(([k, l]) =>
    '<button type="button" data-st="sub" data-v="' + k + '" aria-pressed="' + (S.sub === k) + '">' + l + '</button>').join('') + '</div>';
}
function view(v) {
  if (!CFG.attApi && !st.demo) { v.innerHTML = '<div class="empty">ยังไม่ได้ตั้งค่าระบบลงเวลา (attApi ใน owner/config.js)</div>'; return; }
  load(false);
  let h = subTabs();
  if (S.err) h += '<div class="card"><p class="err" style="margin:0">' + esc(S.err) + '</p><button type="button" class="btn sm" data-st="reload" style="margin-top:8px">ลองใหม่</button></div>';
  else if (S.busy && !S.staff) h += '<div class="empty">กำลังโหลด…</div>';
  else h += ({ report: vReport, staff: vStaff, wifi: vWifi })[S.sub]();
  v.innerHTML = h;
}

function vReport() {
  const list = shifts();
  const brs = [...new Set((S.branches || []).map(b => b.name).concat((S.logs || []).map(l => l.branch)))];
  let h = '<div class="dsub"><span style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
    '<label>จาก <input type="date" class="field" id="at-from" value="' + S.from + '" max="' + ymd(Date.now()) + '"></label>' +
    '<label>ถึง <input type="date" class="field" id="at-to" value="' + S.to + '" max="' + ymd(Date.now()) + '"></label>' +
    (brs.length > 1 ? '<select class="field" id="at-br"><option value="all">ทุกสาขา</option>' + brs.map(b => '<option' + (S.branch === b ? ' selected' : '') + '>' + esc(b) + '</option>').join('') + '</select>' : '') +
    '</span><button type="button" class="btn sm" data-st="csv"' + (list.length ? '' : ' disabled') + '>⬇ CSV</button></div>';
  if (S.busy && !S.logs) return h + '<div class="empty">กำลังโหลด…</div>';
  if (!list.length) return h + '<div class="empty">ยังไม่มีการลงเวลาในช่วงนี้</div>';
  // สรุปต่อคน
  const sum = {};
  list.forEach(s => { const x = sum[s.staffId] = sum[s.staffId] || { name: s.name, days: new Set(), ms: 0, miss: 0 }; x.days.add(s.day); x.ms += s.ms; if (!(s.in && s.out) && !(s.in && s.day === ymd(Date.now()))) x.miss++; });
  h += '<div class="card"><h3>สรุปต่อคน</h3><div class="tbl"><table><thead><tr><th>พนักงาน</th><th class="r">วันทำงาน</th><th class="r">ชั่วโมงรวม</th><th class="r">ลงเวลาไม่ครบ</th></tr></thead><tbody>' +
    Object.values(sum).sort((a, b) => b.ms - a.ms).map(x => '<tr><td>' + esc(x.name) + '</td><td class="r">' + x.days.size + '</td><td class="r">' + hrs(x.ms) + '</td><td class="r">' + (x.miss ? '<span class="neg">' + x.miss + '</span>' : '—') + '</td></tr>').join('') +
    '</tbody></table></div></div>';
  h += '<div class="card"><h3>รายวัน</h3><div class="tbl"><table><thead><tr><th>วันที่</th><th>พนักงาน</th><th>สาขา</th><th>เข้า</th><th>ออก</th><th class="r">ชั่วโมง</th></tr></thead><tbody>' +
    list.map(s => '<tr><td>' + thDay(s.day) + '</td><td>' + esc(s.name) + '</td><td>' + esc(s.branch) + '</td>' +
      '<td>' + (s.in ? '<button type="button" class="tlink" data-st="photo" data-id="' + s.in.id + '" data-cap="' + esc(s.name + ' · เข้า ' + hm(s.in.at)) + '">' + hm(s.in.at) + ' 📷</button>' : '<span class="neg">ไม่ได้ลง</span>') + '</td>' +
      '<td>' + (s.out ? '<button type="button" class="tlink" data-st="photo" data-id="' + s.out.id + '" data-cap="' + esc(s.name + ' · ออก ' + hm(s.out.at)) + '">' + hm(s.out.at) + ' 📷</button>' : '<span class="neg">' + (s.in && s.day === ymd(Date.now()) ? 'ยังทำงานอยู่' : 'ไม่ได้ลง') + '</span>') + '</td>' +
      '<td class="r">' + (s.ms ? hrs(s.ms) : '—') + '</td></tr>').join('') + '</tbody></table></div></div>';
  return h;
}

function vStaff() {
  const list = (S.staff || []).slice().sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name, 'th'));
  let h = '<div class="dsub"><span>' + list.filter(s => s.active).length + ' คนที่ใช้งาน · พนักงานลงเวลาที่ <b>/checkin/</b> ด้วย PIN ของตัวเอง</span><button type="button" class="btn sm primary" data-st="staff-add">＋ เพิ่มพนักงาน</button></div>';
  if (!list.length) return h + '<div class="empty">ยังไม่มีพนักงาน — กด "เพิ่มพนักงาน" แล้วตั้ง PIN ให้แต่ละคน</div>';
  return h + '<div class="card"><div class="mlist">' + list.map(s =>
    '<button type="button" class="mrow" data-st="staff-edit" data-id="' + esc(s.id) + '"><span><b>' + esc(s.name) + '</b><small>' + esc([s.role, s.branch].filter(Boolean).join(' · ')) + '</small></span>' +
    '<span class="r">' + (s.active ? '' : '<em class="tagm">ปิดใช้งาน</em>') + '</span></button>').join('') + '</div></div>';
}

function vWifi() {
  const list = S.branches || [];
  let h = '<div class="card"><h3>หลักการตรวจ Wi-Fi</h3><p class="muted" style="margin:0">เว็บตรวจชื่อ Wi-Fi ในมือถือไม่ได้ ระบบจึงเทียบ <b>IP อินเทอร์เน็ต</b> ของมือถือกับ IP ของ Wi-Fi สาขา — ' +
    'เครื่อง POS ที่ต่อ Wi-Fi ร้านจะแจ้ง IP ให้เองทุก 10 นาที (IP เปลี่ยนก็ตามทัน) · ถ้ายังไม่มี ให้มาที่ร้าน ต่อ Wi-Fi ร้าน แล้วกด "เพิ่ม IP ของเน็ตที่ใช้อยู่ตอนนี้"</p></div>';
  h += '<div class="dsub" style="margin-top:12px"><span>' + list.length + ' สาขา</span><button type="button" class="btn sm" data-st="br-add">＋ เพิ่มสาขา</button></div>';
  if (!list.length) return h + '<div class="empty">ยังไม่มีสาขา — เปิดแอป POS ที่ร้าน (เวอร์ชัน 1.20 ขึ้นไป) แล้วรอสักครู่ หรือกด "เพิ่มสาขา"</div>';
  return h + list.map(b => '<div class="card"><h3>' + esc(b.name) + '</h3>' +
    '<p class="muted" style="margin:0 0 6px">เครื่อง POS แจ้งล่าสุด: ' + (b.lastPing ? esc(new Date(b.lastPing).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })) : 'ยังไม่เคย') + '</p>' +
    (b.ips.length ? '<p style="margin:0 0 6px">IP จากเครื่อง POS: ' + b.ips.map(x => '<code>' + esc(x.ip) + '</code>').join(' ') + '</p>' : '') +
    '<p style="margin:0 0 10px">IP ที่ตั้งเอง: ' + (b.fixedIps.length ? b.fixedIps.map(ip => '<code>' + esc(ip) + '</code> <button type="button" class="tlink" data-st="ip-del" data-br="' + esc(b.name) + '" data-ip="' + esc(ip) + '">ลบ</button>').join(' ') : '<span class="muted">—</span>') + '</p>' +
    '<button type="button" class="btn sm" data-st="ip-here" data-br="' + esc(b.name) + '">เพิ่ม IP ของเน็ตที่ใช้อยู่ตอนนี้</button></div>').join('');
}

/* ---------- dialogs ---------- */
function staffDialog(s) {
  const isNew = !s; s = s || { name: '', role: '', branch: 'ทุกสาขา', active: true };
  const brs = ['ทุกสาขา', ...new Set((S.branches || []).map(b => b.name))];
  const d = $('dlg');
  d.innerHTML = '<form method="dialog" class="mform"><h3>' + (isNew ? 'เพิ่มพนักงาน' : 'แก้ไขพนักงาน') + '</h3>' +
    '<label>ชื่อ<input class="field" name="name" required maxlength="40" value="' + esc(s.name) + '"></label>' +
    '<label>ตำแหน่ง (ไม่บังคับ)<input class="field" name="role" maxlength="30" value="' + esc(s.role) + '" placeholder="เช่น บาริสต้า"></label>' +
    '<label>สาขาที่ลงเวลาได้<select class="field" name="branch">' + brs.map(b => '<option' + (b === s.branch ? ' selected' : '') + '>' + esc(b) + '</option>').join('') + '</select></label>' +
    '<label>PIN 4–6 หลัก' + (isNew ? '' : ' (เว้นว่าง = ใช้ PIN เดิม)') + '<input class="field" name="pin" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" autocomplete="off"' + (isNew ? ' required' : '') + '></label>' +
    (isNew ? '' : '<label class="chk"><input type="checkbox" name="active"' + (s.active ? ' checked' : '') + '> ใช้งานอยู่</label>') +
    '<p class="err" id="sf-err" hidden></p><div class="acts"><button type="button" class="btn ghost" data-act="dlg-close">ยกเลิก</button><button type="submit" class="btn primary">บันทึก</button></div></form>';
  d.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target), err = $('sf-err');
    const body = { id: s.id, name: String(f.get('name')).trim(), role: String(f.get('role')).trim(), branch: f.get('branch'), pin: String(f.get('pin') || ''), active: isNew ? true : !!f.get('active') };
    try { await call('staffSave', body); d.close(); toast('บันทึกแล้ว'); S.staff = null; load(true); }
    catch (x) { err.textContent = x.message; err.hidden = false; }
  };
  d.showModal();
}
async function photoDialog(id, cap) {
  const d = $('dlg');
  d.innerHTML = '<div class="mform"><h3>' + esc(cap) + '</h3><div id="ph" class="muted">กำลังโหลดรูป…</div><div class="acts"><button type="button" class="btn" data-act="dlg-close">ปิด</button></div></div>';
  d.showModal();
  try { const r = await call('photo', { id }); $('ph').innerHTML = r.data ? '<img src="' + r.data + '" alt="" style="width:100%;border-radius:12px">' : 'ไม่พบรูป'; }
  catch (e) { $('ph').textContent = e.message; }
}
async function branchSave(name, fixedIps) {
  await call('branchSave', { name, fixedIps }); S.branches = null; await load(true);
}
function csv() {
  const rows = [['วันที่', 'พนักงาน', 'สาขา', 'เข้า', 'ออก', 'ชั่วโมง']].concat(shifts().map(s =>
    [s.day, s.name, s.branch, s.in ? hm(s.in.at) : '', s.out ? hm(s.out.at) : '', s.ms ? (s.ms / 3600e3).toFixed(2) : '']));
  const blob = new Blob(['\ufeff' + rows.map(r => r.map(x => '"' + String(x).replace(/"/g, '""') + '"').join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'เวลาทำงาน_' + S.from + '_' + S.to + '.csv'; a.click();
}

/* ---------- ตัวอย่าง ---------- */
const D = { staff: [{ id: 's1', name: 'มายด์', role: 'บาริสต้า', branch: 'ทุกสาขา', active: true }, { id: 's2', name: 'ต้น', role: 'บาริสต้า', branch: 'สาขาหลัก', active: true }, { id: 's3', name: 'ฝน', role: 'แคชเชียร์', branch: 'สาขาหลัก', active: true }] };
function demo(action, b) {
  if (action === 'staff') return Promise.resolve({ staff: D.staff });
  if (action === 'branches') return Promise.resolve({ branches: [{ id: 'main', name: 'สาขาหลัก', ips: [{ ip: '203.0.113.10', at: Date.now() - 4e5 }], fixedIps: [], lastPing: Date.now() - 4e5 }] });
  if (action === 'report') {
    const logs = []; let n = 0;
    for (let i = 6; i >= 0; i--) {
      const base = new Date(); base.setDate(base.getDate() - i); base.setHours(0, 0, 0, 0);
      D.staff.forEach((s, k) => {
        if ((i + k) % 5 === 4) return;
        const tin = base.getTime() + (7.5 + k * .5) * 3600e3 + (k * 7 + i * 3) % 20 * 60e3, tout = tin + (8 + (k + i) % 3 * .5) * 3600e3;
        logs.push({ id: 'd' + n++, staffId: s.id, name: s.name, branch: 'สาขาหลัก', type: 'IN', at: tin, day: ymd(tin) });
        if (i > 0 || k === 2) logs.push({ id: 'd' + n++, staffId: s.id, name: s.name, branch: 'สาขาหลัก', type: 'OUT', at: tout, day: ymd(tout) });
      });
    }
    return Promise.resolve({ logs });
  }
  if (action === 'photo') return Promise.resolve({ data: '' });
  return Promise.reject(new Error('โหมดตัวอย่าง — ไม่บันทึกจริง'));
}

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-st]'); if (!t) return;
  const a = t.dataset.st;
  try {
    if (a === 'sub') { S.sub = t.dataset.v; M.render(); }
    else if (a === 'reload') { S.loadedKey = ''; S.staff = null; load(true); }
    else if (a === 'csv') csv();
    else if (a === 'photo') photoDialog(t.dataset.id, t.dataset.cap);
    else if (a === 'staff-add') staffDialog(null);
    else if (a === 'staff-edit') staffDialog(S.staff.find(s => s.id === t.dataset.id));
    else if (a === 'br-add') { const name = prompt('ชื่อสาขา (ต้องตรงกับชื่อสาขาในแอป POS)', 'สาขาหลัก'); if (name) await branchSave(name.trim(), []); }
    else if (a === 'ip-here') {
      const b = S.branches.find(x => x.name === t.dataset.br), ip = (await call('myIp')).ip;
      if (b.fixedIps.includes(ip)) return toast('IP นี้อยู่ในรายการแล้ว');
      await branchSave(b.name, b.fixedIps.concat(ip)); toast('เพิ่ม ' + ip + ' ให้ ' + b.name + ' แล้ว');
    }
    else if (a === 'ip-del') { const b = S.branches.find(x => x.name === t.dataset.br); await branchSave(b.name, b.fixedIps.filter(x => x !== t.dataset.ip)); }
  } catch (x) { toast(x.message); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'at-from' && e.target.value) { S.from = e.target.value; if (S.to < S.from) S.to = S.from; load(true); }
  else if (e.target.id === 'at-to' && e.target.value) { S.to = e.target.value; if (S.from > S.to) S.from = S.to; load(true); }
  else if (e.target.id === 'at-br') { S.branch = e.target.value; M.render(); }
});

M.views = Object.assign(M.views || {}, { att: view });
})();
