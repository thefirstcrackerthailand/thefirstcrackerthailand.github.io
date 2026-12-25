/* MJ POS — แอปควบคุมของเจ้าของร้าน (เวอร์ชันเว็บ) : ส่วนรายงานยอดขาย
 * พอร์ตจาก ui/OwnerControl.kt (แท็บรายงาน), DashboardStats.kt และ Exporter.kt
 * อ่านข้อมูลจาก Google Sheet ของร้านที่เครื่อง POS ส่งยอดขึ้น (แท็บ Orders, Items, StockMoves, Stock) — อ่านอย่างเดียว
 */
(function () {
'use strict';

const CFG = window.OWNER_CONFIG || {};
const SCOPES = 'openid email https://www.googleapis.com/auth/drive.file';
const LS = { sheet: 'mjo.sheet', sheetName: 'mjo.sheetName', tok: 'mjo.tok', range: 'mjo.range', branch: 'mjo.branch' };
const REFRESH_MS = 2 * 60 * 1000;
const DAY = 864e5;

// ค่าคงที่เดียวกับแอป POS
const METHODS = { CASH: 'เงินสด', PROMPTPAY: 'พร้อมเพย์', PLATFORM: 'Grab / LINE MAN' };
const MCOLOR = { CASH: 'var(--c1)', PROMPTPAY: 'var(--c2)', PLATFORM: 'var(--c5)' };
const CHANNELS = { STORE: 'หน้าร้าน', GRAB: 'Grab', LINEMAN: 'LINE MAN' };
const KINDS = { SALE: 'ขาย', VOID: 'ยกเลิกบิล', RECEIVE: 'รับของเข้า', COUNT: 'นับสต็อก', WASTE: 'ของเสีย/ทิ้ง' };
const COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
const RANGES = [
  ['TODAY', 'วันนี้', 'เทียบเมื่อวาน ณ เวลาเดียวกัน'],
  ['D7', '7 วัน', 'เทียบ 7 วันก่อนหน้า ณ เวลาเดียวกัน'],
  ['D30', '30 วัน', 'เทียบ 30 วันก่อนหน้า ณ เวลาเดียวกัน'],
  ['MONTH', 'เดือนนี้', 'เทียบช่วงเดียวกันก่อนหน้า'],
  ['LAST_MONTH', 'เดือนที่แล้ว', 'เทียบช่วงก่อนหน้าที่ยาวเท่ากัน'],
  ['Y12', '12 เดือน', 'เทียบ 12 เดือนก่อนหน้า'],
  ['CUSTOM', 'กำหนดเอง', 'เทียบช่วงก่อนหน้าที่ยาวเท่ากัน']
];
const EXPORTS = [['DAILY', 'สรุปยอดขายรายวัน'], ['BILLS', 'รายการบิล (1 แถว = 1 บิล)'], ['ITEMS', 'รายการสินค้า (1 แถว = 1 เมนู)'], ['STOCK', 'การเคลื่อนไหวสต็อก']];
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const DOW_TH = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'], HEAT_ROWS = ['จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส', 'อา'];

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const B = n => '฿' + Math.round(n).toLocaleString('en-US');
const B2 = n => '฿' + (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const N = n => Math.round(n).toLocaleString('en-US');

/* ---------- state ---------- */
const savedRange = localStorage.getItem(LS.range);
const st = {
  token: null, tokenExp: 0, email: '', demo: false,
  sheetId: localStorage.getItem(LS.sheet) || '', sheetName: localStorage.getItem(LS.sheetName) || '',
  orders: [], items: [], moves: [], stock: [], branches: [],
  loadedAt: 0, loading: false, error: '',
  tab: 'overview', range: RANGES.some(r => r[0] === savedRange) ? savedRange : 'TODAY', from: '', to: '',
  branch: localStorage.getItem(LS.branch) || 'all',
  q: '', page: 1, itemSort: ['net', -1], showVoided: false, sel: null, tableTrend: false, heatSel: null
};
let tokenClient = null, pendingAuth = null, refreshTimer = null, DS = null;

/* ---------- dates ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => { d = new Date(d); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const hm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const sod = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addD = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); };
const fromYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
function thDate(t, withYear) { const d = new Date(t); return d.getDate() + ' ' + TH_MONTHS[d.getMonth()] + (withYear ? ' ' + (d.getFullYear() + 543) : ''); }
const yearBack = x => { const d = new Date(x); d.setFullYear(d.getFullYear() - 1); return d.getTime(); };

/** ช่วงเวลา [from, to] เป็นมิลลิวินาที — เหมือน dashWindow ใน DashboardStats.kt */
function win(r, now) {
  now = now || Date.now();
  const t = sod(now), end = addD(t, 1) - 1, d = new Date(t);
  switch (r) {
    case 'Y12': d.setDate(1); d.setMonth(d.getMonth() - 11); return [d.getTime(), end];
    case 'LAST_MONTH': { d.setDate(1); const first = d.getTime(); d.setMonth(d.getMonth() - 1); return [d.getTime(), first - 1]; }
    case 'D7': return [addD(t, -6), end];
    case 'D30': return [addD(t, -29), end];
    case 'MONTH': d.setDate(1); return [d.getTime(), end];
    case 'CUSTOM': {
      let a = st.from || ymd(addD(t, -6)), b = st.to || ymd(t);
      if (a > b) [a, b] = [b, a];
      return [fromYmd(a), addD(fromYmd(b), 1) - 1];
    }
    default: return [t, end];
  }
}
/** ช่วงก่อนหน้าที่ใช้เทียบ — ตัดที่ "เวลาเดียวกัน" ของตอนนี้ */
function prevWin(r, f, t) {
  const now = Date.now();
  if (r === 'Y12') return [yearBack(f), yearBack(Math.min(now, t))];
  const len = t - f + 1;
  return [f - len, Math.min(now, t) - len];
}
function rangeLabel(f, t) {
  if (sod(f) === sod(t)) return thDate(f, true);
  return thDate(f, new Date(f).getFullYear() !== new Date(t).getFullYear()) + ' – ' + thDate(t, true);
}

/* ---------- parsing sheet values ---------- */
const num = v => { if (typeof v === 'number') return v; const n = parseFloat(String(v == null ? '' : v).replace(/[,฿\s]/g, '')); return isFinite(n) ? n : 0; };
const bool = v => v === true || /^(true|1|yes|y|ใช่)$/i.test(String(v).trim());
function parseDate(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * DAY)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) { let y = +m[1]; if (y > 2400) y -= 543; return y + '-' + pad(m[2]) + '-' + pad(m[3]); }
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; if (y > 2400) y -= 543; return y + '-' + pad(m[2]) + '-' + pad(m[1]); }
  const d = new Date(s); return isNaN(d) ? '' : ymd(d);
}
function tsOf(date, time, epoch) {
  const e = num(epoch);
  if (e > 1e12) return e;
  if (!date) return 0;
  const [h, mi, s] = String(time || '12:00:00').split(':').map(x => parseInt(x, 10) || 0);
  const d = new Date(fromYmd(date)); d.setHours(h, mi, s); return d.getTime();
}
function rowsToObjects(values) {
  if (!values || !values.length) return [];
  const head = values[0].map(h => String(h || '').trim().split(/\s|\(/)[0]);
  return values.slice(1).filter(r => r && r.some(c => c !== '' && c != null)).map(r => {
    const o = {}; head.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : r[i]; }); return o;
  });
}
const brNorm = v => String(v || '').trim().replace(/\s+/g, ' ').slice(0, 40) || 'สาขาหลัก';
function normalize(raw) {
  // Orders — upsert ด้วย key (deviceId-orderId) เก็บแถวที่ updatedAt ใหม่สุด
  const byKey = new Map();
  rowsToObjects(raw.orders).forEach((r, i) => {
    const date = parseDate(r.date), time = String(r.time || '').trim();
    const ts = tsOf(date, time, r.createdAt); if (!ts) return;
    const o = {
      key: String(r.key || 'row' + i), number: String(r.number || ''), device: String(r.device || ''), deviceName: String(r.deviceName || r.device || ''),
      ts, total: num(r.total), subtotal: num(r.subtotal), discount: num(r.discount), gp: num(r.gp),
      method: String(r.method || '').trim().toUpperCase(), channel: String(r.channel || '').trim().toUpperCase() || 'STORE',
      voided: bool(r.voided), itemsText: String(r.items || ''), staff: String(r.staff || '').trim(), branch: brNorm(r.branch),
      platformRef: String(r.platformRef || ''), updatedAt: num(r.updatedAt) || num(r.createdAt), items: []
    };
    const prev = byKey.get(o.key);
    if (!prev || o.updatedAt >= prev.updatedAt) byKey.set(o.key, o);
  });
  rowsToObjects(raw.items).forEach(r => {
    const o = byKey.get(String(r.orderKey || '')); if (!o) return;
    o.items.push({ name: String(r.name || '').trim() || '(ไม่มีชื่อ)', qty: num(r.qty), unitPrice: num(r.unitPrice),
      lineTotal: r.lineTotal === '' ? num(r.qty) * num(r.unitPrice) : num(r.lineTotal), unitCost: num(r.unitCost),
      options: String(r.options || ''), note: String(r.note || '') });
  });
  const orders = [...byKey.values()].sort((a, b) => b.ts - a.ts);

  const moves = rowsToObjects(raw.moves).map(r => {
    const date = parseDate(r.date);
    return { ts: tsOf(date, r.time, r.at), ingredient: String(r.ingredient || '').trim(), unit: String(r.unit || ''),
      delta: num(r.delta), kind: String(r.kind || '').toUpperCase(), ref: String(r.ref || ''), note: String(r.note || ''), staff: String(r.staff || ''),
      unitCost: num(r.unitCost), deviceName: String(r.deviceName || r.device || ''), branch: brNorm(r.branch) };
  }).filter(m => m.ts && m.ingredient);

  const stock = (raw.stock || []).slice(1).filter(r => r && r[1] && !/^#/.test(String(r[0])) && !/^#/.test(String(r[2])))
    .map(r => ({ branch: brNorm(r[0]), ingredient: String(r[1]), qty: r[2] }));

  const branches = [...new Set(orders.map(o => o.branch).concat(moves.map(m => m.branch)))].sort((a, b) => a.localeCompare(b, 'th'));
  return { orders, items: [], moves, stock, branches };
}

/* ---------- Google auth ---------- */
function loadSavedToken() {
  try {
    const t = JSON.parse(sessionStorage.getItem(LS.tok) || 'null');
    if (t && t.exp > Date.now() + 60e3) { st.token = t.token; st.tokenExp = t.exp; st.email = t.email || ''; return true; }
  } catch (e) { /* ignore */ }
  return false;
}
function saveToken() { sessionStorage.setItem(LS.tok, JSON.stringify({ token: st.token, exp: st.tokenExp, email: st.email })); }

function gsiReady() {
  return new Promise((res, rej) => {
    if (window.google && google.accounts && google.accounts.oauth2) return res();
    let n = 0; const iv = setInterval(() => {
      if (window.google && google.accounts && google.accounts.oauth2) { clearInterval(iv); res(); }
      else if (++n > 100) { clearInterval(iv); rej(new Error('โหลดระบบล็อกอินของ Google ไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่')); }
    }, 100);
  });
}
async function requestToken(prompt) {
  if (!CFG.clientId) throw new Error('ยังไม่ได้ตั้งค่า Google Client ID ในไฟล์ owner/config.js');
  await gsiReady();
  if (!tokenClient) {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CFG.clientId, scope: SCOPES,
      callback: r => {
        const p = pendingAuth; pendingAuth = null; if (!p) return;
        if (r.error) return p.rej(new Error(r.error === 'access_denied' ? 'ไม่ได้รับอนุญาตให้เข้าถึง' : 'เข้าสู่ระบบไม่สำเร็จ (' + r.error + ')'));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, 'https://www.googleapis.com/auth/drive.file'))
          return p.rej(new Error('ต้องอนุญาตสิทธิ์เข้าถึงไฟล์ของแอปใน Drive เพื่ออ่านยอดขาย'));
        st.token = r.access_token; st.tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
        p.res();
      },
      error_callback: e => { const p = pendingAuth; pendingAuth = null; if (p) p.rej(new Error(e && e.type === 'popup_closed' ? 'ปิดหน้าต่างล็อกอินก่อนเสร็จ' : 'เปิดหน้าต่างล็อกอินไม่ได้ (ตรวจสอบการบล็อกป๊อปอัป)')); }
    });
  }
  await new Promise((res, rej) => { pendingAuth = { res, rej }; tokenClient.requestAccessToken({ prompt: prompt, login_hint: st.email || undefined }); });
  if (!st.email) {
    try { const u = await api('https://www.googleapis.com/oauth2/v3/userinfo'); st.email = u.email || ''; } catch (e) { /* not critical */ }
  }
  saveToken();
}
async function api(url, retried) {
  if (!st.token || st.tokenExp < Date.now() + 30e3) await requestToken('');
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + st.token } });
  if (r.status === 401 && !retried) { st.token = null; await requestToken(''); return api(url, true); }
  if (!r.ok) {
    let msg = ''; try { msg = (await r.json()).error.message; } catch (e) { /* ignore */ }
    const err = new Error(r.status === 404 ? 'ไม่พบไฟล์ หรือบัญชีนี้ไม่มีสิทธิ์เปิดไฟล์นี้' : r.status === 403 ? 'ไม่มีสิทธิ์เข้าถึงไฟล์นี้' + (msg ? ' — ' + msg : '') : 'โหลดข้อมูลไม่สำเร็จ (' + r.status + ')' + (msg ? ' — ' + msg : ''));
    err.status = r.status; throw err;
  }
  return r.json();
}
function signOut() {
  if (st.token && window.google && google.accounts) try { google.accounts.oauth2.revoke(st.token, () => {}); } catch (e) { /* ignore */ }
  sessionStorage.removeItem(LS.tok); localStorage.removeItem(LS.sheet); localStorage.removeItem(LS.sheetName);
  Object.assign(st, { token: null, tokenExp: 0, email: '', demo: false, sheetId: '', sheetName: '', orders: [], items: [], moves: [], stock: [], branches: [], loadedAt: 0 });
  stopAuto(); show('login');
}

/* ---------- sheet discovery & loading ---------- */
async function listSheets() {
  const q = encodeURIComponent("mimeType='application/vnd.google-apps.spreadsheet' and trashed=false");
  const r = await api('https://www.googleapis.com/drive/v3/files?q=' + q + '&orderBy=modifiedTime desc&pageSize=50&fields=files(id,name,modifiedTime)');
  return r.files || [];
}
async function fetchSheet(id) {
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(id);
  const meta = await api(base + '?fields=properties.title,sheets.properties.title');
  const tabs = (meta.sheets || []).map(s => s.properties.title);
  if (!tabs.includes('Orders')) { const e = new Error('ไฟล์ "' + meta.properties.title + '" ไม่ใช่ไฟล์ยอดขายของ MJ POS (ไม่พบแท็บ Orders)'); e.notPos = true; throw e; }
  const want = ['Orders', 'Items', 'StockMoves', 'Stock'].filter(t => tabs.includes(t));
  const r = await api(base + '/values:batchGet?majorDimension=ROWS&' + want.map(t => 'ranges=' + encodeURIComponent("'" + t + "'!A:Z")).join('&'));
  const get = t => { const i = want.indexOf(t); return i < 0 ? [] : (r.valueRanges[i].values || []); };
  return { title: meta.properties.title, orders: get('Orders'), items: get('Items'), moves: get('StockMoves'), stock: get('Stock') };
}
async function loadData(quiet) {
  if (st.loading) return;
  st.loading = true; setStatus('load');
  if (!quiet) loading('กำลังโหลดยอดขาย…');
  try {
    const raw = st.demo ? demoData() : await fetchSheet(st.sheetId);
    Object.assign(st, normalize(raw));
    if (!st.demo) { st.sheetName = raw.title; localStorage.setItem(LS.sheetName, raw.title); }
    st.loadedAt = Date.now(); st.error = '';
    if (st.branch !== 'all' && !st.branches.includes(st.branch)) st.branch = 'all';
    show('app'); render(); setStatus(st.demo ? 'demo' : 'ok'); startAuto();
  } catch (e) {
    st.error = e.message; setStatus('err');
    if (!quiet || !st.loadedAt) {
      if (e.status === 404 || e.status === 403 || e.notPos) { localStorage.removeItem(LS.sheet); st.sheetId = ''; showPicker(e.message); }
      else if (st.loadedAt) { show('app'); render(); }
      else showPicker(e.message);
    }
  } finally { st.loading = false; loading(false); }
}
function startAuto() {
  stopAuto();
  refreshTimer = setInterval(() => { if (!document.hidden && !st.demo) loadData(true); }, REFRESH_MS);
}
function stopAuto() { if (refreshTimer) clearInterval(refreshTimer); refreshTimer = null; }

/* ---------- screens ---------- */
function show(which) {
  ['login', 'pick', 'app'].forEach(s => { $('s-' + s).hidden = s !== which; });
  $('top-r').hidden = which === 'login';
  $('acct-email').textContent = st.demo ? 'โหมดข้อมูลตัวอย่าง' : (st.email || 'บัญชี Google');
  $('btn-switch').hidden = st.demo;
  $('sub').textContent = which === 'app' ? (st.demo ? 'ข้อมูลตัวอย่าง' : (st.sheetName || 'สำหรับเจ้าของร้าน')) : 'สำหรับเจ้าของร้าน';
}
function loading(msg) { $('loading').hidden = !msg; if (msg) { $('loading-t').textContent = msg; ['login', 'pick', 'app'].forEach(s => { if (!st.loadedAt || s !== 'app') $('s-' + s).hidden = true; }); } }
function setStatus(s) {
  const el = $('status'); el.dataset.s = s;
  $('status-t').textContent = s === 'load' ? 'กำลังโหลด…' : s === 'demo' ? 'ข้อมูลตัวอย่าง' : s === 'err' ? 'เชื่อมต่อไม่ได้' : 'อัปเดต ' + agoText(st.loadedAt);
  el.title = s === 'err' ? st.error : '';
}
function agoText(t) {
  if (!t) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'เมื่อสักครู่';
  if (s < 3600) return Math.floor(s / 60) + ' นาทีที่แล้ว';
  return new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
}

async function showPicker(errMsg) {
  show('pick');
  const body = $('pick-body');
  body.innerHTML = '<div class="spin" style="margin:0 auto" aria-hidden="true"></div><p class="muted">กำลังค้นหาไฟล์ยอดขายใน Drive…</p>';
  let files = [], listErr = '';
  try { files = await listSheets(); } catch (e) { listErr = e.message; }
  let h = '';
  if (errMsg) h += '<p class="err">' + esc(errMsg) + '</p>';
  if (files.length) {
    h += '<p class="muted">พบไฟล์ที่แอป MJ POS สร้างไว้ เลือกไฟล์ของร้าน</p><div class="files">' +
      files.map(f => '<button type="button" class="file" data-act="pick" data-id="' + esc(f.id) + '"><b>' + esc(f.name) + '</b><small>แก้ไขล่าสุด ' + esc(new Date(f.modifiedTime).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })) + '</small></button>').join('') + '</div>';
  } else {
    h += '<p class="muted">' + (listErr ? esc(listErr) : 'ยังไม่พบไฟล์ยอดขายของแอปในบัญชี ' + esc(st.email || 'นี้') + ' — ตรวจว่าล็อกอินด้วยบัญชีเดียวกับเครื่อง POS และเครื่อง POS ส่งยอดขายขึ้นชีตของร้านแล้ว') + '</p>';
  }
  if (CFG.apiKey && CFG.appId) h += '<button type="button" class="btn" data-act="picker">เลือกไฟล์จาก Google Drive…</button>';
  h += '<details style="text-align:left"><summary class="muted" style="cursor:pointer;font-size:14px">ใส่ลิงก์ Google Sheet เอง</summary><div class="idrow" style="margin-top:8px"><input class="field" id="sheet-url" placeholder="https://docs.google.com/spreadsheets/d/…" autocomplete="off"><button type="button" class="btn" data-act="use-url">เปิด</button></div></details>';
  h += '<button type="button" class="btn link" data-act="signout">ใช้บัญชีอื่น</button>';
  body.innerHTML = h;
}
function useSheet(id) {
  st.sheetId = id; localStorage.setItem(LS.sheet, id); st.loadedAt = 0; loadData(false);
}
function openPicker() {
  const go = () => {
    const view = new google.picker.DocsView(google.picker.ViewId.SPREADSHEETS).setMode(google.picker.DocsViewMode.LIST);
    new google.picker.PickerBuilder().setAppId(CFG.appId).setDeveloperKey(CFG.apiKey).setOAuthToken(st.token)
      .addView(view).setLocale('th').setTitle('เลือกไฟล์ยอดขายของร้าน')
      .setCallback(d => { if (d.action === google.picker.Action.PICKED && d.docs && d.docs[0]) useSheet(d.docs[0].id); }).build().setVisible(true);
  };
  if (window.google && google.picker) return go();
  const s = document.createElement('script'); s.src = 'https://apis.google.com/js/api.js';
  s.onload = () => gapi.load('picker', go); document.head.appendChild(s);
}


/* ---------- aggregation (port จาก DashboardStats.kt) ---------- */
const inBranch = x => st.branch === 'all' || x.branch === st.branch;
const inWin = (x, a, b) => x.ts >= a && x.ts <= b;
const sum = (l, fn) => l.reduce((a, x) => a + fn(x), 0);
const chg = (a, b) => b > 0 ? (a - b) / b * 100 : null;
const mLabel = k => METHODS[k] || (k ? k.charAt(0) + k.slice(1).toLowerCase() : 'ไม่ระบุ');
const cLabel = k => CHANNELS[k] || (k ? k.charAt(0) + k.slice(1).toLowerCase() : 'ไม่ระบุ');

/** รายการสินค้าในบิลที่ใช้ได้ — ยอดต่อรายการเฉลี่ยส่วนลดของบิลแล้ว (เหมือนแอป) */
function lineItems(valid) {
  const out = [];
  valid.forEach(o => {
    const k = o.subtotal > 0 ? o.total / o.subtotal : 1;
    o.items.forEach(i => out.push({ ...i, order: o, net: i.unitPrice * i.qty * k, cost: (i.unitCost || 0) * i.qty }));
  });
  return out;
}
function rankItems(items, key) {
  const m = new Map();
  items.forEach(i => {
    const n = key(i), r = m.get(n) || { name: n, value: 0, qty: 0, cost: 0, known: true, bills: new Set() };
    r.value += i.net; r.qty += i.qty; r.cost += i.cost; if (!(i.unitCost > 0)) r.known = false; r.bills.add(i.order.key);
    m.set(n, r);
  });
  return [...m.values()].map(r => ({ ...r, bills: r.bills.size })).sort((a, b) => b.value - a.value);
}
function by(list, key, lab) {
  const m = new Map();
  list.forEach(o => { const k = key(o); if (k == null || k === '') return; const r = m.get(k) || { name: lab ? lab(k) : k, k, value: 0, qty: 0 }; r.value += o.total; r.qty++; m.set(k, r); });
  return [...m.values()].sort((a, b) => b.value - a.value);
}

function dashStats() {
  const r = st.range, now = Date.now(), [f, t] = win(r, now), len = t - f + 1, [pf, pt] = prevWin(r, f, t);
  const src = st.orders.filter(inBranch);
  const all = src.filter(o => inWin(o, f, t)), valid = all.filter(o => !o.voided);
  const prev = src.filter(o => inWin(o, pf, pt) && !o.voided);
  const total = sum(valid, o => o.total), prevTotal = sum(prev, o => o.total), hasPrev = prev.length > 0;
  const hr = o => new Date(o.ts).getHours();

  // กราฟแนวโน้ม: รายชั่วโมง (วันนี้) / รายเดือน (12 เดือน) / รายวัน
  const byH = {}, pbyH = {};
  valid.forEach(o => (byH[hr(o)] = byH[hr(o)] || []).push(o)); prev.forEach(o => (pbyH[hr(o)] = pbyH[hr(o)] || []).push(o));
  const hk = Object.keys(byH).map(Number), h0 = Math.min(7, ...hk), h1 = Math.max(20, ...hk);
  let trend = [], mode = 'hour';
  const span = Math.round((sod(t) - sod(f)) / DAY) + 1;
  if (r === 'TODAY' || (r === 'CUSTOM' && span === 1)) {
    for (let h = h0; h <= h1; h++) { const l = byH[h] || []; trend.push({ label: pad(h), detail: pad(h) + ':00–' + pad(h) + ':59', value: sum(l, o => o.total), bills: l.length, prev: hasPrev ? sum(pbyH[h] || [], o => o.total) : null }); }
  } else if (r === 'Y12' || span > 92) {
    mode = 'month';
    const mk = x => { const d = new Date(x); return d.getFullYear() * 12 + d.getMonth(); };
    const s0 = mk(f), s1 = mk(t), back = r === 'Y12' ? 12 : null;
    for (let key = s0; key <= s1; key++) {
      const l = valid.filter(o => mk(o.ts) === key);
      const pl = back ? prev.filter(o => mk(o.ts) + back === key) : [];
      trend.push({ label: TH_MONTHS[key % 12], detail: TH_MONTHS[key % 12] + ' ' + (Math.floor(key / 12) + 543) % 100, value: sum(l, o => o.total), bills: l.length, prev: back && hasPrev ? sum(pl, o => o.total) : null });
    }
  } else {
    mode = 'day';
    const dayMap = new Map(), pMap = new Map();
    valid.forEach(o => { const k = sod(o.ts), x = dayMap.get(k) || [0, 0]; x[0] += o.total; x[1]++; dayMap.set(k, x); });
    prev.forEach(o => { const k = sod(o.ts + len); pMap.set(k, (pMap.get(k) || 0) + o.total); });
    for (let d = sod(f); d <= t; d = addD(d, 1)) {
      const x = new Date(d), v = dayMap.get(d) || [0, 0];
      trend.push({ label: String(x.getDate()), detail: DOW_TH[x.getDay()] + ' ' + x.getDate() + '/' + (x.getMonth() + 1), value: v[0], bills: v[1], prev: hasPrev ? (pMap.get(d) || 0) : null });
    }
  }
  let heat = null;
  if (mode !== 'hour') {
    heat = { h0, h1, cells: HEAT_ROWS.map(() => Array(h1 - h0 + 1).fill(0)) };
    valid.forEach(o => { const d = new Date(o.ts), row = (d.getDay() + 6) % 7, col = d.getHours() - h0; if (col >= 0 && col <= h1 - h0) heat.cells[row][col] += o.total; });
  }
  const items = lineItems(valid);
  const gp = sum(valid, o => o.gp), cost = sum(items, i => i.cost), known = sum(items.filter(i => i.unitCost > 0), i => i.net), itemSales = sum(items, i => i.net);
  const coverage = itemSales > 0 ? known / itemSales : 0, net = total - gp, gross = coverage > 0 ? net - cost : null;
  const opts = (() => { const m = {}; items.forEach(i => String(i.options || '').split(', ').map(x => x.replace(/ \+[0-9.]+$/, '').trim()).filter(Boolean).forEach(o => { m[o] = (m[o] || 0) + i.qty; })); return Object.entries(m).map(([name, q]) => ({ name, value: q, qty: q })).sort((a, b) => b.qty - a.qty); })();
  return {
    f, t, total, bills: valid.length, avg: valid.length ? total / valid.length : 0, items: sum(items, i => i.qty), hasItems: items.length > 0,
    discount: sum(valid, o => o.discount), voided: all.length - valid.length, voidAmt: sum(all.filter(o => o.voided), o => o.total),
    methods: by(valid, o => o.method || 'CASH', mLabel), gp, net, cost, coverage, gross, margin: gross != null && net > 0 ? gross / net * 100 : null,
    first: valid.length ? Math.min(...valid.map(o => o.ts)) : 0, last: valid.length ? Math.max(...valid.map(o => o.ts)) : 0,
    totalChange: chg(total, prevTotal), billsChange: chg(valid.length, prev.length), avgChange: prev.length && valid.length ? chg(total / valid.length, prevTotal / prev.length) : null,
    hasPrev, trend, mode, heat, top: rankItems(items, i => i.name), opts,
    channels: by(valid, o => o.channel, cLabel), byStaff: by(valid, o => o.staff || null), byDevice: by(valid, o => o.deviceName || '-'),
    byBranch: st.branch === 'all' ? by(valid, o => o.branch) : []
  };
}

/* ---------- render helpers ---------- */
const deltaHTML = (p, cmp) => p == null ? (cmp ? '<span class="cmp">ยังไม่มีข้อมูลช่วงก่อนหน้า</span>' : '')
  : '<span class="delta ' + (p >= 0 ? 'up' : 'down') + '">' + (p >= 0 ? '▲ +' : '▼ ') + p.toFixed(1) + '%</span>' + (cmp ? ' <span class="cmp">' + cmp + '</span>' : '');
function rankedHTML(list, limit, asCount, unit) {
  if (!list.length) return '<p class="muted" style="margin:0">ยังไม่มีข้อมูล</p>';
  let rows = list.slice(0, limit); const rest = list.slice(limit);
  const max = Math.max(1, ...rows.map(x => x.value));
  if (rest.length) rows = rows.concat([{ name: 'อื่นๆ (' + rest.length + ' รายการ)', value: sum(rest, x => x.value), qty: sum(rest, x => x.qty), other: true }]);
  return '<ol class="rank">' + rows.map((x, i) => '<li><span class="rk">' + (x.other ? '' : i + 1) + '</span><span class="nm" title="' + esc(x.name) + '">' + esc(x.name) + '</span><span class="v">' +
    (asCount ? N(x.qty) + ' แก้ว' : '<small>' + N(x.qty) + ' ' + (unit || 'ชิ้น') + '</small> ' + B(x.value)) + '</span>' +
    (x.other ? '' : '<span class="tr"><i style="width:' + Math.max(1, x.value / max * 100) + '%"></i></span>') + '</li>').join('') + '</ol>';
}
function splitHTML(list, total) {
  if (!(total > 0)) return '<p class="muted" style="margin:0">ยังไม่มีข้อมูล</p>';
  const col = (x, i) => MCOLOR[x.k] || COLORS[(i + 1) % COLORS.length];
  return '<div class="stk tall" role="img" aria-label="' + esc(list.map(x => x.name + ' ' + Math.round(x.value / total * 100) + '%').join(', ')) + '">' +
    list.map((x, i) => '<i style="flex:' + x.value + ';background:' + col(x, i) + '" data-tip="' + esc(x.name + ' · ' + B(x.value)) + '">' + (x.value / total >= .12 ? Math.round(x.value / total * 100) + '%' : '') + '</i>').join('') + '</div>' +
    '<ul class="legend">' + list.map((x, i) => '<li><span class="sw" style="background:' + col(x, i) + '"></span>' + esc(x.name) + '<span class="v">' + B(x.value) + ' · ' + Math.round(x.value / total * 100) + '%</span></li>').join('') + '</ul>';
}
function heatHTML(h) {
  const max = Math.max(1, ...h.cells.flat()), cols = h.h1 - h.h0 + 1;
  if (!st.heatSel) { let best = [0, 0]; h.cells.forEach((r, ri) => r.forEach((v, ci) => { if (v > h.cells[best[0]][best[1]]) best = [ri, ci]; })); st.heatSel = best; }
  const [sr, sc] = st.heatSel, v = (h.cells[sr] || [])[sc] || 0;
  const shade = x => x <= 0 ? 'var(--surface2)' : 'color-mix(in srgb, var(--accent) ' + Math.round((Math.min(5, Math.max(1, Math.ceil(x / max * 5))) - 1) / 4 * 85 + 12) + '%, var(--surface2))';
  return '<div class="readout"><span class="d">' + HEAT_ROWS[sr] + ' ' + pad(h.h0 + sc) + ':00</span><b>' + B(v) + '</b></div>' +
    '<div class="heat" style="grid-template-columns:24px repeat(' + cols + ',1fr)">' + h.cells.map((row, ri) => '<span>' + HEAT_ROWS[ri] + '</span>' + row.map((x, ci) =>
      '<button type="button" class="' + (ri === sr && ci === sc ? 'sel' : '') + '" style="background:' + shade(x) + '" data-heat="' + ri + ',' + ci + '" aria-label="' + HEAT_ROWS[ri] + ' ' + (h.h0 + ci) + ':00 ' + B(x) + '"></button>').join('')).join('') +
    '<span></span>' + Array.from({ length: cols }, (_, c) => '<span>' + (c % 3 === 0 ? h.h0 + c : '') + '</span>').join('') + '</div>' +
    '<div class="heatleg">น้อย ' + [1, 2, 3, 4, 5].map(k => '<i style="background:' + shade(max * k / 5) + '"></i>').join('') + ' มาก</div>';
}

/* ---------- column chart (เหมือน drawColumns ในแอป) ---------- */
function niceMax(v) { if (v <= 0) return 100; const m = Math.pow(10, Math.floor(Math.log10(v))), n = v / m; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * m; }
const compact = v => v >= 10000 ? Math.round(v / 1000) + 'K' : Math.round(v).toLocaleString('en-US');
function drawTrend() {
  const host = $('ch-trend'); if (!host || !DS) return;
  const bk = DS.trend, W = host.clientWidth || 320, H = 220, axisW = 44, bottom = H - 22, top = 8, plotH = bottom - top, n = bk.length, hasPrev = bk.some(b => b.prev != null);
  const max = niceMax(Math.max(...bk.map(b => Math.max(b.value, b.prev || 0)))), slot = (W - axisW) / n, bw = Math.max(1, Math.min(22, slot * .62));
  const every = Math.max(1, Math.ceil(n / Math.max(4, Math.floor((W - axisW) / 34))));
  if (st.sel == null || st.sel >= n) st.sel = bk.reduce((bi, b, i) => b.value > bk[bi].value ? i : bi, 0);
  const sel = st.sel;
  let svg = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="กราฟยอดขาย">';
  for (let k = 0; k <= 2; k++) { const y = bottom - plotH * k / 2; svg += '<line x1="' + axisW + '" x2="' + W + '" y1="' + y + '" y2="' + y + '" class="' + (k ? 'gl' : 'ax') + '"/><text x="' + (axisW - 6) + '" y="' + (y + 3) + '" text-anchor="end">' + compact(max * k / 2) + '</text>'; }
  bk.forEach((b, i) => {
    if (b.value <= 0) return; const h = b.value / max * plotH, x = axisW + slot * i + (slot - bw) / 2, r = Math.min(4, bw / 2, h), y = bottom - h;
    svg += '<path d="M' + x + ',' + bottom + ' V' + (y + r) + ' Q' + x + ',' + y + ' ' + (x + r) + ',' + y + ' H' + (x + bw - r) + ' Q' + (x + bw) + ',' + y + ' ' + (x + bw) + ',' + (y + r) + ' V' + bottom + ' Z" class="bar' + (i === sel ? ' on' : '') + '"/>';
  });
  if (hasPrev) svg += '<polyline class="prev" points="' + bk.map((b, i) => b.prev == null ? '' : (axisW + slot * i + slot / 2) + ',' + (bottom - b.prev / max * plotH)).filter(Boolean).join(' ') + '"/>';
  bk.forEach((b, i) => { if (i % every && i !== sel) return; svg += '<text x="' + (axisW + slot * i + slot / 2) + '" y="' + (bottom + 15) + '" text-anchor="middle"' + (i === sel ? ' class="on"' : '') + '>' + esc(b.label) + '</text>'; });
  bk.forEach((b, i) => { svg += '<rect class="hit" x="' + (axisW + slot * i) + '" y="0" width="' + slot + '" height="' + H + '" tabindex="0" data-i="' + i + '"><title>' + esc(b.detail + ': ' + B(b.value) + ' (' + b.bills + ' บิล)' + (b.prev != null ? ' · ก่อนหน้า ' + B(b.prev) : '')) + '</title></rect>'; });
  host.innerHTML = svg + '</svg>';
  const b = bk[sel];
  $('ro-trend').innerHTML = '<span class="d">' + esc(b.detail) + '</span><b>' + B(b.value) + '</b><span class="cmp">' + b.bills + ' บิล' + (b.prev != null ? ' · ก่อนหน้า ' + B(b.prev) : '') + '</span>';
}
function selectBar(el) { const i = +el.dataset.i; if (st.sel === i) return; st.sel = i; const focused = document.activeElement === el; drawTrend(); if (focused) { const a = document.querySelector('#ch-trend .hit[data-i="' + i + '"]'); if (a) a.focus(); } }

/* ---------- views ---------- */
function render() {
  renderFilters();
  const v = $('view');
  // แท็บแก้เมนู / บันทึกยอด (manage.js)
  const ext = window.MJ && window.MJ.views && window.MJ.views[st.tab];
  document.querySelector('#s-app .filters').hidden = !!ext;
  if (ext) { ext(v); v.insertAdjacentHTML('beforeend', demoBar()); return; }
  if (!st.orders.length) {
    v.innerHTML = '<div class="empty">ยังไม่มียอดขายในไฟล์นี้<br><small>ยอดจะขึ้นเมื่อเครื่อง POS ส่งข้อมูลขึ้น Google Sheets ของร้าน</small></div>' + demoBar();
    return;
  }
  const [a, b] = win(st.range);
  ({ overview: vOverview, items: vItems, orders: vOrders, stock: vStock })[st.tab](v, a, b);
  v.insertAdjacentHTML('beforeend', demoBar());
  if (st.tab === 'overview') drawTrend();
}
function demoBar() {
  return st.demo ? '<div class="demo-bar">กำลังดูข้อมูลตัวอย่าง ตัวเลขทั้งหมดสมมุติขึ้น <button type="button" class="btn sm primary" data-act="signout">เข้าสู่ระบบเพื่อดูยอดจริง</button></div>' : '';
}
function renderFilters() {
  $('ranges').innerHTML = RANGES.map(([k, l]) => '<button type="button" data-range="' + k + '" aria-pressed="' + (st.range === k) + '">' + l + '</button>').join('');
  $('custom').hidden = st.range !== 'CUSTOM';
  const [a, b] = win(st.range); $('d-from').value = ymd(a); $('d-to').value = ymd(b); $('d-to').max = ymd(Date.now()); $('d-from').max = ymd(Date.now());
  const bs = $('branch');
  bs.innerHTML = '<option value="all">ทุกสาขา</option>' + st.branches.map(x => '<option value="' + esc(x) + '"' + (st.branch === x ? ' selected' : '') + '>' + esc(x) + '</option>').join('');
  bs.value = st.branch; bs.parentElement.hidden = st.branches.length < 2;
  document.querySelectorAll('#tabs [data-tab]').forEach(x => { if (x.dataset.tab === st.tab) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
}
function kpi(label, value, extra, main) {
  return '<div class="kpi' + (main ? ' main' : '') + '"><span class="l">' + label + '</span><span class="v">' + value + '</span>' + (extra || '') + '</div>';
}

function vOverview(v) {
  DS = dashStats(); const s = DS, R = RANGES.find(x => x[0] === st.range);
  let h = '<div class="dsub"><span>' + esc(rangeLabel(s.f, Math.min(s.t, Date.now()))) + (st.branch !== 'all' ? ' · ' + esc(st.branch) : '') +
    (s.bills && st.range === 'TODAY' ? ' · บิลแรก ' + hm(s.first) + ' · ล่าสุด ' + hm(s.last) : '') + '</span>' +
    '<button type="button" class="btn sm" data-act="export-open">⬇ ส่งออก</button></div>';
  h += '<div class="kpis">' +
    kpi('ยอดขายสุทธิ · ' + R[1] + ' · ' + esc(st.branch === 'all' ? 'ทั้งร้าน' : st.branch), B2(s.total), '<div>' + deltaHTML(s.totalChange, R[2]) + '</div>', true) +
    kpi('กำไรขั้นต้น', s.gross != null ? B(s.gross) : '—', '<small>' + (s.gross == null ? 'ตั้งสูตรและต้นทุนวัตถุดิบในเครื่อง POS เพื่อดูกำไร' : 'มาร์จิ้น ' + Math.round(s.margin || 0) + '%' + (s.coverage < .98 ? ' · มีต้นทุน ' + Math.round(s.coverage * 100) + '% ของยอด' : '')) + '</small>') +
    kpi('จำนวนบิล', N(s.bills), deltaHTML(s.billsChange)) +
    kpi('เฉลี่ยต่อบิล', B(s.avg), deltaHTML(s.avgChange)) +
    kpi('แก้ว / ชิ้น', N(s.items), '<small>' + (s.bills && s.hasItems ? 'เฉลี่ย ' + (s.items / s.bills).toFixed(1) + ' ต่อบิล' : '') + '</small>') +
    kpi('ส่วนลดรวม', B(s.discount)) +
    kpi('บิลยกเลิก', N(s.voided), s.voided ? '<small>' + B(s.voidAmt) + '</small>' : '') +
    '</div>';
  if (!s.bills) { v.innerHTML = h + '<section class="panel"><h3>ยังไม่มียอดขาย</h3><p class="muted" style="margin:0">ยังไม่มีบิลในช่วง ' + R[1] + (st.branch !== 'all' ? ' ของ' + esc(st.branch) : '') + '</p></section>'; return; }

  const title = s.mode === 'hour' ? 'ยอดขายรายชั่วโมง' : s.mode === 'month' ? 'ยอดขายรายเดือน' : 'ยอดขายรายวัน';
  h += '<section class="panel wide"><div class="ph"><h3>' + title + '</h3>' + (s.trend.some(b => b.prev != null) ? '<span class="leg2"><i class="lb"></i>ช่วงนี้ <i class="lp"></i>ช่วงก่อนหน้า</span>' : '') + '</div>' +
    '<div class="readout" id="ro-trend"></div><div id="ch-trend" class="chart"></div>' +
    '<button type="button" class="btn link" style="align-self:flex-start;padding:0" data-act="trend-table">' + (st.tableTrend ? 'ซ่อนตาราง' : 'ดูเป็นตาราง') + '</button>' +
    (st.tableTrend ? '<div class="tbl"><table><thead><tr><th>ช่วง</th><th class="r">บิล</th><th class="r">ยอดขาย</th>' + (s.hasPrev ? '<th class="r">ก่อนหน้า</th>' : '') + '</tr></thead><tbody>' +
      s.trend.filter(b => b.value > 0 || b.bills > 0 || (b.prev || 0) > 0).map(b => '<tr><td>' + esc(b.detail) + '</td><td class="r num">' + b.bills + '</td><td class="r num">' + B2(b.value) + '</td>' + (b.prev != null ? '<td class="r num muted">' + B2(b.prev) + '</td>' : '') + '</tr>').join('') + '</tbody></table></div>' : '') +
    '</section><div class="grid">';
  const cards = [];
  if (s.heat) cards.push('<section class="panel"><div class="ph"><h3>ช่วงเวลาขายดี (วัน × ชั่วโมง)</h3></div>' + heatHTML(s.heat) + '</section>');
  cards.push('<section class="panel"><div class="ph"><h3>การชำระเงิน</h3></div>' + splitHTML(s.methods, s.total) +
    (s.gp ? '<p class="muted" style="margin:0;font-size:13px">หัก GP แพลตฟอร์ม −' + B(s.gp) + ' · ร้านได้สุทธิ ' + B2(s.net) + '</p>' : '') + '</section>');
  if (s.top.length) {
    const anyCost = s.top.some(i => i.known);
    const rows = s.top.slice(0, 10), mx = Math.max(1, ...rows.map(r => r.value));
    cards.push('<section class="panel"><div class="ph"><h3>สินค้าขายดี</h3><button type="button" class="btn sm ghost" data-tab="items">ดูทั้งหมด ' + s.top.length + ' เมนู →</button></div>' +
      '<ol class="rank">' + rows.map((r, i) => '<li><span class="rk">' + (i + 1) + '</span><span class="nm" title="' + esc(r.name) + '">' + esc(r.name) + '</span><span class="v"><small>' + N(r.qty) + ' ชิ้น</small> ' + B(r.value) +
        (anyCost ? ' <small>' + (r.known && r.value > 0 ? Math.round((r.value - r.cost) / r.value * 100) + '%' : '—') + '</small>' : '') + '</span><span class="tr"><i style="width:' + Math.max(1, r.value / mx * 100) + '%"></i></span></li>').join('') + '</ol></section>');
  }
  if (s.byBranch.length > 1) cards.push('<section class="panel"><div class="ph"><h3>ยอดตามสาขา</h3></div>' + rankedHTML(s.byBranch, 10, false, 'บิล') + '</section>');
  if (s.byDevice.length > 1) cards.push('<section class="panel"><div class="ph"><h3>ยอดตามเครื่อง</h3></div>' + rankedHTML(s.byDevice, 6, false, 'บิล') + '</section>');
  if (s.channels.length > 1) cards.push('<section class="panel"><div class="ph"><h3>ช่องทางขาย</h3></div>' + rankedHTML(s.channels, 5, false, 'บิล') + '</section>');
  if (s.byStaff.length) cards.push('<section class="panel"><div class="ph"><h3>ยอดตามพนักงาน</h3></div>' + rankedHTML(s.byStaff, 8, false, 'บิล') + '</section>');
  if (s.opts.length) cards.push('<section class="panel"><div class="ph"><h3>ตัวเลือกยอดนิยม</h3></div><p class="muted" style="margin:0;font-size:13px">จำนวนแก้วที่เลือก — ใช้ปรับสูตรและสั่งของ</p>' + rankedHTML(s.opts, 10, true) + '</section>');
  v.innerHTML = h + cards.join('') + '</div>';
}

function vItems(v, a, b) {
  const valid = st.orders.filter(o => inBranch(o) && inWin(o, a, b) && !o.voided);
  const rows = rankItems(lineItems(valid), i => i.name).map(r => ({ ...r, avg: r.qty ? r.value / r.qty : 0, margin: r.known ? r.value - r.cost : null }));
  const [k, dir] = st.itemSort;
  const val = (x, key) => key === 'net' ? x.value : x[key];
  rows.sort((x, y) => (k === 'name' ? x.name.localeCompare(y.name, 'th') : ((val(x, k) == null ? -1e15 : val(x, k)) - (val(y, k) == null ? -1e15 : val(y, k)))) * dir);
  const totRev = sum(rows, r => r.value), totQty = sum(rows, r => r.qty), hasCost = rows.some(r => r.known);
  const th = (key, label, r) => '<th' + (r ? ' class="r"' : '') + (k === key ? ' aria-sort="' + (dir > 0 ? 'ascending' : 'descending') + '"' : '') + '><button type="button" data-sort="' + key + '">' + label + (k === key ? (dir > 0 ? ' ▲' : ' ▼') : '') + '</button></th>';
  let h = '<div class="toolbar"><span class="muted" style="font-size:14px">' + esc(rangeLabel(a, Math.min(b, Date.now()))) + ' · ' + rows.length + ' เมนู · ' + N(totQty) + ' ชิ้น · ' + B(totRev) + '</span><button type="button" class="btn sm sp" data-csv="ITEMS">⬇ รายการสินค้า CSV</button></div>';
  if (!rows.length) { v.innerHTML = h + '<div class="empty">ไม่มีรายการขายในช่วงนี้</div>'; return; }
  h += '<div class="tbl"><table><thead><tr><th>#</th>' + th('name', 'เมนู') + th('qty', 'จำนวน', 1) + th('net', 'ยอดขาย', 1) + '<th class="r">สัดส่วน</th>' + th('avg', 'เฉลี่ย/ชิ้น', 1) + th('bills', 'จำนวนบิล', 1) +
    (hasCost ? th('cost', 'ต้นทุน', 1) + th('margin', 'กำไรขั้นต้น', 1) : '') + '</tr></thead><tbody>' +
    rows.map((r, i) => '<tr><td class="muted num">' + (i + 1) + '</td><td>' + esc(r.name) + '</td><td class="r num">' + N(r.qty) + '</td><td class="r num">' + B(r.value) + '</td><td class="r num muted">' + (totRev ? (r.value / totRev * 100).toFixed(1) + '%' : '–') + '</td><td class="r num">' + B2(r.avg) + '</td><td class="r num">' + N(r.bills) + '</td>' +
      (hasCost ? '<td class="r num">' + (r.known ? B(r.cost) : '–') + '</td><td class="r num">' + (r.margin != null ? B(r.margin) + ' <small class="muted">' + Math.round(r.margin / (r.value || 1) * 100) + '%</small>' : '–') + '</td>' : '') + '</tr>').join('') +
    '</tbody></table></div><p class="note">ยอดขายต่อเมนูเฉลี่ยส่วนลดท้ายบิลแล้ว (เหมือนแอป POS)' + (hasCost ? '' : ' · ตั้งสูตรและต้นทุนวัตถุดิบในเครื่อง POS เพื่อดูกำไรต่อเมนู') + '</p>';
  v.innerHTML = h;
}

function vOrders(v, a, b) {
  const q = st.q.trim().toLowerCase();
  let list = st.orders.filter(o => inBranch(o) && inWin(o, a, b));
  if (!st.showVoided) list = list.filter(o => !o.voided);
  if (q) list = list.filter(o => (o.number + ' ' + o.itemsText + ' ' + o.staff + ' ' + mLabel(o.method) + ' ' + o.platformRef + ' ' + o.deviceName).toLowerCase().includes(q));
  const per = 100, pages = Math.max(1, Math.ceil(list.length / per));
  if (st.page > pages) st.page = pages;
  const shown = list.slice((st.page - 1) * per, st.page * per);
  const tot = sum(list.filter(o => !o.voided), o => o.total);
  const multiBr = st.branch === 'all' && st.branches.length > 1;
  let h = '<div class="toolbar"><input type="search" class="field" id="q" placeholder="ค้นหาเลขบิล เมนู พนักงาน หรือเลขออร์เดอร์" value="' + esc(st.q) + '" autocomplete="off">' +
    '<label class="muted" style="font-size:14px;display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="show-void"' + (st.showVoided ? ' checked' : '') + '> แสดงบิลยกเลิก</label>' +
    '<button type="button" class="btn sm sp" data-csv="BILLS">⬇ รายการบิล CSV</button></div>' +
    '<p class="muted" style="font-size:14px;margin:0 0 10px">' + esc(rangeLabel(a, Math.min(b, Date.now()))) + ' · ' + N(list.length) + ' บิล · ' + B2(tot) + '</p>';
  if (!list.length) { v.innerHTML = h + '<div class="empty">ไม่พบบิล</div>'; return; }
  h += '<div class="tbl"><table><thead><tr><th>เลขที่บิล</th><th>วันเวลา</th><th>รายการ</th><th class="r">ยอด</th><th>ชำระ</th>' + (multiBr ? '<th>สาขา</th>' : '') + '<th>เครื่อง / พนักงาน</th><th>สถานะ</th></tr></thead><tbody>' +
    shown.map(o => '<tr' + (o.voided ? ' class="void"' : '') + '><td class="num">' + esc(o.number) + '</td><td class="num">' + esc(thDate(o.ts)) + ' ' + hm(o.ts) + '</td><td class="items-cell">' + esc(o.itemsText) + '</td><td class="r num">' + B2(o.total) +
      (o.discount ? '<br><small class="muted">ลด ' + B2(o.discount) + '</small>' : '') + (o.gp ? '<br><small class="muted">GP ' + B2(o.gp) + '</small>' : '') + '</td><td>' + esc(mLabel(o.method)) + (o.channel !== 'STORE' ? '<br><small class="muted">' + esc(cLabel(o.channel)) + (o.platformRef ? ' #' + esc(o.platformRef) : '') + '</small>' : '') + '</td>' +
      (multiBr ? '<td>' + esc(o.branch) + '</td>' : '') + '<td>' + esc(o.deviceName) + (o.staff ? '<br><small class="muted">' + esc(o.staff) + '</small>' : '') + '</td><td class="st">' + (o.voided ? '<span class="pill bad">ยกเลิก</span>' : '<span class="pill good">ปกติ</span>') + '</td></tr>').join('') +
    '</tbody></table></div>';
  if (pages > 1) h += '<div class="toolbar" style="margin-top:12px;justify-content:center"><button type="button" class="btn sm" data-page="' + (st.page - 1) + '"' + (st.page <= 1 ? ' disabled' : '') + '>‹ ก่อนหน้า</button><span class="muted" style="font-size:14px">หน้า ' + st.page + ' / ' + pages + '</span><button type="button" class="btn sm" data-page="' + (st.page + 1) + '"' + (st.page >= pages ? ' disabled' : '') + '>ถัดไป ›</button></div>';
  v.innerHTML = h;
}

const fmtQ = n => (Math.round(n * 100) / 100).toLocaleString('en-US');
function vStock(v, a, b) {
  const mv = st.moves.filter(m => inWin(m, a, b) && inBranch(m));
  const m = new Map();
  mv.forEach(x => {
    const k = x.ingredient + '|' + x.unit, r = m.get(k) || { name: x.ingredient, unit: x.unit, recv: 0, used: 0, waste: 0, adj: 0, cost: 0 };
    if (x.kind === 'RECEIVE') r.recv += x.delta; else if (x.kind === 'WASTE') r.waste += -x.delta; else if (x.kind === 'COUNT') r.adj += x.delta; else r.used += -x.delta;
    if (x.delta < 0) r.cost += -x.delta * x.unitCost;
    m.set(k, r);
  });
  const rows = [...m.values()].sort((x, y) => y.used - x.used);
  const stock = st.stock.filter(inBranch), multi = st.branch === 'all' && st.branches.length > 1;
  let h = '<div class="toolbar"><span class="muted" style="font-size:14px">' + esc(rangeLabel(a, Math.min(b, Date.now()))) + '</span><button type="button" class="btn sm sp" data-csv="STOCK">⬇ การเคลื่อนไหวสต็อก CSV</button></div>';
  if (stock.length) {
    h += '<section class="panel" style="margin-bottom:12px"><div class="ph"><h3>สต็อกคงเหลือ</h3><span class="sub">จากแท็บ Stock ในชีตของร้าน</span></div><div class="tbl"><table><thead><tr><th>วัตถุดิบ</th>' + (multi ? '<th>สาขา</th>' : '') + '<th class="r">คงเหลือ</th></tr></thead><tbody>' +
      stock.map(s => '<tr><td>' + esc(s.ingredient) + '</td>' + (multi ? '<td>' + esc(s.branch) + '</td>' : '') + '<td class="r num">' + esc(s.qty) + '</td></tr>').join('') + '</tbody></table></div></section>';
  }
  h += '<section class="panel"><div class="ph"><h3>การเคลื่อนไหวสต็อก</h3></div>';
  if (!rows.length) h += '<p class="muted" style="margin:0">ไม่มีการรับเข้าหรือตัดสต็อกในช่วงนี้ — การตัดสต็อกเกิดเมื่อเมนูมีสูตรวัตถุดิบในเครื่อง POS</p>';
  else h += '<div class="tbl"><table><thead><tr><th>วัตถุดิบ</th><th class="r">รับเข้า</th><th class="r">ใช้ขาย</th><th class="r">ของเสีย</th><th class="r">ปรับจากนับ</th><th class="r">มูลค่าที่ใช้</th></tr></thead><tbody>' +
    rows.map(r => '<tr><td>' + esc(r.name) + ' <small class="muted">' + esc(r.unit) + '</small></td><td class="r num">' + fmtQ(r.recv) + '</td><td class="r num">' + fmtQ(r.used) + '</td><td class="r num">' + fmtQ(r.waste) + '</td><td class="r num">' + fmtQ(r.adj) + '</td><td class="r num">' + (r.cost ? B(r.cost) : '–') + '</td></tr>').join('') + '</tbody></table></div>';
  v.innerHTML = h + '</section>';
}

/* ---------- ไฟล์ส่งบัญชี (CSV — เหมือน Exporter.kt) ---------- */
function csvOf(kind) {
  const [f, t] = win(st.range), os = st.orders.filter(o => inBranch(o) && inWin(o, f, t)).sort((a, b) => a.ts - b.ts);
  const d = ymd, n = v => (+v || 0).toFixed(2), multi = st.branches.length > 1;
  const pm = m => m === 'CASH' ? 'เงินสด' : m === 'PROMPTPAY' ? 'พร้อมเพย์' : m === 'PLATFORM' ? 'แพลตฟอร์ม' : m;
  const rows = [];
  if (kind === 'DAILY') {
    rows.push(['วันที่', 'จำนวนบิล', 'ยอดก่อนส่วนลด', 'ส่วนลด', 'ยอดขายสุทธิ', 'เงินสด', 'พร้อมเพย์', 'แพลตฟอร์ม', 'GP แพลตฟอร์ม', 'สุทธิหลังหัก GP', 'ต้นทุนวัตถุดิบ', 'กำไรขั้นต้น', 'บิลยกเลิก']);
    const g = {}; os.forEach(o => (g[d(o.ts)] = g[d(o.ts)] || []).push(o));
    Object.keys(g).sort().forEach(k => {
      const l = g[k], v = l.filter(o => !o.voided), s = fn => sum(v, fn), tot = s(o => o.total), gp = s(o => o.gp), cost = s(o => sum(o.items, i => (i.unitCost || 0) * i.qty));
      rows.push([k, v.length, n(s(o => o.subtotal)), n(s(o => o.discount)), n(tot), n(s(o => o.method === 'CASH' ? o.total : 0)), n(s(o => o.method === 'PROMPTPAY' ? o.total : 0)), n(s(o => o.method === 'PLATFORM' ? o.total : 0)), n(gp), n(tot - gp), n(cost), n(tot - gp - cost), l.length - v.length]);
    });
  } else if (kind === 'BILLS') {
    rows.push(['วันที่', 'เวลา', 'เลขที่บิล'].concat(multi ? ['สาขา'] : [], ['เครื่อง', 'ช่องทาง', 'เลขออร์เดอร์แพลตฟอร์ม', 'วิธีชำระ', 'ยอดก่อนส่วนลด', 'ส่วนลด', 'ยอดสุทธิ', 'GP', 'พนักงาน', 'สถานะ', 'รายการ']));
    os.forEach(o => rows.push([d(o.ts), hm(o.ts), o.number].concat(multi ? [o.branch] : [], [o.deviceName, cLabel(o.channel), o.platformRef, pm(o.method), n(o.subtotal), n(o.discount), n(o.total), n(o.gp), o.staff, o.voided ? 'ยกเลิก' : 'ปกติ', o.items.length ? o.items.map(i => i.name + ' x' + i.qty).join(', ') : o.itemsText])));
  } else if (kind === 'ITEMS') {
    rows.push(['วันที่', 'เวลา', 'เลขที่บิล'].concat(multi ? ['สาขา'] : [], ['เครื่อง', 'เมนู', 'ตัวเลือก', 'หมายเหตุ', 'จำนวน', 'ราคาต่อหน่วย', 'รวม', 'ต้นทุนต่อหน่วย', 'ต้นทุนรวม', 'ช่องทาง', 'สถานะบิล']));
    os.forEach(o => o.items.forEach(i => rows.push([d(o.ts), hm(o.ts), o.number].concat(multi ? [o.branch] : [], [o.deviceName, i.name, i.options, i.note, i.qty, n(i.unitPrice), n(i.unitPrice * i.qty), n(i.unitCost), n((i.unitCost || 0) * i.qty), cLabel(o.channel), o.voided ? 'ยกเลิก' : 'ปกติ']))));
  } else {
    rows.push(['วันที่', 'เวลา'].concat(multi ? ['สาขา'] : [], ['เครื่อง', 'วัตถุดิบ', 'หน่วย', 'เปลี่ยนแปลง', 'ประเภท', 'อ้างอิง', 'หมายเหตุ', 'ต้นทุนต่อหน่วย', 'มูลค่า', 'พนักงาน']));
    st.moves.filter(m => inBranch(m) && inWin(m, f, t)).sort((a, b) => a.ts - b.ts).forEach(m => rows.push([d(m.ts), hm(m.ts)].concat(multi ? [m.branch] : [], [m.deviceName, m.ingredient, m.unit, n(m.delta), KINDS[m.kind] || m.kind, m.ref, m.note, n(m.unitCost), n(m.delta * m.unitCost), m.staff])));
  }
  const brTag = st.branch === 'all' ? '' : '-' + st.branch.replace(/[\\/:*?"<>|\s]+/g, '_');
  return { name: 'mjpos-' + kind.toLowerCase() + brTag + '-' + d(f) + '_' + d(Math.min(t, Date.now())) + '.csv', rows, count: rows.length - 1 };
}
function downloadCsv(kind) {
  const c = csvOf(kind);
  const s = '﻿' + c.rows.map(r => r.map(x => { x = String(x == null ? '' : x); return /[",\r\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([s], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = c.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('ดาวน์โหลด ' + c.name + ' (' + c.count + ' แถว)');
}
function exportDialog() {
  const [f, t] = win(st.range);
  const dlg = $('dlg');
  dlg.innerHTML = '<h2>ส่งออกไฟล์ส่งบัญชี</h2><p class="muted" style="margin:0 0 12px;font-size:14px">' + esc(RANGES.find(r => r[0] === st.range)[1] + ' · ' + rangeLabel(f, Math.min(t, Date.now())) + ' · ' + (st.branch === 'all' ? 'ทุกสาขา' : st.branch)) + ' · ไฟล์ CSV เปิดด้วย Excel / Google Sheets ได้</p>' +
    '<div class="files">' + EXPORTS.map(([k, l]) => { const c = csvOf(k).count; return '<button type="button" class="file" data-csv="' + k + '"' + (c ? '' : ' disabled') + '><b>' + l + '</b><small>' + c + ' แถว</small></button>'; }).join('') + '</div>' +
    '<div style="text-align:right;margin-top:14px"><button type="button" class="btn" data-act="dlg-close">ปิด</button></div>';
  dlg.showModal();
}
let toastTimer = null;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3000); }

/* ---------- demo data ---------- */
function demoData() {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const menu = [['Americano', 65, 14, 'กาแฟ'], ['Latte', 75, 18, 'กาแฟ'], ['Cappuccino', 75, 18, 'กาแฟ'], ['Espresso', 60, 12, 'กาแฟ'], ['Matcha Latte', 85, 24, 'ชา'], ['Thai Tea', 60, 12, 'ชา'], ['Cocoa', 65, 15, 'อื่นๆ'], ['Orange Juice', 60, 20, 'อื่นๆ'], ['Pour Over (Special Lot)', 150, 45, 'กาแฟ'], ['Croissant', 55, 0, 'เบเกอรี่'], ['Banana Cake', 70, 25, 'เบเกอรี่']];
  const opt = [['ร้อน, หวานปกติ'], ['เย็น, หวานปกติ'], ['เย็น, ไม่หวาน'], ['เย็น, หวานน้อย, เพิ่มช็อต +15'], ['ปั่น, หวานปกติ +10']];
  const branches = ['สาขาหลัก', 'สาขาแม่สอด'], staff = [['มิว', 'บอส'], ['แพร', 'ต้น']];
  const O = [['key', 'device', 'deviceName', 'number', 'date', 'time', 'total', 'subtotal', 'discount', 'method', 'cashReceived', 'change', 'voided', 'items', 'createdAt', 'updatedAt', 'channel', 'platformRef', 'gp', 'net', 'staff', 'branch']];
  const I = [['orderKey', 'device', 'number', 'date', 'name', 'qty', 'unitPrice', 'lineTotal', 'note', 'voided', 'options', 'unitCost', 'branch']];
  const M = [['key', 'device', 'deviceName', 'date', 'time', 'ingredient', 'unit', 'delta', 'kind', 'ref', 'note', 'staff', 'unitCost', 'at', 'branch']];
  const now = Date.now(), t0 = sod(now);
  let k = 0;
  for (let dd = -400; dd <= 0; dd++) {
    const day = addD(t0, dd), date = ymd(day), dow = new Date(day).getDay(), grow = 0.7 + 0.3 * (dd + 400) / 400;
    branches.forEach((br, bi) => {
      if (bi === 1 && dd < -200) return; // สาขาที่ 2 เปิดทีหลัง
      const n = Math.round((bi ? 16 : 28) * grow * (dow === 0 || dow === 6 ? 1.35 : 1) * (0.75 + rnd() * 0.5));
      let seq = 0;
      for (let i = 0; i < n; i++) {
        const hr = Math.min(19, Math.max(7, Math.round(7 + rnd() * 12 * (rnd() < 0.4 ? 0.35 : 1))));
        const ts = day + hr * 36e5 + Math.floor(rnd() * 36e5);
        if (ts > now) continue;
        const dev = 'd' + bi + (rnd() < 0.3 ? 'b' : 'a'), devName = (bi ? 'แม่สอด' : 'หลัก') + (dev.endsWith('b') ? ' เครื่อง 2' : ' เครื่อง 1');
        const key = dev + '-' + (++k), number = 'V-' + date.slice(2).replace(/-/g, '') + '-' + String(++seq).padStart(3, '0');
        const lines = [], nl = 1 + Math.floor(rnd() * 2.6);
        for (let j = 0; j < nl; j++) { const mm = menu[Math.floor(rnd() * menu.length)]; lines.push([mm[0], 1 + (rnd() < 0.15 ? 1 : 0), mm[1], mm[2], mm[3] === 'เบเกอรี่' ? '' : opt[Math.floor(rnd() * opt.length)][0]]); }
        const sub = lines.reduce((s, l) => s + l[1] * l[2], 0), disc = rnd() < 0.08 ? 10 : 0, tot = sub - disc;
        const ch = rnd() < 0.8 ? 'STORE' : rnd() < 0.5 ? 'GRAB' : 'LINEMAN', gp = ch === 'STORE' ? 0 : Math.round(tot * 0.3), voided = rnd() < 0.015;
        const method = ch === 'STORE' ? (rnd() < 0.45 ? 'CASH' : 'PROMPTPAY') : 'PLATFORM';
        O.push([key, dev, devName, number, date, pad(new Date(ts).getHours()) + ':' + pad(new Date(ts).getMinutes()) + ':' + pad(new Date(ts).getSeconds()), tot, sub, disc, method, '', '', voided ? 'TRUE' : 'FALSE',
          lines.map(l => l[0] + ' x' + l[1] + (l[4] ? ' (' + l[4] + ')' : '')).join(', '), ts, ts, ch, ch === 'STORE' ? '' : String(1000 + k), gp, tot - gp, staff[bi][Math.floor(rnd() * 2)], br]);
        lines.forEach(l => I.push([key, dev, number, date, l[0], l[1], l[2], l[1] * l[2], '', voided ? 'TRUE' : 'FALSE', l[4], l[3], br]));
      }
      if (dd > -60) {
        M.push(['m' + k, 'd' + bi + 'a', '', date, '20:00:00', 'เมล็ดกาแฟ', 'g', -Math.round(n * 14), 'SALE', '', '', '', 0.9, '', br]);
        M.push(['n' + k, 'd' + bi + 'a', '', date, '20:00:00', 'นมสด', 'ml', -Math.round(n * 90), 'SALE', '', '', '', 0.05, '', br]);
        if (dow === 1) { M.push(['r' + k, 'd' + bi + 'a', '', date, '09:00:00', 'เมล็ดกาแฟ', 'g', 3000, 'RECEIVE', '', '', '', 0.9, '', br]); M.push(['s' + k, 'd' + bi + 'a', '', date, '09:00:00', 'นมสด', 'ml', 20000, 'RECEIVE', '', '', '', 0.05, '', br]); }
        if (dow === 3) M.push(['w' + k, 'd' + bi + 'a', '', date, '21:00:00', 'นมสด', 'ml', -500, 'WASTE', '', 'หมดอายุ', '', 0.05, '', br]);
      }
    });
  }
  return { title: 'ข้อมูลตัวอย่าง', orders: O, items: I, moves: M, stock: [['branch', 'ingredient', 'stock'], ['สาขาหลัก', 'เมล็ดกาแฟ (g)', '2,140'], ['สาขาหลัก', 'นมสด (ml)', '9,300'], ['สาขาแม่สอด', 'เมล็ดกาแฟ (g)', '1,280'], ['สาขาแม่สอด', 'นมสด (ml)', '6,750']] };
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button,[data-act]'); if (!t) { closeMenu(); return; }
  if (t.id !== 'btn-acct' && !t.closest('#acct-menu')) closeMenu();
  if (t.classList.contains('hit')) return;
  if (t.dataset.tab) { st.tab = t.dataset.tab; st.page = 1; render(); window.scrollTo({ top: 0 }); return; }
  if (t.dataset.range) {
    st.range = t.dataset.range; localStorage.setItem(LS.range, st.range); st.page = 1; st.sel = null; st.heatSel = null;
    if (st.range === 'CUSTOM' && !st.from) { st.from = ymd(addD(Date.now(), -6)); st.to = ymd(Date.now()); }
    render(); return;
  }
  if (t.dataset.sort) { const k = t.dataset.sort; st.itemSort = st.itemSort[0] === k ? [k, -st.itemSort[1]] : [k, k === 'name' ? 1 : -1]; render(); return; }
  if (t.dataset.page) { st.page = +t.dataset.page; render(); window.scrollTo({ top: 0 }); return; }
  if (t.dataset.heat) { st.heatSel = t.dataset.heat.split(',').map(Number); render(); const b = document.querySelector('[data-heat="' + t.dataset.heat + '"]'); if (b) b.focus(); return; }
  if (t.dataset.csv) { downloadCsv(t.dataset.csv); return; }
  const act = t.dataset.act;
  if (act === 'pick') return useSheet(t.dataset.id);
  if (act === 'picker') return openPicker();
  if (act === 'use-url') { const v = $('sheet-url').value.trim(), m = v.match(/\/d\/([a-zA-Z0-9_-]{20,})/) || v.match(/^([a-zA-Z0-9_-]{20,})$/); if (m) useSheet(m[1]); else $('sheet-url').focus(); return; }
  if (act === 'signout') return signOut();
  if (act === 'export-open') return exportDialog();
  if (act === 'dlg-close') return $('dlg').close();
  if (act === 'trend-table') { st.tableTrend = !st.tableTrend; render(); }
});
function closeMenu() { $('acct-menu').hidden = true; $('btn-acct').setAttribute('aria-expanded', 'false'); }
$('btn-acct').addEventListener('click', () => { const m = $('acct-menu'); m.hidden = !m.hidden; $('btn-acct').setAttribute('aria-expanded', String(!m.hidden)); });
$('btn-signout').addEventListener('click', signOut);
$('btn-switch').addEventListener('click', () => { closeMenu(); stopAuto(); showPicker(); });
$('btn-refresh').addEventListener('click', () => loadData(true));
$('btn-signin').addEventListener('click', async () => {
  const err = $('login-err'); err.hidden = true;
  try { await requestToken('select_account'); afterSignIn(); }
  catch (e) { err.textContent = e.message; err.hidden = false; }
});
$('btn-demo').addEventListener('click', () => { st.demo = true; st.branch = 'all'; loadData(false); });
$('branch').addEventListener('change', e => { st.branch = e.target.value; localStorage.setItem(LS.branch, st.branch); st.page = 1; st.sel = null; st.heatSel = null; render(); });
$('d-from').addEventListener('change', e => { if (e.target.value) { st.from = e.target.value; st.page = 1; st.sel = null; render(); } });
$('d-to').addEventListener('change', e => { if (e.target.value) { st.to = e.target.value; st.page = 1; st.sel = null; render(); } });
document.addEventListener('input', e => {
  if (e.target.id === 'q') { st.q = e.target.value; st.page = 1; const pos = e.target.selectionStart; render(); const q = $('q'); q.focus(); q.setSelectionRange(pos, pos); }
});
document.addEventListener('change', e => { if (e.target.id === 'show-void') { st.showVoided = e.target.checked; render(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.loadedAt && !st.demo && Date.now() - st.loadedAt > REFRESH_MS) loadData(true); });
setInterval(() => { if (st.loadedAt && $('status').dataset.s === 'ok') setStatus('ok'); }, 30e3);
let rzT = null; window.addEventListener('resize', () => { clearTimeout(rzT); rzT = setTimeout(() => { if (st.tab === 'overview') drawTrend(); }, 120); });

// กราฟ: ชี้/แตะ/โฟกัสแท่งเพื่อดูตัวเลข
document.addEventListener('pointerover', e => { const el = e.target.closest && e.target.closest('#ch-trend .hit'); if (el && e.pointerType === 'mouse') selectBar(el); });
document.addEventListener('click', e => { const el = e.target.closest && e.target.closest('#ch-trend .hit'); if (el) selectBar(el); });
document.addEventListener('focusin', e => { const el = e.target.closest && e.target.closest('#ch-trend .hit'); if (el) selectBar(el); });

// tooltip
const tip = $('tip');
document.addEventListener('pointerover', e => { const t = e.target.closest('[data-tip]'); if (!t) { tip.hidden = true; return; } tip.textContent = t.dataset.tip; tip.hidden = false; });
document.addEventListener('pointermove', e => { if (tip.hidden) return; const w = tip.offsetWidth, h = tip.offsetHeight; tip.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, e.clientX - w / 2)) + 'px'; tip.style.top = Math.max(8, e.clientY - h - 12) + 'px'; });
document.addEventListener('pointerout', e => { if (e.target.closest('[data-tip]') && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-tip]'))) tip.hidden = true; });

// ให้ manage.js ใช้ฟังก์ชันร่วม
window.MJ = { st, api, requestToken, esc, B2, toast, $, render: () => render(), loadData };

function afterSignIn() { if (st.sheetId) loadData(false); else showPicker(); }

/* ---------- boot ---------- */
if (new URLSearchParams(location.search).has('demo')) { st.demo = true; loadData(false); }
else if (loadSavedToken()) afterSignIn();
else show('login');

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
