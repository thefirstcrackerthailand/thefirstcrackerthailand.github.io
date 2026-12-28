/* MJ POS — เว็บเจ้าของร้าน : แก้เมนู + บันทึกยอดขายเอง
 * เมนู: อ่าน/เขียนแท็บ MenuData ในชีตของร้าน (A1 = เวอร์ชัน, A2 ลงไป = JSON) — เครื่อง POS ที่เปิด "รับเมนูที่แก้จากเว็บ" จะดึงไปใช้
 * ยอดขาย: เพิ่มแถวในแท็บ Orders / Items รูปแบบเดียวกับที่เครื่อง POS ส่ง (device = "web")
 */
(function () {
'use strict';
const M = window.MJ; if (!M) return;
const { st, esc, B2, toast, $ } = M;
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets/';
const CHUNK = 40000;
const MAIN_BRANCH = 'สาขาหลัก';
const pad = n => String(n).padStart(2, '0');

const S = {
  menu: null, ver: 0, dirty: false, loading: false, err: '', loadedFor: '',
  cart: [], disc: '', method: 'CASH', when: '', branch: '', saving: false, cat: 'ทั้งหมด',
};

/* ---------- Sheets API (เขียน) ---------- */
async function send(url, method, body) {
  if (!st.token || st.tokenExp < Date.now() + 30e3) await M.requestToken('');
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + st.token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) {
    let msg = ''; try { msg = (await r.json()).error.message; } catch (e) { /* ignore */ }
    throw new Error((r.status === 403 ? 'ไม่มีสิทธิ์เขียนไฟล์นี้' : 'บันทึกไม่สำเร็จ (' + r.status + ')') + (msg ? ' — ' + msg : ''));
  }
  return r.json();
}
const base = () => SHEETS + encodeURIComponent(st.sheetId);
async function tabs() {
  const m = await M.api(base() + '?fields=sheets.properties.title');
  return (m.sheets || []).map(s => s.properties.title);
}
async function readMenu() {
  if (!(await tabs()).includes('MenuData')) return { ver: 0, menu: null };
  const r = await M.api(base() + '/values/' + encodeURIComponent('MenuData!A1:A') + '?majorDimension=COLUMNS');
  const col = (r.values && r.values[0]) || [];
  const ver = Number(col[0]) || 0;
  if (!ver) return { ver: 0, menu: null };
  return { ver, menu: JSON.parse(col.slice(1).join('')) };
}
async function writeMenu(menu) {
  const now = await readMenu();
  if (now.ver && now.ver !== S.ver) throw Object.assign(new Error('เมนูในชีตถูกแก้จากที่อื่นหลังจากเปิดหน้านี้ — โหลดใหม่แล้วแก้อีกครั้ง'), { conflict: true });
  if (!(await tabs()).includes('MenuData'))
    await send(base() + ':batchUpdate', 'POST', { requests: [{ addSheet: { properties: { title: 'MenuData' } } }] });
  const ver = Date.now(), json = JSON.stringify(menu), rows = [[String(ver)]];
  for (let i = 0; i < json.length; i += CHUNK) rows.push([json.slice(i, i + CHUNK)]);
  await send(base() + '/values:batchClear', 'POST', { ranges: ['MenuData!A:A'] });
  await send(base() + '/values/' + encodeURIComponent('MenuData!A1') + '?valueInputOption=RAW', 'PUT', { values: rows });
  return ver;
}

/* ---------- เมนู ---------- */
async function loadMenu(force) {
  if (S.loading || (!force && S.loadedFor === (st.demo ? 'demo' : st.sheetId))) return;
  S.loading = true; S.err = '';
  try {
    const r = st.demo ? { ver: Date.now(), menu: demoMenu() } : await readMenu();
    S.menu = r.menu; S.ver = r.ver; S.dirty = false; S.loadedFor = st.demo ? 'demo' : st.sheetId;
    if (S.menu) ['products', 'groups', 'choices', 'links', 'categoryOrder'].forEach(k => { S.menu[k] = S.menu[k] || []; });
  } catch (e) { S.err = e.message; }
  S.loading = false; M.render();
}
const products = () => (S.menu ? S.menu.products : []).slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
function cats() {
  const used = [...new Set(products().map(p => p.category))];
  return [...(S.menu.categoryOrder || []).filter(c => used.includes(c)), ...used.filter(c => !(S.menu.categoryOrder || []).includes(c))];
}
const groupsOf = p => S.menu.links.filter(l => l.productId === p.id).sort((a, b) => a.sortOrder - b.sortOrder)
  .map(l => S.menu.groups.find(g => g.id === l.groupId)).filter(Boolean);
const choicesOf = g => S.menu.choices.filter(c => c.groupId === g.id).sort((a, b) => a.sortOrder - b.sortOrder);
const priceText = p => p.openPrice ? 'กรอกราคาเอง' : B2(p.price);

function empty(msg) {
  return '<div class="empty">' + msg + '</div>';
}
function noMenuHTML() {
  if (S.loading || !S.loadedFor) return empty('กำลังโหลดเมนู…');
  if (S.err) return empty('โหลดเมนูไม่สำเร็จ<br><small>' + esc(S.err) + '</small><br><button type="button" class="btn sm" data-mm="reload">ลองใหม่</button>');
  return empty('ยังไม่มีเมนูในชีตของร้าน<br><small>ที่เครื่อง POS ไปที่ ตั้งค่า → <b>แก้เมนูผ่านเว็บ</b> → เปิด "รับเมนูที่แก้จากเว็บ" แล้วกด <b>ส่งเมนูขึ้นชีต</b> จากนั้นกดโหลดใหม่</small><br><button type="button" class="btn sm" data-mm="reload">โหลดใหม่</button>');
}

function vMenu(v) {
  loadMenu(false);
  if (!S.menu) { v.innerHTML = noMenuHTML(); return; }
  const list = products();
  let h = '<div class="dsub"><span>' + list.length + ' เมนู · บันทึกล่าสุด ' + esc(new Date(S.ver).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })) + '</span>' +
    '<span style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn sm" data-mm="add">＋ เพิ่มเมนู</button>' +
    '<button type="button" class="btn sm primary" data-mm="save"' + (S.dirty ? '' : ' disabled') + '>' + (S.dirty ? 'บันทึกและส่งไปเครื่อง POS' : 'บันทึกแล้ว') + '</button></span></div>';
  if (S.dirty) h += '<p class="muted" style="margin:0 0 12px">มีการแก้ที่ยังไม่บันทึก — กด "บันทึกและส่งไปเครื่อง POS" เครื่องจะได้เมนูใหม่ตอนซิงก์รอบถัดไป (หรือกด "ดึงเมนูตอนนี้" ที่เครื่อง)</p>';
  cats().forEach(c => {
    h += '<div class="card"><h3>' + esc(c) + '</h3><div class="mlist">' + list.filter(p => p.category === c).map(p =>
      '<button type="button" class="mrow" data-mm="edit" data-id="' + p.id + '"><span><b>' + esc(p.name) + '</b>' +
      (groupsOf(p).length ? '<small>' + esc(groupsOf(p).map(g => g.name).join(' · ')) + '</small>' : '') + '</span>' +
      '<span class="r">' + (p.active === false ? '<em class="tagm">ซ่อน</em> ' : '') + esc(priceText(p)) + '</span></button>').join('') + '</div></div>';
  });
  v.innerHTML = h;
}

function editDialog(p) {
  const isNew = !p;
  p = p || { id: 0, name: '', price: 0, category: cats()[0] || 'กาแฟ', active: true, openPrice: false, soldOut: false, sortOrder: 0 };
  const linked = new Set(S.menu.links.filter(l => l.productId === p.id).map(l => l.groupId));
  const d = $('dlg');
  d.innerHTML = '<form method="dialog" class="mform"><h3>' + (isNew ? 'เพิ่มเมนู' : 'แก้ไขเมนู') + '</h3>' +
    '<label>ชื่อเมนู<input class="field" name="name" required maxlength="60" value="' + esc(p.name) + '"></label>' +
    '<label class="chk"><input type="checkbox" name="openPrice"' + (p.openPrice ? ' checked' : '') + '> ขายแบบกรอกราคาเอง (ใส่ราคาตอนขาย)</label>' +
    '<label>ราคา (บาท)<input class="field" name="price" inputmode="decimal" value="' + (p.price || '') + '" placeholder="' + (p.openPrice ? 'ไม่บังคับ' : '') + '"></label>' +
    '<label>หมวดหมู่<input class="field" name="category" list="mcats" required value="' + esc(p.category) + '"></label>' +
    '<datalist id="mcats">' + cats().map(c => '<option value="' + esc(c) + '">').join('') + '</datalist>' +
    '<label class="chk"><input type="checkbox" name="active"' + (p.active !== false ? ' checked' : '') + '> แสดงในหน้าขาย</label>' +
    (S.menu.groups.length ? '<fieldset><legend>ตัวเลือกของเมนูนี้</legend>' + S.menu.groups.slice().sort((a, b) => a.sortOrder - b.sortOrder).map(g =>
      '<label class="chk"><input type="checkbox" name="g" value="' + g.id + '"' + (linked.has(g.id) ? ' checked' : '') + '> ' + esc(g.name) +
      ' <small class="muted">(' + esc(choicesOf(g).map(c => c.name).slice(0, 4).join(', ')) + ')</small></label>').join('') + '</fieldset>' : '') +
    '<p class="err" id="mf-err" hidden></p>' +
    '<div class="acts">' + (isNew ? '' : '<button type="button" class="btn ghost" data-mm="del" data-id="' + p.id + '" style="color:var(--bad,#b91c1c);margin-right:auto">ลบเมนู</button>') +
    '<button type="button" class="btn ghost" data-act="dlg-close">ยกเลิก</button><button type="submit" class="btn primary">ตกลง</button></div></form>';
  d.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target), err = $('mf-err');
    const name = String(f.get('name')).trim(), cat = String(f.get('category')).trim(), open = !!f.get('openPrice');
    const priceRaw = String(f.get('price')).trim(), price = priceRaw === '' ? 0 : Number(priceRaw);
    if (!name || !cat) { err.textContent = 'ใส่ชื่อและหมวดหมู่'; err.hidden = false; return; }
    if (isNaN(price) || price < 0 || (!open && priceRaw === '')) { err.textContent = 'ใส่ราคาให้ถูกต้อง'; err.hidden = false; return; }
    const m = S.menu;
    if (isNew) {
      p.id = Math.max(0, ...m.products.map(x => x.id)) + 1;
      p.sortOrder = Math.max(0, ...m.products.map(x => x.sortOrder || 0)) + 1;
      m.products.push(p);
    }
    Object.assign(p, { name, category: cat, price, openPrice: open, active: !!f.get('active') });
    if (!m.categoryOrder.includes(cat)) m.categoryOrder.push(cat);
    const want = f.getAll('g').map(Number);
    m.links = m.links.filter(l => l.productId !== p.id).concat(want.map((gid, i) => ({ productId: p.id, groupId: gid, sortOrder: i })));
    S.dirty = true; d.close(); M.render();
  };
  d.showModal();
}
function confirmInline(p) {
  const d = $('dlg');
  d.innerHTML = '<form method="dialog" class="mform"><h3>ลบ "' + esc(p.name) + '"?</h3><p class="muted">ยอดขายเก่าของเมนูนี้ยังอยู่ในรายงานตามเดิม</p>' +
    '<div class="acts"><button type="button" class="btn ghost" data-act="dlg-close">ยกเลิก</button><button type="button" class="btn primary" data-mm="del-yes" data-id="' + p.id + '">ลบ</button></div></form>';
  if (!d.open) d.showModal();
  return false;
}
async function saveMenu() {
  if (st.demo) { toast('โหมดตัวอย่าง — ไม่บันทึกจริง'); S.dirty = false; M.render(); return; }
  try {
    S.ver = await writeMenu(S.menu); S.dirty = false;
    toast('บันทึกเมนูแล้ว — เครื่อง POS จะได้เมนูใหม่ตอนซิงก์');
  } catch (e) {
    toast(e.message);
    if (e.conflict) { S.loadedFor = ''; await loadMenu(true); return; }
  }
  M.render();
}

/* ---------- บันทึกยอดขาย ---------- */
const lineKey = l => l.pid + '|' + l.price + '|' + l.options.map(o => o.c).join(',');
const subtotal = () => S.cart.reduce((a, l) => a + l.price * l.qty, 0);
const discount = () => Math.min(subtotal(), Math.max(0, Number(S.disc) || 0));
function addLine(l) {
  const k = lineKey(l), same = S.cart.find(x => lineKey(x) === k);
  if (same) same.qty += l.qty; else S.cart.push(l);
  M.render();
}
function nowLocal() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }

function vSale(v) {
  loadMenu(false);
  if (!S.when) S.when = nowLocal();
  const branches = st.branches.length ? st.branches : [MAIN_BRANCH];
  if (!S.branch || !branches.includes(S.branch)) S.branch = st.branch !== 'all' && branches.includes(st.branch) ? st.branch : branches[0];
  let h = '<div class="sale">';
  // เมนู
  h += '<div class="card"><h3>เลือกเมนู</h3>';
  if (S.menu) {
    const cs = ['ทั้งหมด', ...cats()];
    h += '<div class="seg wrap" style="margin-bottom:10px">' + cs.map(c => '<button type="button" data-mm="cat" data-v="' + esc(c) + '" aria-pressed="' + (S.cat === c) + '">' + esc(c) + '</button>').join('') + '</div>';
    h += '<div class="pgrid">' + products().filter(p => p.active !== false && (S.cat === 'ทั้งหมด' || p.category === S.cat)).map(p =>
      '<button type="button" class="pbtn" data-mm="pick" data-id="' + p.id + '"><b>' + esc(p.name) + '</b><span>' + esc(priceText(p)) + '</span></button>').join('') + '</div>';
  } else h += '<p class="muted">' + (S.loading || !S.loadedFor ? 'กำลังโหลดเมนู…' : 'ยังไม่มีเมนูในชีต — ใช้ "รายการอื่น" พิมพ์ชื่อและราคาเองได้') + '</p>';
  h += '<button type="button" class="btn sm" data-mm="custom" style="margin-top:10px">＋ รายการอื่น (พิมพ์ชื่อ/ราคาเอง)</button></div>';
  // บิล
  h += '<div class="card"><h3>บิล</h3>';
  if (!S.cart.length) h += '<p class="muted">ยังไม่มีรายการ — แตะเมนูทางซ้าย</p>';
  else h += '<div class="clist">' + S.cart.map((l, i) => '<div class="cline"><span><b>' + esc(l.name) + '</b>' + (l.options.length ? '<small>' + esc(l.options.map(o => o.n).join(', ')) + '</small>' : '') + '</span>' +
    '<span class="qty"><button type="button" data-mm="q" data-i="' + i + '" data-d="-1">−</button>' + l.qty + '<button type="button" data-mm="q" data-i="' + i + '" data-d="1">＋</button></span>' +
    '<span class="r">' + B2(l.price * l.qty) + '</span></div>').join('') + '</div>';
  h += '<div class="sform">' +
    '<label>ส่วนลด (บาท)<input class="field" id="s-disc" inputmode="decimal" value="' + esc(S.disc) + '" placeholder="0"></label>' +
    '<label>วันเวลาที่ขาย<input class="field" type="datetime-local" id="s-when" value="' + esc(S.when) + '" max="' + nowLocal() + '"></label>' +
    (branches.length > 1 ? '<label>สาขา<select class="field" id="s-branch">' + branches.map(b => '<option' + (b === S.branch ? ' selected' : '') + '>' + esc(b) + '</option>').join('') + '</select></label>' : '') +
    '</div><div class="seg" style="margin:10px 0">' + [['CASH', 'เงินสด'], ['PROMPTPAY', 'เงินโอน'], ['PLATFORM', 'Grab / LINE MAN']].map(([k, l]) =>
      '<button type="button" data-mm="method" data-v="' + k + '" aria-pressed="' + (S.method === k) + '">' + l + '</button>').join('') + '</div>';
  const total = subtotal() - discount();
  h += '<div class="stot"><span>รวม' + (discount() ? ' <small>(ลด ' + B2(discount()) + ')</small>' : '') + '</span><b>' + B2(total) + '</b></div>' +
    '<button type="button" class="btn primary lg" style="width:100%" data-mm="submit"' + (S.cart.length && !S.saving ? '' : ' disabled') + '>' + (S.saving ? 'กำลังบันทึก…' : 'บันทึกยอด ' + B2(total)) + '</button>' +
    '<p class="muted" style="font-size:13px;margin:8px 0 0">ยอดนี้จะเข้ารายงานทันที (ติดป้าย "คีย์จากเว็บ") · ไม่ตัดสต็อกวัตถุดิบในเครื่อง POS</p></div></div>';
  v.innerHTML = h;
}

function pickDialog(p) {
  const gs = groupsOf(p);
  if (!p.openPrice && !gs.length) return addLine({ pid: p.id, name: p.name, price: p.price, qty: 1, options: [] });
  const d = $('dlg');
  d.innerHTML = '<form method="dialog" class="mform"><h3>' + esc(p.name) + '</h3>' +
    (p.openPrice ? '<label>ราคา (บาท)<input class="field" name="price" inputmode="decimal" required value="' + (p.price || '') + '" autofocus></label>' : '') +
    gs.map(g => '<fieldset><legend>' + esc(g.name) + ' <small class="muted">' + (g.multi ? 'เลือกได้หลายอย่าง' : g.required ? 'เลือก 1' : 'ไม่บังคับ') + '</small></legend>' +
      choicesOf(g).map((c, i) => '<label class="chk"><input type="' + (g.multi ? 'checkbox' : 'radio') + '" name="g' + g.id + '" value="' + c.id + '"' +
        ((c.isDefault || (!g.multi && g.required && i === 0 && !choicesOf(g).some(x => x.isDefault))) ? ' checked' : '') + '> ' + esc(c.name) +
        (c.price ? ' <small class="muted">+' + B2(c.price) + '</small>' : '') + '</label>').join('') + '</fieldset>').join('') +
    '<label>จำนวน<input class="field" name="qty" type="number" min="1" max="99" value="1"></label>' +
    '<p class="err" id="pk-err" hidden></p><div class="acts"><button type="button" class="btn ghost" data-act="dlg-close">ยกเลิก</button><button type="submit" class="btn primary">เพิ่ม</button></div></form>';
  d.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target), err = $('pk-err');
    const base0 = p.openPrice ? Number(String(f.get('price')).trim()) : p.price;
    if (!(base0 > 0)) { err.textContent = 'ใส่ราคาให้ถูกต้อง'; err.hidden = false; return; }
    const options = [];
    for (const g of gs) {
      const picked = f.getAll('g' + g.id).map(Number);
      if (g.required && !picked.length) { err.textContent = 'เลือก' + g.name; err.hidden = false; return; }
      if (g.multi && g.maxSelect && picked.length > g.maxSelect) { err.textContent = g.name + ' เลือกได้สูงสุด ' + g.maxSelect; err.hidden = false; return; }
      choicesOf(g).filter(c => picked.includes(c.id)).forEach(c => options.push({ g: g.id, c: c.id, n: c.name, p: c.price }));
    }
    const qty = Math.max(1, Math.min(99, Number(f.get('qty')) || 1));
    d.close();
    addLine({ pid: p.id, name: p.name, price: base0 + options.reduce((a, o) => a + o.p, 0), qty, options });
  };
  d.showModal();
}
function customDialog() {
  const d = $('dlg');
  d.innerHTML = '<form method="dialog" class="mform"><h3>รายการอื่น</h3>' +
    '<label>ชื่อรายการ<input class="field" name="name" required maxlength="60" autofocus></label>' +
    '<label>ราคาต่อชิ้น (บาท)<input class="field" name="price" inputmode="decimal" required></label>' +
    '<label>จำนวน<input class="field" name="qty" type="number" min="1" max="99" value="1"></label>' +
    '<p class="err" id="cu-err" hidden></p><div class="acts"><button type="button" class="btn ghost" data-act="dlg-close">ยกเลิก</button><button type="submit" class="btn primary">เพิ่ม</button></div></form>';
  d.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target), name = String(f.get('name')).trim(), price = Number(String(f.get('price')).trim());
    if (!name || !(price > 0)) { const er = $('cu-err'); er.textContent = 'ใส่ชื่อและราคาให้ถูกต้อง'; er.hidden = false; return; }
    d.close(); addLine({ pid: 0, name, price, qty: Math.max(1, Math.min(99, Number(f.get('qty')) || 1)), options: [] });
  };
  d.showModal();
}

async function submitSale() {
  if (!S.cart.length || S.saving) return;
  const at = new Date(S.when || nowLocal());
  if (isNaN(at) || at.getTime() > Date.now() + 60e3) { toast('วันเวลาไม่ถูกต้อง'); return; }
  const sub = subtotal(), disc = discount(), total = Math.round((sub - disc) * 100) / 100;
  const ymd = at.getFullYear() + '-' + pad(at.getMonth() + 1) + '-' + pad(at.getDate());
  const hms = pad(at.getHours()) + ':' + pad(at.getMinutes()) + ':' + pad(at.getSeconds());
  const stamp = String(at.getFullYear()).slice(2) + pad(at.getMonth() + 1) + pad(at.getDate()) + '-' + pad(at.getHours()) + pad(at.getMinutes()) + pad(new Date().getSeconds());
  const key = 'web-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const number = 'W' + stamp;
  const optText = l => l.options.map(o => o.p ? o.n + ' +' + o.p : o.n).join(', ');
  const ord = {
    key, device: 'web', deviceName: 'คีย์จากเว็บ', number, date: ymd, time: hms, total, subtotal: sub, discount: disc,
    method: S.method, cashReceived: total, change: 0, voided: 'FALSE',
    items: S.cart.map(l => l.name + ' x' + l.qty + (l.options.length ? ' (' + l.options.map(o => o.n).join(', ') + ')' : '')).join(', '),
    createdAt: at.getTime(), updatedAt: Date.now(), channel: S.method === 'PLATFORM' ? 'GRAB' : 'STORE', platformRef: '',
    gp: 0, net: total, staff: 'เว็บ: ' + (st.email || 'เจ้าของร้าน'), branch: S.branch || MAIN_BRANCH,
  };
  // ส่วนลดเกลี่ยตามสัดส่วนในรายการ (ให้ยอดรายการรวมตรงกับบิล)
  const k = sub > 0 ? total / sub : 1;
  const items = S.cart.map(l => ({
    orderKey: key, device: 'web', number, date: ymd, name: l.name, qty: l.qty, unitPrice: l.price,
    lineTotal: Math.round(l.price * l.qty * k * 100) / 100, note: '', voided: 'FALSE', options: optText(l), unitCost: 0, branch: ord.branch,
  }));
  if (st.demo) { toast('โหมดตัวอย่าง — ไม่บันทึกจริง'); S.cart = []; S.disc = ''; M.render(); return; }
  S.saving = true; M.render();
  try {
    const hr = await M.api(base() + '/values:batchGet?ranges=' + encodeURIComponent('Orders!1:1') + '&ranges=' + encodeURIComponent('Items!1:1'));
    const head = i => ((hr.valueRanges[i].values || [])[0] || []).map(String);
    const oh = head(0), ih = head(1);
    if (!oh.includes('key') || !ih.includes('orderKey')) throw new Error('หัวตาราง Orders/Items ไม่ตรงรูปแบบของแอป');
    const row = (h, o) => h.map(c => o[c] !== undefined ? o[c] : '');
    const app = (tab, rows) => send(base() + '/values/' + encodeURIComponent(tab + '!A1') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', 'POST', { values: rows });
    await app('Orders', [row(oh, ord)]);
    await app('Items', items.map(i => row(ih, i)));
    S.cart = []; S.disc = ''; S.when = '';
    toast('บันทึกยอด ' + B2(total) + ' แล้ว (บิล ' + number + ')');
    M.loadData(true);
  } catch (e) { toast(e.message); }
  S.saving = false; M.render();
}

/* ---------- ตัวอย่าง ---------- */
function demoMenu() {
  const P = [['อเมริกาโน่', 65, 'กาแฟ'], ['ลาเต้', 70, 'กาแฟ'], ['คาปูชิโน่', 75, 'กาแฟ'], ['มัทฉะลาเต้', 85, 'ชา'], ['ชาไทย', 60, 'ชา'], ['ครัวซองต์', 75, 'เบเกอรี่'], ['เมล็ดกาแฟ (ชั่งขาย)', 0, 'ของฝาก']];
  return {
    categoryOrder: ['กาแฟ', 'ชา', 'เบเกอรี่', 'ของฝาก'],
    products: P.map(([name, price, category], i) => ({ id: i + 1, name, price, category, active: true, sortOrder: i, soldOut: false, openPrice: price === 0 })),
    groups: [{ id: 1, name: 'ความหวาน', required: true, multi: false, maxSelect: 0, sortOrder: 0 }, { id: 2, name: 'นม', required: true, multi: false, maxSelect: 0, sortOrder: 1 }],
    choices: [{ id: 1, groupId: 1, name: 'หวานปกติ', price: 0, isDefault: true, sortOrder: 0 }, { id: 2, groupId: 1, name: 'หวานน้อย', price: 0, sortOrder: 1 },
      { id: 3, groupId: 2, name: 'นมวัว', price: 0, isDefault: true, sortOrder: 0 }, { id: 4, groupId: 2, name: 'นมโอ๊ต', price: 15, sortOrder: 1 }],
    links: [{ productId: 2, groupId: 1, sortOrder: 0 }, { productId: 2, groupId: 2, sortOrder: 1 }, { productId: 4, groupId: 1, sortOrder: 0 }],
    ingredients: [], recipe: [],
  };
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-mm]'); if (!t) return;
  const a = t.dataset.mm, id = Number(t.dataset.id);
  if (a === 'reload') { S.loadedFor = ''; loadMenu(true); }
  else if (a === 'add') editDialog(null);
  else if (a === 'edit') editDialog(S.menu.products.find(p => p.id === id));
  else if (a === 'del') confirmInline(S.menu.products.find(p => p.id === id));
  else if (a === 'del-yes') {
    const m = S.menu; m.products = m.products.filter(p => p.id !== id); m.links = m.links.filter(l => l.productId !== id);
    m.recipe = (m.recipe || []).filter(r => r.productId !== id); S.dirty = true; $('dlg').close(); M.render();
  }
  else if (a === 'save') saveMenu();
  else if (a === 'cat') { S.cat = t.dataset.v; M.render(); }
  else if (a === 'pick') pickDialog(S.menu.products.find(p => p.id === id));
  else if (a === 'custom') customDialog();
  else if (a === 'q') { const l = S.cart[+t.dataset.i]; l.qty += +t.dataset.d; if (l.qty <= 0) S.cart.splice(+t.dataset.i, 1); M.render(); }
  else if (a === 'method') { S.method = t.dataset.v; M.render(); }
  else if (a === 'submit') submitSale();
});
document.addEventListener('change', e => {
  if (e.target.id === 's-disc') { S.disc = e.target.value.replace(/[^\d.]/g, ''); M.render(); }
  else if (e.target.id === 's-when') S.when = e.target.value;
  else if (e.target.id === 's-branch') S.branch = e.target.value;
});
window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });

M.views = Object.assign(M.views || {}, { menu: vMenu, sale: vSale });
})();
