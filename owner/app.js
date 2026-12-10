/* Cafe POS — เว็บแอปสำหรับเจ้าของร้าน
 * อ่านยอดขายจาก Google Sheet ที่แอป POS (Sunmi) บันทึกไว้ใน Drive ของร้าน
 * แท็บที่ใช้: Orders, Items, StockMoves, Stock (อ่านอย่างเดียว)
 */
(function () {
'use strict';

const CFG = window.OWNER_CONFIG || {};
const SCOPES = 'openid email https://www.googleapis.com/auth/drive.file';
const LS = { sheet: 'cpo.sheet', sheetName: 'cpo.sheetName', tok: 'cpo.tok', range: 'cpo.range', branch: 'cpo.branch' };
const REFRESH_MS = 2 * 60 * 1000;

const METHODS = { CASH: 'เงินสด', QR: 'พร้อมเพย์', PROMPTPAY: 'พร้อมเพย์', TRANSFER: 'โอนเงิน', CARD: 'บัตร', CREDIT: 'บัตร', DELIVERY: 'Delivery', WALLET: 'e-Wallet' };
const CHANNELS = { STORE: 'หน้าร้าน', DINE: 'ทานที่ร้าน', TAKE: 'กลับบ้าน', TAKEAWAY: 'กลับบ้าน', GRAB: 'Grab', LINEMAN: 'LINE MAN', LINE_MAN: 'LINE MAN', ROBINHOOD: 'Robinhood', SHOPEE: 'ShopeeFood', FOODPANDA: 'foodpanda' };
const COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
const RANGES = [['today', 'วันนี้'], ['yesterday', 'เมื่อวาน'], ['7d', '7 วัน'], ['30d', '30 วัน'], ['month', 'เดือนนี้'], ['lastmonth', 'เดือนก่อน'], ['custom', 'กำหนดเอง']];
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const B = n => '฿' + Math.round(n).toLocaleString('en-US');
const B2 = n => '฿' + (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const N = n => Math.round(n).toLocaleString('en-US');

/* ---------- state ---------- */
const st = {
  token: null, tokenExp: 0, email: '', demo: false,
  sheetId: localStorage.getItem(LS.sheet) || '', sheetName: localStorage.getItem(LS.sheetName) || '',
  orders: [], items: [], moves: [], stock: [], branches: [],
  loadedAt: 0, loading: false, error: '',
  tab: 'overview', range: localStorage.getItem(LS.range) || 'today', from: '', to: '',
  branch: localStorage.getItem(LS.branch) || 'all',
  q: '', page: 1, itemSort: ['qty', -1], showVoided: false
};
let tokenClient = null, pendingAuth = null, refreshTimer = null;

/* ---------- dates ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const fromYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = fromYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const dayDiff = (a, b) => Math.round((fromYmd(b) - fromYmd(a)) / 864e5);
const today = () => ymd(new Date());
function thDate(s, withYear) {
  const d = fromYmd(s);
  return d.getDate() + ' ' + TH_MONTHS[d.getMonth()] + (withYear ? ' ' + (d.getFullYear() + 543) : '');
}
function rangeBounds() {
  const t = today(), d = new Date();
  switch (st.range) {
    case 'yesterday': return [addDays(t, -1), addDays(t, -1)];
    case '7d': return [addDays(t, -6), t];
    case '30d': return [addDays(t, -29), t];
    case 'month': return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), t];
    case 'lastmonth': return [ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1)), ymd(new Date(d.getFullYear(), d.getMonth(), 0))];
    case 'custom': {
      let a = st.from || addDays(t, -6), b = st.to || t;
      if (a > b) [a, b] = [b, a];
      return [a, b];
    }
    default: return [t, t];
  }
}
function prevBounds(a, b) {
  if (st.range === 'month') { // เทียบกับช่วงเดียวกันของเดือนก่อน
    const d = fromYmd(a), pm = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    const last = new Date(d.getFullYear(), d.getMonth(), 0).getDate();
    const e = Math.min(fromYmd(b).getDate(), last);
    return [ymd(pm), ymd(new Date(pm.getFullYear(), pm.getMonth(), e))];
  }
  if (st.range === 'lastmonth') {
    const d = fromYmd(a);
    return [ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1)), ymd(new Date(d.getFullYear(), d.getMonth(), 0))];
  }
  const len = dayDiff(a, b) + 1;
  return [addDays(a, -len), addDays(a, -1)];
}
function rangeLabel(a, b) {
  if (a === b) return thDate(a, true);
  return thDate(a, fromYmd(a).getFullYear() !== fromYmd(b).getFullYear()) + ' – ' + thDate(b, true);
}

/* ---------- parsing sheet values ---------- */
const num = v => { if (typeof v === 'number') return v; const n = parseFloat(String(v == null ? '' : v).replace(/[,฿\s]/g, '')); return isFinite(n) ? n : 0; };
const bool = v => v === true || /^(true|1|yes|y|ใช่)$/i.test(String(v).trim());
function parseDate(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 864e5)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) { let y = +m[1]; if (y > 2400) y -= 543; return y + '-' + pad(m[2]) + '-' + pad(m[3]); }
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; if (y > 2400) y -= 543; return y + '-' + pad(m[2]) + '-' + pad(m[1]); }
  const d = new Date(s); return isNaN(d) ? '' : ymd(d);
}
function rowsToObjects(values) {
  if (!values || !values.length) return [];
  const head = values[0].map(h => String(h || '').trim().split(/\s|\(/)[0]);
  return values.slice(1).filter(r => r && r.some(c => c !== '' && c != null)).map(r => {
    const o = {}; head.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : r[i]; }); return o;
  });
}
const branchOf = v => String(v || '').trim() || 'ไม่ระบุสาขา';
function normalize(raw) {
  // Orders — ถ้า key ซ้ำ (แอปซิงก์ทับ) เก็บแถวที่ updatedAt ใหม่สุด
  const byKey = new Map();
  rowsToObjects(raw.orders).forEach((r, i) => {
    const date = parseDate(r.date); if (!date) return;
    const time = String(r.time || '').trim();
    const o = {
      key: String(r.key || 'row' + i), number: String(r.number || ''), device: String(r.device || ''), deviceName: String(r.deviceName || ''),
      date, time, hour: parseInt(time, 10) || 0,
      total: num(r.total), subtotal: num(r.subtotal), discount: num(r.discount), gp: num(r.gp),
      net: r.net === '' || r.net == null ? num(r.total) - num(r.gp) : num(r.net),
      method: String(r.method || '').trim().toUpperCase(), channel: String(r.channel || '').trim().toUpperCase(),
      cashReceived: num(r.cashReceived), change: num(r.change),
      voided: bool(r.voided), items: String(r.items || ''), staff: String(r.staff || '').trim(), branch: branchOf(r.branch),
      platformRef: String(r.platformRef || ''), updatedAt: num(r.updatedAt) || num(r.createdAt)
    };
    const prev = byKey.get(o.key);
    if (!prev || o.updatedAt >= prev.updatedAt) byKey.set(o.key, o);
  });
  const orders = [...byKey.values()].sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  const okKeys = new Set(orders.filter(o => !o.voided).map(o => o.key));

  const items = rowsToObjects(raw.items).map(r => ({
    orderKey: String(r.orderKey || ''), date: parseDate(r.date), name: String(r.name || '').trim() || '(ไม่มีชื่อ)',
    qty: num(r.qty), unitPrice: num(r.unitPrice), lineTotal: r.lineTotal === '' ? num(r.qty) * num(r.unitPrice) : num(r.lineTotal),
    unitCost: num(r.unitCost), options: String(r.options || ''), voided: bool(r.voided), branch: branchOf(r.branch)
  })).filter(it => it.date && !it.voided && (!byKey.size || !it.orderKey || okKeys.has(it.orderKey)));

  const moves = rowsToObjects(raw.moves).map(r => ({
    date: parseDate(r.date), time: String(r.time || ''), ingredient: String(r.ingredient || '').trim(), unit: String(r.unit || ''),
    delta: num(r.delta), kind: String(r.kind || ''), ref: String(r.ref || ''), note: String(r.note || ''), staff: String(r.staff || ''),
    unitCost: num(r.unitCost), branch: branchOf(r.branch)
  })).filter(m => m.date && m.ingredient);

  const stock = (raw.stock || []).slice(1).filter(r => r && r[1] && !String(r[0]).startsWith('#')).map(r => ({
    branch: branchOf(r[0]), ingredient: String(r[1]), qty: r[2]
  })).filter(s => !/^#/.test(String(s.qty)));

  const branches = [...new Set(orders.map(o => o.branch).concat(moves.map(m => m.branch)))].sort((a, b) => a.localeCompare(b, 'th'));
  return { orders, items, moves, stock, branches };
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
  if (!tabs.includes('Orders')) { const e = new Error('ไฟล์ "' + meta.properties.title + '" ไม่ใช่ไฟล์ยอดขายของ Cafe POS (ไม่พบแท็บ Orders)'); e.notPos = true; throw e; }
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
    h += '<p class="muted">พบไฟล์ที่แอป Cafe POS สร้างไว้ เลือกไฟล์ของร้าน</p><div class="files">' +
      files.map(f => '<button type="button" class="file" data-act="pick" data-id="' + esc(f.id) + '"><b>' + esc(f.name) + '</b><small>แก้ไขล่าสุด ' + esc(new Date(f.modifiedTime).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })) + '</small></button>').join('') + '</div>';
  } else {
    h += '<p class="muted">' + (listErr ? esc(listErr) : 'ยังไม่พบไฟล์ยอดขายของแอปในบัญชี ' + esc(st.email || 'นี้') + ' — ตรวจว่าล็อกอินด้วยบัญชีเดียวกับเครื่อง POS และเครื่อง POS ซิงก์ยอดขายขึ้น Drive แล้ว') + '</p>';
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

/* ---------- aggregation ---------- */
function inBranch(x) { return st.branch === 'all' || x.branch === st.branch; }
function sel(a, b) { return st.orders.filter(o => o.date >= a && o.date <= b && inBranch(o)); }
function summarize(list) {
  const ok = list.filter(o => !o.voided);
  const s = { total: 0, net: 0, gp: 0, discount: 0, bills: ok.length, voided: list.length - ok.length, voidAmt: 0 };
  ok.forEach(o => { s.total += o.total; s.net += o.net; s.gp += o.gp; s.discount += o.discount; });
  list.forEach(o => { if (o.voided) s.voidAmt += o.total; });
  s.avg = s.bills ? s.total / s.bills : 0;
  return s;
}
function groupSum(list, keyFn, valFn) {
  const m = new Map(); list.forEach(x => { const k = keyFn(x); m.set(k, (m.get(k) || 0) + valFn(x)); });
  return [...m.entries()].map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v);
}
function itemsIn(a, b) { return st.items.filter(i => i.date >= a && i.date <= b && inBranch(i)); }
function itemTable(list) {
  const m = new Map();
  list.forEach(i => {
    const r = m.get(i.name) || { name: i.name, qty: 0, rev: 0, cost: 0, bills: new Set() };
    r.qty += i.qty; r.rev += i.lineTotal; r.cost += i.unitCost * i.qty; if (i.orderKey) r.bills.add(i.orderKey);
    m.set(i.name, r);
  });
  return [...m.values()].map(r => ({ name: r.name, qty: r.qty, rev: r.rev, cost: r.cost, bills: r.bills.size, avg: r.qty ? r.rev / r.qty : 0, margin: r.cost > 0 ? r.rev - r.cost : null }));
}
const mLabel = k => METHODS[k] || (k ? k.charAt(0) + k.slice(1).toLowerCase() : 'ไม่ระบุ');
const cLabel = k => CHANNELS[k] || (k ? k.charAt(0) + k.slice(1).toLowerCase() : 'ไม่ระบุ');

/* ---------- render helpers ---------- */
function delta(cur, prev, label) {
  if (!prev) return cur ? '<span class="delta">ไม่มีข้อมูล' + esc(label) + 'ให้เทียบ</span>' : '';
  const p = (cur - prev) / prev * 100, cls = Math.abs(p) < 0.5 ? '' : p > 0 ? 'up' : 'down';
  return '<span class="delta ' + cls + '" title="' + esc(label) + '">' + (p > 0 ? '▲ ' : p < 0 ? '▼ ' : '') + Math.abs(p).toFixed(Math.abs(p) < 10 ? 1 : 0) + '%<span class="dl"> vs ' + esc(label) + '</span></span>';
}
function kpi(label, value, cur, prev, plabel, main) {
  return '<div class="kpi' + (main ? ' main' : '') + '"><span class="l">' + label + '</span><span class="v">' + value + '</span>' + (plabel != null ? delta(cur, prev, plabel) : '') + '</div>';
}
function columns(data, fmtTip, labels) {
  const mx = Math.max(1, ...data.map(d => d.v));
  return '<div class="cols" role="img" aria-label="กราฟแท่ง">' + data.map(d =>
    '<div class="c' + (d.v ? '' : ' zero') + '" data-tip="' + esc(fmtTip(d)) + '"><i style="height:' + (d.v / mx * 100).toFixed(2) + '%"></i></div>').join('') + '</div>' +
    '<div class="xl" aria-hidden="true">' + labels.map(l => '<span>' + esc(l) + '</span>').join('') + '</div>';
}
function stack(list, total, nameFn) {
  if (!(total > 0)) return '<p class="muted" style="margin:0">ยังไม่มีข้อมูล</p>';
  return '<div class="stk" role="img" aria-label="สัดส่วน">' + list.map((x, i) => '<i style="flex:' + x.v + ';background:' + COLORS[i % COLORS.length] + '" data-tip="' + esc(nameFn(x.k) + ' · ' + B(x.v)) + '"></i>').join('') + '</div>' +
    '<ul class="legend">' + list.map((x, i) => '<li><span class="sw" style="background:' + COLORS[i % COLORS.length] + '"></span>' + esc(nameFn(x.k)) + '<span class="v">' + B(x.v) + ' · ' + Math.round(x.v / total * 100) + '%</span></li>').join('') + '</ul>';
}
function ranking(rows, valFn, subFn) {
  if (!rows.length) return '<p class="muted" style="margin:0">ยังไม่มีข้อมูล</p>';
  const mx = Math.max(1, ...rows.map(valFn));
  return '<ol class="rank">' + rows.map((r, i) => '<li><span class="rk">' + (i + 1) + '</span><span class="nm" title="' + esc(r.name) + '">' + esc(r.name) + '</span><span class="v">' + subFn(r) + '</span><span class="tr"><i style="width:' + (valFn(r) / mx * 100) + '%"></i></span></li>').join('') + '</ol>';
}

/* ---------- views ---------- */
function render() {
  renderFilters();
  const v = $('view');
  if (!st.orders.length) {
    v.innerHTML = '<div class="empty">ยังไม่มียอดขายในไฟล์นี้<br><small>ยอดจะขึ้นเมื่อเครื่อง POS ซิงก์ข้อมูลขึ้น Google Drive</small></div>' + demoBar();
    return;
  }
  const [a, b] = rangeBounds();
  ({ overview: vOverview, items: vItems, orders: vOrders, stock: vStock })[st.tab](v, a, b);
  v.insertAdjacentHTML('beforeend', demoBar());
}
function demoBar() {
  return st.demo ? '<div class="demo-bar">กำลังดูข้อมูลตัวอย่าง ตัวเลขทั้งหมดสมมุติขึ้น <button type="button" class="btn sm primary" data-act="signout">เข้าสู่ระบบเพื่อดูยอดจริง</button></div>' : '';
}
function renderFilters() {
  $('ranges').innerHTML = RANGES.map(([k, l]) => '<button type="button" data-range="' + k + '" aria-pressed="' + (st.range === k) + '">' + l + '</button>').join('');
  $('custom').hidden = st.range !== 'custom';
  const [a, b] = rangeBounds(); $('d-from').value = a; $('d-to').value = b; $('d-to').max = today(); $('d-from').max = today();
  const bs = $('branch');
  bs.innerHTML = '<option value="all">ทุกสาขา</option>' + st.branches.map(x => '<option value="' + esc(x) + '"' + (st.branch === x ? ' selected' : '') + '>' + esc(x) + '</option>').join('');
  bs.value = st.branch; bs.parentElement.hidden = st.branches.length < 2;
  document.querySelectorAll('#tabs [data-tab]').forEach(x => { if (x.dataset.tab === st.tab) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
}

function vOverview(v, a, b) {
  const [pa, pb] = prevBounds(a, b);
  const list = sel(a, b), s = summarize(list), p = summarize(sel(pa, pb));
  const plabel = st.range === 'today' ? 'เมื่อวาน' : st.range === 'yesterday' ? 'วันก่อนหน้า' : st.range === 'month' ? 'ช่วงเดียวกันเดือนก่อน' : 'ช่วงก่อนหน้า';
  const hasPrev = st.orders.some(o => o.date <= pb);
  const pl = hasPrev ? plabel : null;
  const ok = list.filter(o => !o.voided), span = dayDiff(a, b) + 1;
  let h = '<p class="muted" style="margin:0 0 10px;font-size:14px">' + esc(rangeLabel(a, b)) + (st.branch !== 'all' ? ' · ' + esc(st.branch) : '') + '</p>';
  h += '<div class="kpis">' +
    kpi('ยอดขาย', B(s.total), s.total, p.total, pl, true) +
    kpi('จำนวนบิล', N(s.bills), s.bills, p.bills, pl) +
    kpi('เฉลี่ยต่อบิล', B(s.avg), s.avg, p.avg, pl) +
    (s.gp || p.gp ? kpi('ยอดสุทธิหลังหัก GP', B(s.net), s.net, p.net, pl) : '') +
    kpi('ส่วนลด', B(s.discount), null, null, null) +
    kpi('บิลยกเลิก', N(s.voided) + (s.voided ? ' <small style="font-size:13px" class="muted">(' + B(s.voidAmt) + ')</small>' : ''), null, null, null) +
    '</div><div class="grid">';

  if (span > 1) {
    const days = []; for (let d = a; d <= b; d = addDays(d, 1)) days.push(d);
    const m = new Map(); ok.forEach(o => m.set(o.date, (m.get(o.date) || 0) + o.total));
    const data = days.map(d => ({ k: d, v: m.get(d) || 0 }));
    const best = data.reduce((x, y) => y.v > x.v ? y : x, data[0]);
    const every = Math.ceil(days.length / (window.innerWidth < 600 ? 5 : 10));
    h += '<section class="panel wide"><div class="ph"><h3>ยอดขายรายวัน</h3><span class="sub">' + (best.v ? 'สูงสุด ' + B(best.v) + ' · ' + thDate(best.k) : '') + '</span></div>' +
      columns(data, d => thDate(d.k, true) + '\n' + B(d.v) + ' · ' + ok.filter(o => o.date === d.k).length + ' บิล', days.map((d, i) => i % every ? '' : thDate(d))) + '</section>';
  }
  const hs = new Array(24).fill(0), hb = new Array(24).fill(0);
  ok.forEach(o => { hs[o.hour] += o.total; hb[o.hour]++; });
  let h0 = hs.findIndex(x => x > 0), h1 = 23 - [...hs].reverse().findIndex(x => x > 0);
  if (h0 < 0) { h0 = 7; h1 = 20; }
  h0 = Math.min(h0, 7); h1 = Math.max(h1, 18);
  const hrs = []; for (let i = h0; i <= h1; i++) hrs.push(i);
  const pk = hrs.reduce((x, y) => hs[y] > hs[x] ? y : x, hrs[0]);
  h += '<section class="panel' + (span > 1 ? '' : ' wide') + '"><div class="ph"><h3>ยอดขายตามช่วงเวลา</h3><span class="sub">' + (hs[pk] ? 'ขายดีสุด ' + pad(pk) + ':00–' + pad(pk + 1) + ':00' : '') + '</span></div>' +
    columns(hrs.map(i => ({ k: i, v: hs[i] })), d => pad(d.k) + ':00–' + pad(d.k + 1) + ':00\n' + B(d.v) + ' · ' + hb[d.k] + ' บิล', hrs.map(i => i % 2 ? '' : String(i))) + '</section>';

  const tops = itemTable(itemsIn(a, b)).sort((x, y) => y.qty - x.qty || y.rev - x.rev).slice(0, 10);
  h += '<section class="panel"><div class="ph"><h3>เมนูขายดี</h3><button type="button" class="btn sm ghost" data-tab="items">ดูทั้งหมด →</button></div>' +
    ranking(tops, r => r.qty, r => '×' + N(r.qty) + ' <small>' + B(r.rev) + '</small>') + '</section>';

  h += '<section class="panel"><div class="ph"><h3>วิธีชำระเงิน</h3></div>' + stack(groupSum(ok, o => o.method, o => o.total), s.total, mLabel) + '</section>';
  const ch = groupSum(ok, o => o.channel, o => o.total);
  if (ch.length > 1 || (ch[0] && ch[0].k !== 'STORE')) h += '<section class="panel"><div class="ph"><h3>ช่องทางขาย</h3></div>' + stack(ch, s.total, cLabel) + '</section>';
  if (st.branch === 'all' && st.branches.length > 1) {
    const br = groupSum(ok, o => o.branch, o => o.total).map(x => ({ name: x.k, v: x.v, n: ok.filter(o => o.branch === x.k).length }));
    h += '<section class="panel"><div class="ph"><h3>ยอดขายแยกสาขา</h3></div>' + ranking(br, r => r.v, r => B(r.v) + ' <small>' + r.n + ' บิล</small>') + '</section>';
  }
  const sf = groupSum(ok.filter(o => o.staff), o => o.staff, o => o.total);
  if (sf.length) h += '<section class="panel"><div class="ph"><h3>ยอดขายตามพนักงาน</h3></div>' + ranking(sf.map(x => ({ name: x.k, v: x.v, n: ok.filter(o => o.staff === x.k).length })), r => r.v, r => B(r.v) + ' <small>' + r.n + ' บิล</small>') + '</section>';
  const dv = groupSum(ok, o => o.deviceName || o.device || 'ไม่ระบุ', o => o.total);
  if (dv.length > 1) h += '<section class="panel"><div class="ph"><h3>ยอดขายตามเครื่อง POS</h3></div>' + ranking(dv.map(x => ({ name: x.k, v: x.v })), r => r.v, r => B(r.v)) + '</section>';
  h += '</div>';
  if (!list.length) h = h.replace('<div class="grid">', '<p class="empty" style="padding:16px">ไม่มียอดขายในช่วงนี้</p><div class="grid">');
  v.innerHTML = h;
}

function vItems(v, a, b) {
  const rows = itemTable(itemsIn(a, b));
  const [k, dir] = st.itemSort;
  rows.sort((x, y) => (k === 'name' ? x.name.localeCompare(y.name, 'th') : ((x[k] == null ? -1e15 : x[k]) - (y[k] == null ? -1e15 : y[k]))) * dir);
  const totRev = rows.reduce((s, r) => s + r.rev, 0), totQty = rows.reduce((s, r) => s + r.qty, 0);
  const hasCost = rows.some(r => r.cost > 0);
  const th = (key, label, r) => '<th' + (r ? ' class="r"' : '') + (k === key ? ' aria-sort="' + (dir > 0 ? 'ascending' : 'descending') + '"' : '') + '><button type="button" data-sort="' + key + '">' + label + (k === key ? (dir > 0 ? ' ▲' : ' ▼') : '') + '</button></th>';
  let h = '<div class="toolbar"><span class="muted" style="font-size:14px">' + esc(rangeLabel(a, b)) + ' · ' + rows.length + ' เมนู · ' + N(totQty) + ' ชิ้น · ' + B(totRev) + '</span><button type="button" class="btn sm sp" data-act="csv-items">ดาวน์โหลด CSV</button></div>';
  if (!rows.length) { v.innerHTML = h + '<div class="empty">ไม่มีรายการขายในช่วงนี้</div>'; return; }
  h += '<div class="tbl"><table><thead><tr><th>#</th>' + th('name', 'เมนู') + th('qty', 'จำนวน', 1) + th('rev', 'ยอดขาย', 1) + '<th class="r">สัดส่วน</th>' + th('avg', 'ราคาเฉลี่ย', 1) + th('bills', 'จำนวนบิล', 1) +
    (hasCost ? th('cost', 'ต้นทุน', 1) + th('margin', 'กำไรขั้นต้น', 1) : '') + '</tr></thead><tbody>' +
    rows.map((r, i) => '<tr><td class="muted num">' + (i + 1) + '</td><td>' + esc(r.name) + '</td><td class="r num">' + N(r.qty) + '</td><td class="r num">' + B(r.rev) + '</td><td class="r num muted">' + (totRev ? (r.rev / totRev * 100).toFixed(1) + '%' : '–') + '</td><td class="r num">' + B2(r.avg) + '</td><td class="r num">' + N(r.bills) + '</td>' +
      (hasCost ? '<td class="r num">' + (r.cost ? B(r.cost) : '–') + '</td><td class="r num">' + (r.margin != null ? B(r.margin) + ' <small class="muted">' + Math.round(r.margin / (r.rev || 1) * 100) + '%</small>' : '–') + '</td>' : '') + '</tr>').join('') +
    '</tbody></table></div>';
  if (!hasCost) h += '<p class="note">ใส่ต้นทุนวัตถุดิบในสูตรเมนูบนเครื่อง POS เพื่อดูกำไรขั้นต้นต่อเมนู</p>';
  v.innerHTML = h;
}

function vOrders(v, a, b) {
  const q = st.q.trim().toLowerCase();
  let list = sel(a, b);
  if (!st.showVoided) list = list.filter(o => !o.voided);
  if (q) list = list.filter(o => (o.number + ' ' + o.items + ' ' + o.staff + ' ' + mLabel(o.method) + ' ' + o.platformRef).toLowerCase().includes(q));
  const per = 100, pages = Math.max(1, Math.ceil(list.length / per));
  if (st.page > pages) st.page = pages;
  const shown = list.slice((st.page - 1) * per, st.page * per);
  const sum = list.filter(o => !o.voided).reduce((s, o) => s + o.total, 0);
  const multiBr = st.branch === 'all' && st.branches.length > 1;
  let h = '<div class="toolbar"><input type="search" class="field" id="q" placeholder="ค้นหาเลขบิล เมนู หรือพนักงาน" value="' + esc(st.q) + '" autocomplete="off">' +
    '<label class="muted" style="font-size:14px;display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="show-void"' + (st.showVoided ? ' checked' : '') + '> แสดงบิลยกเลิก</label>' +
    '<button type="button" class="btn sm sp" data-act="csv-orders">ดาวน์โหลด CSV</button></div>' +
    '<p class="muted" style="font-size:14px;margin:0 0 10px">' + esc(rangeLabel(a, b)) + ' · ' + N(list.length) + ' บิล · ' + B(sum) + '</p>';
  if (!list.length) { v.innerHTML = h + '<div class="empty">ไม่พบออเดอร์</div>'; return; }
  h += '<div class="tbl"><table><thead><tr><th>เลขบิล</th><th>วันเวลา</th><th>รายการ</th><th class="r">ยอด</th><th>ชำระ</th>' + (multiBr ? '<th>สาขา</th>' : '') + '<th>สถานะ</th></tr></thead><tbody>' +
    shown.map(o => '<tr' + (o.voided ? ' class="void"' : '') + '><td class="num">' + esc(o.number) + '</td><td class="num">' + esc(thDate(o.date)) + ' ' + esc(o.time.slice(0, 5)) + '</td><td class="items-cell">' + esc(o.items) + '</td><td class="r num">' + B(o.total) +
      (o.discount ? '<br><small class="muted">ลด ' + B(o.discount) + '</small>' : '') + '</td><td>' + esc(mLabel(o.method)) + (o.channel && o.channel !== 'STORE' ? '<br><small class="muted">' + esc(cLabel(o.channel)) + '</small>' : '') + '</td>' +
      (multiBr ? '<td>' + esc(o.branch) + '</td>' : '') + '<td class="st">' + (o.voided ? '<span class="pill bad">ยกเลิก</span>' : '<span class="pill good">สำเร็จ</span>') + '</td></tr>').join('') +
    '</tbody></table></div>';
  if (pages > 1) h += '<div class="toolbar" style="margin-top:12px;justify-content:center"><button type="button" class="btn sm" data-page="' + (st.page - 1) + '"' + (st.page <= 1 ? ' disabled' : '') + '>‹ ก่อนหน้า</button><span class="muted" style="font-size:14px">หน้า ' + st.page + ' / ' + pages + '</span><button type="button" class="btn sm" data-page="' + (st.page + 1) + '"' + (st.page >= pages ? ' disabled' : '') + '>ถัดไป ›</button></div>';
  v.innerHTML = h;
}

function vStock(v, a, b) {
  const mv = st.moves.filter(m => m.date >= a && m.date <= b && inBranch(m));
  const m = new Map();
  mv.forEach(x => {
    const k = x.ingredient + '|' + x.unit, r = m.get(k) || { name: x.ingredient, unit: x.unit, inQ: 0, outQ: 0, cost: 0 };
    if (x.delta >= 0) r.inQ += x.delta; else { r.outQ += -x.delta; r.cost += -x.delta * x.unitCost; }
    m.set(k, r);
  });
  const rows = [...m.values()].sort((x, y) => y.outQ - x.outQ);
  const stock = st.stock.filter(inBranch);
  let h = '';
  if (stock.length) {
    h += '<section class="panel" style="margin-bottom:12px"><div class="ph"><h3>สต็อกคงเหลือ</h3><span class="sub">จากแท็บ Stock ในไฟล์ร้าน</span></div><div class="tbl"><table><thead><tr><th>วัตถุดิบ</th>' + (st.branch === 'all' && st.branches.length > 1 ? '<th>สาขา</th>' : '') + '<th class="r">คงเหลือ</th></tr></thead><tbody>' +
      stock.map(s => '<tr><td>' + esc(s.ingredient) + '</td>' + (st.branch === 'all' && st.branches.length > 1 ? '<td>' + esc(s.branch) + '</td>' : '') + '<td class="r num">' + esc(s.qty) + '</td></tr>').join('') + '</tbody></table></div></section>';
  }
  h += '<section class="panel"><div class="ph"><h3>ความเคลื่อนไหวสต็อก</h3><span class="sub">' + esc(rangeLabel(a, b)) + '</span></div>';
  if (!rows.length) h += '<p class="muted" style="margin:0">ไม่มีการรับเข้าหรือตัดสต็อกในช่วงนี้ — การตัดสต็อกจะเกิดเมื่อเมนูมีสูตรวัตถุดิบบนเครื่อง POS</p>';
  else h += '<div class="tbl"><table><thead><tr><th>วัตถุดิบ</th><th class="r">รับเข้า</th><th class="r">ใช้ไป / ตัดออก</th><th class="r">สุทธิ</th><th class="r">มูลค่าที่ใช้</th></tr></thead><tbody>' +
    rows.map(r => '<tr><td>' + esc(r.name) + '</td><td class="r num">' + fmtQ(r.inQ) + ' ' + esc(r.unit) + '</td><td class="r num">' + fmtQ(r.outQ) + ' ' + esc(r.unit) + '</td><td class="r num">' + fmtQ(r.inQ - r.outQ) + '</td><td class="r num">' + (r.cost ? B(r.cost) : '–') + '</td></tr>').join('') + '</tbody></table></div>';
  h += '</section>';
  v.innerHTML = h;
}
const fmtQ = n => (Math.round(n * 100) / 100).toLocaleString('en-US');

/* ---------- CSV ---------- */
function csv(name, rows) {
  const s = '﻿' + rows.map(r => r.map(c => { const t = String(c == null ? '' : c); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([s], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function csvOrders() {
  const [a, b] = rangeBounds();
  csv('orders_' + a + '_' + b + '.csv', [['เลขบิล', 'วันที่', 'เวลา', 'สาขา', 'เครื่อง', 'พนักงาน', 'ช่องทาง', 'ชำระ', 'ยอดก่อนลด', 'ส่วนลด', 'ยอดขาย', 'GP', 'สุทธิ', 'ยกเลิก', 'รายการ']]
    .concat(sel(a, b).slice().reverse().map(o => [o.number, o.date, o.time, o.branch, o.deviceName, o.staff, cLabel(o.channel), mLabel(o.method), o.subtotal, o.discount, o.total, o.gp, o.net, o.voided ? 'ใช่' : '', o.items])));
}
function csvItems() {
  const [a, b] = rangeBounds();
  csv('menu_' + a + '_' + b + '.csv', [['เมนู', 'จำนวน', 'ยอดขาย', 'ราคาเฉลี่ย', 'จำนวนบิล', 'ต้นทุน']]
    .concat(itemTable(itemsIn(a, b)).sort((x, y) => y.qty - x.qty).map(r => [r.name, r.qty, r.rev, r.avg.toFixed(2), r.bills, r.cost])));
}

/* ---------- demo data ---------- */
function demoData() {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const menu = [['Americano', 65, 14], ['Latte', 75, 18], ['Cappuccino', 75, 18], ['Espresso', 60, 12], ['Matcha Latte', 85, 24], ['Thai Tea', 60, 12], ['Cocoa', 65, 15], ['Orange Juice', 60, 20], ['Pour Over (Special Lot)', 150, 45], ['Croissant', 55, 22], ['Banana Cake', 70, 25]];
  const branches = ['สาขาหลัก', 'สาขานิมมาน'], methods = ['CASH', 'CASH', 'QR', 'QR', 'QR', 'CARD'], chans = ['STORE', 'STORE', 'STORE', 'STORE', 'GRAB', 'LINEMAN'];
  const O = [['key', 'device', 'deviceName', 'number', 'date', 'time', 'total', 'subtotal', 'discount', 'method', 'cashReceived', 'change', 'voided', 'items', 'createdAt', 'updatedAt', 'channel', 'platformRef', 'gp', 'net', 'staff', 'branch']];
  const I = [['orderKey', 'device', 'number', 'date', 'name', 'qty', 'unitPrice', 'lineTotal', 'note', 'voided', 'options', 'unitCost', 'branch']];
  const M = [['key', 'device', 'deviceName', 'date', 'time', 'ingredient', 'unit', 'delta', 'kind', 'ref', 'note', 'staff', 'unitCost', 'at', 'branch']];
  const now = new Date(), t = today();
  let k = 0;
  for (let d = -59; d <= 0; d++) {
    const date = addDays(t, d), dow = fromYmd(date).getDay();
    branches.forEach((br, bi) => {
      const n = Math.round((bi ? 18 : 30) * (dow === 0 || dow === 6 ? 1.35 : 1) * (0.75 + rnd() * 0.5));
      let seq = 0;
      for (let i = 0; i < n; i++) {
        const hr = Math.min(19, Math.max(7, Math.round(7 + rnd() * 12 * (rnd() < 0.4 ? 0.35 : 1))));
        if (d === 0 && hr > now.getHours()) continue;
        const time = pad(hr) + ':' + pad(Math.floor(rnd() * 60)) + ':' + pad(Math.floor(rnd() * 60));
        const key = 'demo' + bi + '-' + (++k), num = 'V-' + date.slice(2).replace(/-/g, '') + '-' + pad(++seq).padStart(3, '0');
        const lines = []; const nl = 1 + Math.floor(rnd() * 2.6);
        for (let j = 0; j < nl; j++) { const mm = menu[Math.floor(rnd() * menu.length)]; lines.push([mm[0], 1 + (rnd() < 0.15 ? 1 : 0), mm[1], mm[2]]); }
        const sub = lines.reduce((s, l) => s + l[1] * l[2], 0), disc = rnd() < 0.08 ? 10 : 0, tot = sub - disc;
        const ch = chans[Math.floor(rnd() * chans.length)], gp = ch === 'STORE' ? 0 : Math.round(tot * 0.3), voided = rnd() < 0.015;
        O.push([key, 'dev' + bi, 'เครื่อง ' + (bi + 1), num, date, time, tot, sub, disc, ch === 'STORE' ? methods[Math.floor(rnd() * methods.length)] : 'DELIVERY', '', '', voided ? 'TRUE' : 'FALSE',
          lines.map(l => l[0] + ' x' + l[1]).join(', '), '', '', ch, '', gp, tot - gp, ['มิว', 'บอส', 'แพร'][Math.floor(rnd() * 3)], br]);
        lines.forEach(l => I.push([key, 'dev' + bi, num, date, l[0], l[1], l[2], l[1] * l[2], '', voided ? 'TRUE' : 'FALSE', '', l[3], br]));
      }
      M.push(['m' + k, 'dev' + bi, '', date, '20:00:00', 'เมล็ดกาแฟ', 'g', -Math.round(n * 14), 'sale', '', '', '', 0.9, '', br]);
      M.push(['m' + k + 'n', 'dev' + bi, '', date, '20:00:00', 'นมสด', 'ml', -Math.round(n * 90), 'sale', '', '', '', 0.05, '', br]);
      if (dow === 1) { M.push(['r' + k, 'dev' + bi, '', date, '09:00:00', 'เมล็ดกาแฟ', 'g', 3000, 'receive', '', '', '', 0.9, '', br]); M.push(['r' + k + 'n', 'dev' + bi, '', date, '09:00:00', 'นมสด', 'ml', 20000, 'receive', '', '', '', 0.05, '', br]); }
    });
  }
  return { title: 'ข้อมูลตัวอย่าง', orders: O, items: I, moves: M, stock: [['branch', 'ingredient', 'stock'], ['สาขาหลัก', 'เมล็ดกาแฟ (g)', '2,140'], ['สาขาหลัก', 'นมสด (ml)', '9,300'], ['สาขานิมมาน', 'เมล็ดกาแฟ (g)', '1,280'], ['สาขานิมมาน', 'นมสด (ml)', '6,750']] };
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button,[data-act]'); if (!t) { closeMenu(); return; }
  if (t.id !== 'btn-acct' && !t.closest('#acct-menu')) closeMenu();
  if (t.dataset.tab) { st.tab = t.dataset.tab; st.page = 1; render(); window.scrollTo({ top: 0 }); return; }
  if (t.dataset.range) { st.range = t.dataset.range; localStorage.setItem(LS.range, st.range); st.page = 1; if (st.range === 'custom' && !st.from) { const [a, b] = [addDays(today(), -6), today()]; st.from = a; st.to = b; } render(); return; }
  if (t.dataset.sort) { const k = t.dataset.sort; st.itemSort = st.itemSort[0] === k ? [k, -st.itemSort[1]] : [k, k === 'name' ? 1 : -1]; render(); return; }
  if (t.dataset.page) { st.page = +t.dataset.page; render(); window.scrollTo({ top: 0 }); return; }
  const act = t.dataset.act;
  if (act === 'pick') return useSheet(t.dataset.id);
  if (act === 'picker') return openPicker();
  if (act === 'use-url') { const v = $('sheet-url').value.trim(), m = v.match(/\/d\/([a-zA-Z0-9_-]{20,})/) || v.match(/^([a-zA-Z0-9_-]{20,})$/); if (m) useSheet(m[1]); else $('sheet-url').focus(); return; }
  if (act === 'signout') return signOut();
  if (act === 'csv-orders') return csvOrders();
  if (act === 'csv-items') return csvItems();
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
$('branch').addEventListener('change', e => { st.branch = e.target.value; localStorage.setItem(LS.branch, st.branch); st.page = 1; render(); });
$('d-from').addEventListener('change', e => { if (e.target.value) { st.from = e.target.value; st.page = 1; render(); } });
$('d-to').addEventListener('change', e => { if (e.target.value) { st.to = e.target.value; st.page = 1; render(); } });
document.addEventListener('input', e => {
  if (e.target.id === 'q') { st.q = e.target.value; st.page = 1; const pos = e.target.selectionStart; render(); const q = $('q'); q.focus(); q.setSelectionRange(pos, pos); }
});
document.addEventListener('change', e => { if (e.target.id === 'show-void') { st.showVoided = e.target.checked; render(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.loadedAt && !st.demo && Date.now() - st.loadedAt > REFRESH_MS) loadData(true); });
setInterval(() => { if (st.loadedAt && $('status').dataset.s === 'ok') setStatus('ok'); }, 30e3);

// tooltip
const tip = $('tip');
document.addEventListener('pointerover', e => { const t = e.target.closest('[data-tip]'); if (!t) { tip.hidden = true; return; } tip.textContent = t.dataset.tip; tip.hidden = false; });
document.addEventListener('pointermove', e => { if (tip.hidden) return; const w = tip.offsetWidth, h = tip.offsetHeight; tip.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, e.clientX - w / 2)) + 'px'; tip.style.top = Math.max(8, e.clientY - h - 12) + 'px'; });
document.addEventListener('pointerout', e => { if (e.target.closest('[data-tip]') && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-tip]'))) tip.hidden = true; });

function afterSignIn() { if (st.sheetId) loadData(false); else showPicker(); }

/* ---------- boot ---------- */
if (new URLSearchParams(location.search).has('demo')) { st.demo = true; loadData(false); }
else if (loadSavedToken()) afterSignIn();
else show('login');

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
