/* Roses CRM - bản đầu, chạy thử trên trình duyệt (dữ liệu lưu trong máy).
   Khi nối Supabase, chỉ cần thay phần "Kho dữ liệu" bên dưới. */
(function () {
  'use strict';

  var STAGES = ['Tiềm năng', 'Đã liên hệ', 'Quan tâm', 'Báo giá', 'Đã mua', 'Khách cũ', 'Không phù hợp'];
  var KINDS = ['Gọi', 'Ghé thăm', 'Zalo', 'Báo giá', 'Khác'];
  var USERS = [
    { id: 'ql', name: 'Quản lý', role: 'manager' },
    { id: 'nv1', name: 'Nhân viên 1', role: 'staff' },
    { id: 'nv2', name: 'Nhân viên 2', role: 'staff' }
  ];
  var SHOW_STAGES = false; // false = ẩn giai đoạn bán hàng khỏi giao diện (dữ liệu vẫn giữ)
  var RECARE_DAYS = 30; // chu kỳ nhắc chăm sóc lại khách đã mua
  var KEY = 'rosescrm.v1', SKEY = 'rosescrm.user';

  var CFG = window.ROSES_CONFIG || {};
  var REMOTE = !!(CFG.supabaseUrl && CFG.supabaseAnonKey);
  var BASE = (CFG.supabaseUrl || '').replace(/\/+$/, '');
  var session = null; // { access, refresh, exp, uid }

  var db = null, me = null, pos = null;
  var ui = { q: '', type: '', stage: '', assignee: '', minScore: 0, sort: 'name', near: false };
  var mem = {}; // dự phòng nếu không ghi được localStorage

  /* ---------- Kho dữ liệu (local) ---------- */
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return mem[k] || null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { mem[k] = v; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { delete mem[k]; } }
  function save(c) {
    if (!REMOTE) { lsSet(KEY, JSON.stringify(db)); return; }
    if (c) syncCustomer(c).catch(function (e) { toast('Lỗi lưu: ' + e.message); });
  }

  /* ---------- Kết nối Supabase (không dùng thư viện ngoài, nhẹ cho iPad cũ) ---------- */
  function loadSession() { try { session = JSON.parse(lsGet('rosescrm.session') || 'null'); } catch (e) { session = null; } }
  function storeSession(j) {
    session = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (j.expires_in - 60) * 1000, uid: j.user.id };
    lsSet('rosescrm.session', JSON.stringify(session));
  }
  function authCall(path, body) {
    return fetch(BASE + '/auth/v1/' + path, { method: 'POST', headers: { apikey: CFG.supabaseAnonKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error_description || j.msg || 'Đăng nhập thất bại'); return j; }); });
  }
  function freshToken() {
    if (!session) return Promise.reject(new Error('Chưa đăng nhập'));
    if (Date.now() < session.exp) return Promise.resolve(session.access);
    return authCall('token?grant_type=refresh_token', { refresh_token: session.refresh }).then(function (j) { storeSession(j); return session.access; });
  }
  function rest(method, path, body, prefer) {
    return freshToken().then(function (tok) {
      var h = { apikey: CFG.supabaseAnonKey, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
      if (prefer) h.Prefer = prefer;
      return fetch(BASE + '/rest/v1/' + path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined });
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(r.status === 401 ? 'Phiên đăng nhập hết hạn' : (t.slice(0, 120) || r.status)); });
      return r.status === 204 ? null : r.text().then(function (t) { return t ? JSON.parse(t) : null; });
    });
  }
  function nul(v) { return v === '' || v === undefined ? null : v; }
  function syncCustomer(c) {
    var row = { id: c.id, name: c.name, type: nul(c.type), address: nul(c.address), phone: nul(c.phone), email: nul(c.email), website: nul(c.website), score: c.score, source: nul(c.source), stage: c.stage, assignee: nul(c.assignee), notes: nul(c.notes), lat: c.lat, lng: c.lng, geo: nul(c.geo) };
    var up = 'resolution=merge-duplicates,return=minimal';
    return rest('POST', 'customers?on_conflict=id', [row], up).then(function () {
      var ps = [];
      if ((c.tasks || []).length) ps.push(rest('POST', 'tasks?on_conflict=id', c.tasks.map(function (t) { return { id: t.id, customer_id: c.id, body: t.text, due: t.due, assignee: nul(t.assignee), done: !!t.done, auto: !!t.auto }; }), up));
      if ((c.interactions || []).length) ps.push(rest('POST', 'interactions?on_conflict=id', c.interactions.map(function (i) { return { id: i.id, customer_id: c.id, kind: i.kind, body: i.text, by_user: nul(i.by), lat: i.lat == null ? null : i.lat, lng: i.lng == null ? null : i.lng, created_at: new Date(i.ts).toISOString() }; }), up));
      if ((c.keyAccounts || []).length) ps.push(rest('POST', 'key_accounts?on_conflict=id', c.keyAccounts.map(function (k) { return { id: k.id, customer_id: c.id, full_name: nul(k.name), job_title: nul(k.role), phone: nul(k.phone), zalo: nul(k.zalo), email: nul(k.email), note: nul(k.note) }; }), up));
      return Promise.all(ps);
    });
  }
  function loadRemote() {
    var get = function (t, q) { return rest('GET', t + '?select=*' + (q || '')); };
    return Promise.all([get('profiles'), get('customers', '&order=name'), get('key_accounts'), get('interactions', '&order=created_at'), get('tasks')]).then(function (r) {
      USERS = r[0].map(function (p) { return { id: p.id, name: p.full_name, role: p.role }; });
      me = USERS.filter(function (u) { return u.id === session.uid; })[0] || null;
      if (!me) throw new Error('Tài khoản chưa được thiết lập vai trò. Nhờ quản trị thêm vào bảng profiles.');
      var by = function (arr) { var m = {}; arr.forEach(function (x) { (m[x.customer_id] = m[x.customer_id] || []).push(x); }); return m; };
      var ka = by(r[2]), it = by(r[3]), tk = by(r[4]);
      db = { customers: r[1].map(function (c) {
        return { id: c.id, name: c.name, type: c.type || '', address: c.address || '', phone: c.phone || '', email: c.email || '', website: c.website || '', score: c.score, source: c.source || '', stage: c.stage, assignee: c.assignee || '', notes: c.notes || '', lat: c.lat, lng: c.lng, geo: c.geo || '',
          keyAccounts: (ka[c.id] || []).map(function (k) { return { id: k.id, name: k.full_name || '', role: k.job_title || '', phone: k.phone || '', zalo: k.zalo || '', email: k.email || '', note: k.note || '' }; }),
          interactions: (it[c.id] || []).map(function (i) { return { id: i.id, kind: i.kind, text: i.body || '', by: i.by_user || '', ts: Date.parse(i.created_at), lat: i.lat, lng: i.lng }; }),
          tasks: (tk[c.id] || []).map(function (t) { return { id: t.id, text: t.body, due: t.due, assignee: t.assignee || '', done: t.done, auto: t.auto }; }) };
      }) };
    });
  }
  function signIn(email, pw) {
    return authCall('token?grant_type=password', { email: email, password: pw }).then(function (j) { storeSession(j); return loadRemote(); });
  }
  function signOut() { session = null; me = null; db = null; lsDel('rosescrm.session'); }
  function loadDb() {
    if (REMOTE) return session ? loadRemote() : Promise.resolve();
    var raw = lsGet(KEY);
    if (raw) { try { db = JSON.parse(raw); return Promise.resolve(); } catch (e) { /* bỏ qua */ } }
    return fetch('data/customers.json').then(function (r) { return r.json(); }).then(function (list) {
      db = { customers: list }; save();
    });
  }

  /* ---------- Tiện ích ---------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  function ymd(d) { var m = d.getMonth() + 1, day = d.getDate(); return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day; }
  function todayStr() { return ymd(new Date()); }
  function addDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return ymd(d); }
  function fmtDate(s) { if (!s) return ''; var p = s.slice(0, 10).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function fmtTs(ts) { var d = new Date(ts); return fmtDate(ymd(d)) + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function userName(id) { var u = USERS.filter(function (x) { return x.id === id; })[0]; return u ? u.name : 'Chưa giao'; }
  function isMgr() { return me && me.role === 'manager'; }
  function stars(n) { n = n || 0; return '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n); }
  function toast(msg) { var t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 2200); }
  function dist(a, b) {
    var R = 6371, rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }
  function distOf(c) { return pos && c.lat != null ? dist(pos, c) : null; }
  function fmtKm(k) { return k == null ? '' : (k < 1 ? Math.round(k * 1000) + ' m' : k.toFixed(1) + ' km'); }
  function findC(id) { return db.customers.filter(function (c) { return c.id === id; })[0]; }
  function visible() { return db.customers.filter(function (c) { return isMgr() || c.assignee === me.id; }); }
  function mapLink(c) {
    var q = c.lat != null ? c.lat + ',' + c.lng : encodeURIComponent(c.name + ' ' + c.address);
    return 'https://www.google.com/maps/search/?api=1&query=' + q;
  }
  function telLink(p) { return 'tel:' + String(p).split('/')[0].replace(/[^\d+]/g, ''); }

  /* ---------- Việc cần làm ---------- */
  function allTasks() {
    var out = [];
    visible().forEach(function (c) { (c.tasks || []).forEach(function (t) { out.push({ t: t, c: c }); }); });
    return out;
  }
  function pendingTasks() {
    return allTasks().filter(function (x) { return !x.t.done && (isMgr() || x.t.assignee === me.id || x.c.assignee === me.id); });
  }
  function overdueCount() { var d = todayStr(); return pendingTasks().filter(function (x) { return x.t.due <= d; }).length; }
  function addTask(c, text, due, assignee) {
    c.tasks = c.tasks || [];
    c.tasks.push({ id: uid(), text: text, due: due, assignee: assignee || c.assignee || me.id, done: false });
  }
  function setStage(c, stage) {
    c.stage = stage;
    if ((stage === 'Đã mua' || stage === 'Khách cũ') && !(c.tasks || []).some(function (t) { return !t.done && t.auto; })) {
      addTask(c, 'Chăm sóc lại khách', addDays(RECARE_DAYS));
      c.tasks[c.tasks.length - 1].auto = true;
    }
  }

  /* ---------- Giao diện chung ---------- */
  var TABS = [['today', 'Hôm nay', '📅'], ['customers', 'Khách', '🌹'], ['pipeline', 'Giai đoạn', '📊'], ['reports', 'Báo cáo', '📈'], ['settings', 'Cài đặt', '⚙️']];
  function shell(title, body, backTo) {
    var route = (location.hash.replace('#/', '').split('/')[0]) || 'today';
    var n = overdueCount();
    var tabs = TABS.filter(function (t) { return (isMgr() || t[0] !== 'reports') && (SHOW_STAGES || t[0] !== 'pipeline'); }).map(function (t) {
      return '<a href="#/' + t[0] + '" class="' + (route === t[0] ? 'on' : '') + '"><b>' + t[2] + '</b>' + t[1] + (t[0] === 'today' && n ? ' <span class="badge">' + n + '</span>' : '') + '</a>';
    }).join('');
    return '<header class="top">' + (backTo ? '<a class="btn alt sm" href="' + backTo + '">‹ Quay lại</a>' : '') +
      '<h1>' + esc(title) + '</h1><div class="who">' + esc(me.name) + '<br><a href="#" data-act="logout">Đổi người dùng</a></div></header>' +
      (REMOTE ? '' : '<div class="demo">Chế độ thử nghiệm: dữ liệu chỉ lưu trong máy này. Khi nối máy chủ, các iPad sẽ dùng chung dữ liệu.</div>') +
      body + '<nav class="tabs">' + tabs + '</nav>';
  }

  /* ---------- Màn hình: đăng nhập ---------- */
  function viewLogin() {
    if (REMOTE) return '<div class="login"><h1>🌹 Roses CRM</h1><p class="mut">Hoa hồng ngoại thất Bảo Lộc</p><form data-form="login"><label style="text-align:left">Email</label><input id="l-email" type="email" autocomplete="username" required><label style="text-align:left">Mật khẩu</label><input id="l-pw" type="password" autocomplete="current-password" required><button class="btn" type="submit" style="margin-top:12px">Đăng nhập</button></form><p id="l-err" class="mut" style="color:var(--bad)"></p></div>';
    return '<div class="login"><h1>🌹 Roses CRM</h1><p class="mut">Hoa hồng ngoại thất Bảo Lộc</p><div class="demo">Chế độ thử nghiệm: chọn vai trò để xem thử.</div>' +
      USERS.map(function (u) { return '<button class="btn' + (u.role === 'staff' ? ' alt' : '') + '" data-act="login" data-id="' + u.id + '">' + esc(u.name) + (u.role === 'manager' ? ' (xem tất cả)' : ' (chỉ khách được giao)') + '</button>'; }).join('') + '</div>';
  }

  /* ---------- Màn hình: hôm nay ---------- */
  function taskRow(x) {
    var late = x.t.due < todayStr();
    return '<div class="task' + (late ? ' late' : '') + '"><button class="chk" data-act="done" data-c="' + x.c.id + '" data-t="' + x.t.id + '" aria-label="Xong">✓</button>' +
      '<div class="grow"><a href="#/c/' + x.c.id + '"><b>' + esc(x.c.name) + '</b></a><div>' + esc(x.t.text) + '</div>' +
      '<div class="mut"><span class="when">' + (late ? 'Quá hạn ' : '') + fmtDate(x.t.due) + '</span> · ' + esc(userName(x.t.assignee)) + '</div></div>' +
      (x.c.phone ? '<a class="btn sm" href="' + telLink(x.c.phone) + '">Gọi</a>' : '') + '</div>';
  }
  function viewToday() {
    var d = todayStr(), week = addDays(7);
    var p = pendingTasks().sort(function (a, b) { return a.t.due < b.t.due ? -1 : 1; });
    var due = p.filter(function (x) { return x.t.due <= d; }), soon = p.filter(function (x) { return x.t.due > d && x.t.due <= week; });
    var body = '<div class="card"><h2>Cần làm hôm nay (' + due.length + ')</h2>' + (due.length ? due.map(taskRow).join('') : '<p class="mut">Không có việc đến hạn. Tốt lắm!</p>') + '</div>' +
      '<div class="card"><h2>7 ngày tới (' + soon.length + ')</h2>' + (soon.length ? soon.map(taskRow).join('') : '<p class="mut">Chưa có lịch hẹn.</p>') + '</div>';
    var v = visible();
    body += '<div class="card"><h2>Tóm tắt</h2><div class="row"><div class="grow"><div class="stat">' + v.length + '</div><div class="mut">khách ' + (isMgr() ? 'tổng cộng' : 'được giao') + '</div></div>' +
      '<div class="grow"><div class="stat">' + v.filter(function (c) { return !(c.interactions || []).length; }).length + '</div><div class="mut">chưa liên hệ lần nào</div></div>' +
      '<div class="grow"><div class="stat">' + due.length + '</div><div class="mut">việc đến hạn</div></div></div></div>';
    return shell('Hôm nay', body);
  }

  /* ---------- Màn hình: danh sách khách ---------- */
  function filtered() {
    var q = ui.q.trim().toLowerCase();
    var list = visible().filter(function (c) {
      if (q && (c.name + ' ' + c.address + ' ' + c.phone + ' ' + c.type).toLowerCase().indexOf(q) < 0) return false;
      if (ui.type && c.type !== ui.type) return false;
      if (ui.stage && c.stage !== ui.stage) return false;
      if (ui.assignee === '_none' ? c.assignee : (ui.assignee && c.assignee !== ui.assignee)) return false;
      if (ui.minScore && (c.score || 0) < ui.minScore) return false;
      return true;
    });
    list.sort(function (a, b) {
      if (ui.near && pos) { var da = distOf(a), db2 = distOf(b); if (da == null) return 1; if (db2 == null) return -1; return da - db2; }
      if (ui.sort === 'score') return (b.score || 0) - (a.score || 0) || a.name.localeCompare(b.name, 'vi');
      return a.name.localeCompare(b.name, 'vi');
    });
    return list;
  }
  function opts(arr, sel, first) {
    return (first != null ? '<option value="">' + first + '</option>' : '') + arr.map(function (x) { var v = Array.isArray(x) ? x[0] : x, l = Array.isArray(x) ? x[1] : x; return '<option value="' + esc(v) + '"' + (v === sel ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('');
  }
  function custCard(c) {
    var d = distOf(c);
    return '<a class="card cust" href="#/c/' + c.id + '"><div class="row"><h3 class="grow">' + esc(c.name) + '</h3><span class="score">' + stars(c.score) + '</span></div>' +
      '<div><span class="pill">' + esc(c.type) + '</span>' + (SHOW_STAGES ? '<span class="pill ' + (c.stage === 'Đã mua' ? 'g' : (c.stage === 'Tiềm năng' ? '' : 'o')) + '">' + esc(c.stage) + '</span>' : '') + '</div>' +
      '<div class="mut">' + esc(c.address) + '</div><div class="mut">' + (c.phone ? '📞 ' + esc(c.phone) : 'Chưa có SĐT') + (d != null ? ' · ' + fmtKm(d) : '') + (isMgr() ? ' · ' + esc(userName(c.assignee)) : '') + '</div></a>';
  }
  function viewCustomers() {
    var list = filtered();
    var types = []; visible().forEach(function (c) { if (types.indexOf(c.type) < 0) types.push(c.type); }); types.sort();
    var f = '<input id="q" type="search" placeholder="Tìm tên, địa chỉ, số điện thoại..." value="' + esc(ui.q) + '" data-f="q">' +
      '<div class="filters"><select data-f="type">' + opts(types, ui.type, 'Mọi loại') + '</select>' +
      (SHOW_STAGES ? '<select data-f="stage">' + opts(STAGES, ui.stage, 'Mọi giai đoạn') + '</select>' : '') +
      (isMgr() ? '<select data-f="assignee">' + opts([['_none', 'Chưa giao']].concat(USERS.filter(function (u) { return u.role === 'staff'; }).map(function (u) { return [u.id, u.name]; })), ui.assignee, 'Mọi người phụ trách') + '</select>' : '') +
      '<select data-f="minScore">' + opts([['0', 'Mọi điểm'], ['3', 'Từ 3 sao'], ['4', 'Từ 4 sao'], ['5', '5 sao']], String(ui.minScore), null) + '</select>' +
      '<select data-f="sort">' + opts([['name', 'Xếp theo tên'], ['score', 'Xếp theo điểm']], ui.sort, null) + '</select>' +
      '<button class="btn alt" data-act="near">' + (ui.near ? '✓ Gần tôi' : '📍 Gần tôi') + '</button></div>' +
      '<div class="row" style="margin-bottom:12px"><span class="mut grow">' + list.length + ' khách</span><button class="btn sm" data-act="addcust">+ Thêm khách</button></div>';
    return shell('Khách hàng', f + '<div class="grid">' + list.map(custCard).join('') + '</div>' + (list.length ? '' : '<p class="mut">Không có khách phù hợp.' + (!isMgr() ? ' Nhờ quản lý giao khách cho bạn.' : '') + '</p>'));
  }

  /* ---------- Màn hình: chi tiết khách ---------- */
  function viewDetail(id) {
    var c = findC(id);
    if (!c || !(isMgr() || c.assignee === me.id)) return shell('Không tìm thấy', '<p>Khách không tồn tại hoặc không được giao cho bạn.</p>', '#/customers');
    var geo = c.lat != null ? (c.geo === 'approx' ? 'Vị trí xấp xỉ' : 'Đã có vị trí') : 'Chưa có vị trí';
    var h = '<div class="card"><div class="row"><div class="grow"><span class="pill">' + esc(c.type) + '</span> <span class="score">' + stars(c.score) + '</span></div><button class="btn alt sm" data-act="editcust" data-id="' + c.id + '">Sửa</button></div>' +
      '<p>' + esc(c.address) + '</p><div class="row">' +
      (c.phone ? '<a class="btn" href="' + telLink(c.phone) + '">📞 Gọi</a>' : '') +
      '<a class="btn alt" target="_blank" rel="noopener" href="' + mapLink(c) + '">🧭 Chỉ đường</a>' +
      '<button class="btn alt" data-act="visit" data-id="' + c.id + '">✅ Đã ghé</button></div>' +
      '<p class="mut">' + (c.phone ? 'SĐT: ' + esc(c.phone) + '<br>' : '') + (c.email ? 'Email: ' + esc(c.email) + '<br>' : '') + (c.website ? 'Web: ' + esc(c.website) + '<br>' : '') + 'Nguồn: ' + esc(c.source) + '<br>' + geo +
      (c.lat != null ? ' (' + c.lat.toFixed(5) + ', ' + c.lng.toFixed(5) + ')' : '') + ' · <a href="#" data-act="setpos" data-id="' + c.id + '">Đặt vị trí = chỗ tôi đang đứng</a></p></div>';
    h += '<div class="card"><div class="row">' + (SHOW_STAGES ? '<div class="grow"><label>Giai đoạn</label><select data-act="stage" data-id="' + c.id + '">' + opts(STAGES, c.stage, null) + '</select></div>' : '') +
      (isMgr() ? '<div class="grow"><label>Người phụ trách</label><select data-act="assign" data-id="' + c.id + '">' + opts([['', 'Chưa giao']].concat(USERS.filter(function (u) { return u.role === 'staff'; }).map(function (u) { return [u.id, u.name]; })), c.assignee, null) + '</select></div>' : '') + '</div>' +
      '<label>Ghi chú</label><textarea data-act="notes" data-id="' + c.id + '">' + esc(c.notes) + '</textarea></div>';
    var ka = c.keyAccounts || [];
    h += '<div class="card"><details><summary>Key account (' + ka.length + ')</summary>' + ka.map(function (k, i) {
      return '<div class="task"><div class="grow"><b>' + esc(k.name || '(chưa có tên)') + '</b> ' + esc(k.role || '') + '<div class="mut">' + [k.phone && 'SĐT ' + k.phone, k.zalo && 'Zalo ' + k.zalo, k.email].filter(Boolean).map(esc).join(' · ') + '</div>' + (k.note ? '<div class="mut">' + esc(k.note) + '</div>' : '') + '</div>' +
        (k.phone ? '<a class="btn sm" href="' + telLink(k.phone) + '">Gọi</a>' : '') + '<button class="btn alt sm" data-act="editka" data-id="' + c.id + '" data-i="' + i + '">Sửa</button></div>';
    }).join('') + '<button class="btn alt sm" data-act="editka" data-id="' + c.id + '" data-i="-1">+ Thêm key account</button></details></div>';
    var tasks = (c.tasks || []).slice().sort(function (a, b) { return a.done - b.done || (a.due < b.due ? -1 : 1); });
    h += '<div class="card"><h2>Nhắc lịch</h2>' + (tasks.length ? tasks.map(function (t) {
      return '<div class="task' + (!t.done && t.due < todayStr() ? ' late' : '') + '"><button class="chk" data-act="done" data-c="' + c.id + '" data-t="' + t.id + '">' + (t.done ? '✓' : '') + '</button><div class="grow" style="' + (t.done ? 'text-decoration:line-through;color:#999' : '') + '">' + esc(t.text) + '<div class="mut"><span class="when">' + fmtDate(t.due) + '</span> · ' + esc(userName(t.assignee)) + '</div></div></div>';
    }).join('') : '<p class="mut">Chưa có nhắc lịch.</p>') +
      '<div class="row" style="margin-top:8px"><input id="tt" class="grow" placeholder="Nội dung nhắc, ví dụ: Gọi báo giá" style="flex:2"><input id="td" type="date" value="' + addDays(3) + '" style="flex:1"><button class="btn" data-act="addtask" data-id="' + c.id + '">Thêm</button></div></div>';
    var its = (c.interactions || []).slice().reverse();
    h += '<div class="card"><h2>Lịch sử liên hệ</h2><div class="row"><select id="ik" style="flex:1">' + opts(KINDS, 'Gọi', null) + '</select><input id="it" class="grow" placeholder="Nội dung trao đổi" style="flex:3"><button class="btn" data-act="addint" data-id="' + c.id + '">Lưu</button></div>' +
      '<div class="tl" style="margin-top:12px">' + (its.length ? its.map(function (i) { return '<div class="it"><b>' + esc(i.kind) + '</b> <span class="mut">' + fmtTs(i.ts) + ' · ' + esc(userName(i.by)) + (i.lat != null ? ' · 📍' : '') + '</span><div>' + esc(i.text) + '</div></div>'; }).join('') : '<p class="mut">Chưa có lịch sử.</p>') + '</div></div>';
    if (isMgr()) h += '<button class="btn bad" data-act="delcust" data-id="' + c.id + '">Xóa khách này</button>';
    return shell(c.name, h, '#/customers');
  }

  /* ---------- Giai đoạn, báo cáo, cài đặt ---------- */
  function viewPipeline() {
    var v = visible();
    var cols = STAGES.map(function (s) {
      var l = v.filter(function (c) { return c.stage === s; });
      return '<div class="col"><h3>' + esc(s) + ' (' + l.length + ')</h3>' + l.slice(0, 30).map(function (c) { return '<a class="card cust" href="#/c/' + c.id + '"><b>' + esc(c.name) + '</b><div class="mut">' + esc(c.type) + '</div></a>'; }).join('') + (l.length > 30 ? '<p class="mut">và ' + (l.length - 30) + ' khách nữa, xem ở tab Khách</p>' : '') + '</div>';
    }).join('');
    return shell('Giai đoạn bán hàng', '<div class="cols">' + cols + '</div>');
  }
  function viewReports() {
    if (!isMgr()) return shell('Báo cáo', '<p>Chỉ quản lý xem được báo cáo.</p>');
    var c = db.customers, wk = Date.now() - 7 * 864e5, ints = [];
    c.forEach(function (x) { (x.interactions || []).forEach(function (i) { ints.push(i); }); });
    var week = ints.filter(function (i) { return i.ts >= wk; });
    var late = 0; c.forEach(function (x) { (x.tasks || []).forEach(function (t) { if (!t.done && t.due < todayStr()) late++; }); });
    var bought = c.filter(function (x) { return x.stage === 'Đã mua' || x.stage === 'Khách cũ'; }).length;
    var contacted = c.filter(function (x) { return x.stage !== 'Tiềm năng'; }).length;
    var h = '<div class="grid"><div class="card"><div class="stat">' + c.length + '</div><div class="mut">tổng khách</div></div>' +
      '<div class="card"><div class="stat">' + week.length + '</div><div class="mut">lần liên hệ trong 7 ngày</div></div>' +
      '<div class="card"><div class="stat">' + late + '</div><div class="mut">việc quá hạn</div></div>' +
      (SHOW_STAGES ? '<div class="card"><div class="stat">' + (contacted ? Math.round(bought * 100 / contacted) : 0) + '%</div><div class="mut">đã mua / đã liên hệ</div></div>' : '<div class="card"><div class="stat">' + c.filter(function (x) { return !(x.interactions || []).length; }).length + '</div><div class="mut">khách chưa liên hệ lần nào</div></div>') + '</div>';
    if (SHOW_STAGES) h += '<div class="card"><h2>Theo giai đoạn</h2>' + STAGES.map(function (s) { return '<div class="row"><span class="grow">' + esc(s) + '</span><b>' + c.filter(function (x) { return x.stage === s; }).length + '</b></div>'; }).join('') + '</div>';
    h += '<div class="card"><h2>Theo người phụ trách</h2>' + [{ id: '', name: 'Chưa giao' }].concat(USERS.filter(function (u) { return u.role === 'staff'; })).map(function (u) {
      return '<div class="row"><span class="grow">' + esc(u.name) + '</span><b>' + c.filter(function (x) { return (x.assignee || '') === u.id; }).length + '</b> khách · <b>' + week.filter(function (i) { return i.by === u.id; }).length + '</b> liên hệ/tuần</div>';
    }).join('') + '</div>';
    return shell('Báo cáo', h);
  }
  function viewSettings() {
    var h = '';
    if (isMgr()) {
      var none = db.customers.filter(function (c) { return !c.assignee; }).length;
      h += '<div class="card"><h2>Giao khách</h2><p class="mut">' + none + ' khách chưa giao. Chia đều cho nhân viên theo thứ tự danh sách.</p><button class="btn" data-act="autoassign">Chia đều khách chưa giao</button></div>' +
        '<div class="card"><h2>Dữ liệu</h2><div class="row"><button class="btn alt" data-act="export">Xuất CSV</button>' + (REMOTE ? '' : '<button class="btn bad" data-act="reset">Đặt lại dữ liệu mẫu</button>') + '</div></div>';
    }
    h += '<div class="card"><h2>Ứng dụng</h2><p class="mut">Chu kỳ nhắc chăm sóc lại khách đã mua: ' + RECARE_DAYS + ' ngày.<br>Để cài lên màn hình chính iPad: mở bằng Safari, bấm nút Chia sẻ, chọn "Thêm vào Màn hình chính".</p></div>';
    return shell('Cài đặt', h);
  }

  /* ---------- Form dạng cửa sổ ---------- */
  function modal(html) { var m = $('#modal'); m.innerHTML = '<div class="box">' + html + '</div>'; m.hidden = false; }
  function closeModal() { $('#modal').hidden = true; }
  function field(id, label, val, type) { return '<label>' + label + '</label><input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val) + '">'; }
  function custForm(c) {
    var n = !c;
    c = c || { name: '', type: '', address: '', phone: '', email: '', website: '', score: 3, lat: null, lng: null };
    modal('<h2>' + (n ? 'Thêm khách' : 'Sửa khách') + '</h2>' + field('f-name', 'Tên', c.name) + field('f-type', 'Loại địa điểm (ví dụ: Homestay, Cà phê)', c.type) + field('f-addr', 'Địa chỉ', c.address) +
      field('f-phone', 'Điện thoại', c.phone, 'tel') + field('f-email', 'Email', c.email, 'email') + field('f-web', 'Website', c.website) +
      '<label>Độ tin cậy (1-5)</label><select id="f-score">' + opts([1, 2, 3, 4, 5].map(function (x) { return [String(x), x + ' sao']; }), String(c.score || 3), null) + '</select>' +
      '<div class="row"><div class="grow">' + field('f-lat', 'Vĩ độ', c.lat == null ? '' : c.lat) + '</div><div class="grow">' + field('f-lng', 'Kinh độ', c.lng == null ? '' : c.lng) + '</div></div>' +
      '<div class="row" style="margin-top:12px"><button class="btn" data-act="savecust" data-id="' + (n ? '' : c.id) + '">Lưu</button><button class="btn alt" data-act="close">Hủy</button></div>');
  }
  function kaForm(c, i) {
    var k = i >= 0 ? c.keyAccounts[i] : { name: '', role: '', phone: '', zalo: '', email: '', note: '' };
    modal('<h2>Key account</h2>' + field('k-name', 'Họ tên', k.name) + field('k-role', 'Chức vụ', k.role) + field('k-phone', 'Điện thoại', k.phone, 'tel') + field('k-zalo', 'Zalo', k.zalo) + field('k-email', 'Email', k.email, 'email') +
      '<label>Ghi chú</label><textarea id="k-note">' + esc(k.note) + '</textarea><div class="row" style="margin-top:12px"><button class="btn" data-act="saveka" data-id="' + c.id + '" data-i="' + i + '">Lưu</button>' +
      (i >= 0 ? '<button class="btn bad" data-act="delka" data-id="' + c.id + '" data-i="' + i + '">Xóa</button>' : '') + '<button class="btn alt" data-act="close">Hủy</button></div>');
  }

  /* ---------- Định vị ---------- */
  function locate(cb) {
    if (!navigator.geolocation) { toast('Thiết bị không hỗ trợ định vị'); return; }
    navigator.geolocation.getCurrentPosition(function (p) { pos = { lat: p.coords.latitude, lng: p.coords.longitude }; cb(pos); },
      function () { toast('Không lấy được vị trí. Hãy cho phép định vị cho Safari.'); }, { enableHighAccuracy: true, timeout: 15000 });
  }

  /* ---------- Xử lý bấm ---------- */
  function val(id) { return ($('#' + id) || {}).value || ''; }
  function csvCell(v) { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }

  var actions = {
    login: function (el) { me = USERS.filter(function (u) { return u.id === el.dataset.id; })[0]; lsSet(SKEY, me.id); location.hash = '#/today'; },
    logout: function () { if (REMOTE) signOut(); else { me = null; lsDel(SKEY); } },
    close: closeModal,
    near: function () { if (ui.near) { ui.near = false; render(); } else locate(function () { ui.near = true; render(); }); },
    done: function (el) {
      var c = findC(el.dataset.c), t = (c.tasks || []).filter(function (x) { return x.id === el.dataset.t; })[0];
      t.done = !t.done; save(c); toast(t.done ? 'Đã hoàn thành' : 'Đã mở lại');
    },
    addtask: function (el) {
      var c = findC(el.dataset.id), text = val('tt').trim();
      if (!text) { toast('Nhập nội dung nhắc'); return false; }
      addTask(c, text, val('td') || addDays(3), isMgr() ? c.assignee || me.id : me.id); save(c); toast('Đã thêm nhắc lịch');
    },
    addint: function (el) {
      var c = findC(el.dataset.id), text = val('it').trim();
      if (!text) { toast('Nhập nội dung'); return false; }
      c.interactions = c.interactions || [];
      c.interactions.push({ id: uid(), ts: Date.now(), kind: val('ik'), text: text, by: me.id });
      if (c.stage === 'Tiềm năng') c.stage = 'Đã liên hệ';
      save(c); toast('Đã lưu');
    },
    visit: function (el) {
      var c = findC(el.dataset.id);
      locate(function (p) {
        c.interactions = c.interactions || [];
        c.interactions.push({ id: uid(), ts: Date.now(), kind: 'Ghé thăm', text: 'Đã ghé thăm', by: me.id, lat: p.lat, lng: p.lng });
        if (c.lat == null) { c.lat = p.lat; c.lng = p.lng; c.geo = 'checkin'; }
        if (c.stage === 'Tiềm năng') c.stage = 'Đã liên hệ';
        save(c); toast('Đã ghi nhận ghé thăm'); render();
      });
      return false;
    },
    setpos: function (el) { var c = findC(el.dataset.id); locate(function (p) { c.lat = p.lat; c.lng = p.lng; c.geo = 'exact'; save(c); toast('Đã lưu vị trí'); render(); }); return false; },
    addcust: function () { custForm(null); return false; },
    editcust: function (el) { custForm(findC(el.dataset.id)); return false; },
    savecust: function (el) {
      var name = val('f-name').trim();
      if (!name) { toast('Nhập tên khách'); return false; }
      var c = el.dataset.id ? findC(el.dataset.id) : { id: 'c' + uid(), stage: 'Tiềm năng', assignee: isMgr() ? '' : me.id, notes: '', geo: '', source: 'Nhập tay', keyAccounts: [], interactions: [], tasks: [] };
      var lat = parseFloat(val('f-lat')), lng = parseFloat(val('f-lng'));
      c.name = name; c.type = val('f-type').trim(); c.address = val('f-addr').trim(); c.phone = val('f-phone').trim(); c.email = val('f-email').trim(); c.website = val('f-web').trim(); c.score = parseInt(val('f-score'), 10);
      if (!isNaN(lat) && !isNaN(lng)) { c.lat = lat; c.lng = lng; c.geo = 'exact'; } else { c.lat = null; c.lng = null; }
      if (!el.dataset.id) db.customers.unshift(c);
      save(c); closeModal(); toast('Đã lưu');
      if (!el.dataset.id) location.hash = '#/c/' + c.id;
    },
    delcust: function (el) {
      if (!confirm('Xóa khách này và toàn bộ lịch sử? Không thể hoàn tác.')) return false;
      var cid = el.dataset.id;
      db.customers = db.customers.filter(function (c) { return c.id !== cid; });
      if (REMOTE) rest('DELETE', 'customers?id=eq.' + cid).catch(function (e) { toast('Lỗi xóa: ' + e.message); }); else save();
      location.hash = '#/customers';
    },
    editka: function (el) { kaForm(findC(el.dataset.id), parseInt(el.dataset.i, 10)); return false; },
    saveka: function (el) {
      var c = findC(el.dataset.id), i = parseInt(el.dataset.i, 10);
      var k = { id: i >= 0 && c.keyAccounts[i].id ? c.keyAccounts[i].id : uid(), name: val('k-name').trim(), role: val('k-role').trim(), phone: val('k-phone').trim(), zalo: val('k-zalo').trim(), email: val('k-email').trim(), note: val('k-note').trim() };
      c.keyAccounts = c.keyAccounts || [];
      if (i >= 0) c.keyAccounts[i] = k; else c.keyAccounts.push(k);
      save(c); closeModal(); toast('Đã lưu key account');
    },
    delka: function (el) {
      var c = findC(el.dataset.id), k = c.keyAccounts.splice(parseInt(el.dataset.i, 10), 1)[0];
      if (REMOTE && k && k.id) rest('DELETE', 'key_accounts?id=eq.' + k.id).catch(function (e) { toast('Lỗi xóa: ' + e.message); }); else save();
      closeModal();
    },
    autoassign: function () {
      var staff = USERS.filter(function (u) { return u.role === 'staff'; }), i = 0;
      var changed = [];
      db.customers.forEach(function (c) { if (!c.assignee) { c.assignee = staff[i++ % staff.length].id; changed.push(c); } });
      if (REMOTE) changed.forEach(function (c) { save(c); }); else save();
      toast('Đã chia ' + i + ' khách');
    },
    export: function () {
      var head = ['Tên', 'Loại', 'Địa chỉ', 'Điện thoại', 'Email', 'Website', 'Điểm'].concat(SHOW_STAGES ? ['Giai đoạn'] : [], ['Phụ trách', 'Vĩ độ', 'Kinh độ', 'Ghi chú']);
      var rows = db.customers.map(function (c) { return [c.name, c.type, c.address, c.phone, c.email, c.website, c.score].concat(SHOW_STAGES ? [c.stage] : [], [userName(c.assignee), c.lat, c.lng, c.notes]).map(csvCell).join(','); });
      var blob = new Blob(['﻿' + head.join(',') + '\n' + rows.join('\n')], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'khach-hang-' + todayStr() + '.csv'; document.body.appendChild(a); a.click(); a.remove();
      return false;
    },
    reset: function () {
      if (!confirm('Đặt lại toàn bộ về dữ liệu mẫu? Mọi thay đổi trong máy này sẽ mất.')) return false;
      lsDel(KEY); loadDb().then(function () { toast('Đã đặt lại'); render(); }); return false;
    }
  };

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return;
    if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
    var fn = actions[el.dataset.act];
    if (!fn) return;
    var keep = fn(el);
    if (keep !== false) render();
  });
  document.addEventListener('change', function (e) {
    var el = e.target, f = el.dataset.f;
    if (f) { ui[f] = f === 'minScore' ? parseInt(el.value, 10) : el.value; if (f === 'sort') ui.near = false; render(); return; }
    var c = el.dataset.id && findC(el.dataset.id);
    if (el.dataset.act === 'stage') { setStage(c, el.value); save(c); toast('Đã đổi giai đoạn'); render(); }
    if (el.dataset.act === 'assign') { c.assignee = el.value; save(c); toast('Đã giao khách'); }
    if (el.dataset.act === 'notes') { c.notes = el.value; save(c); toast('Đã lưu ghi chú'); }
  });
  document.addEventListener('submit', function (e) {
    if (e.target.dataset.form !== 'login') return;
    e.preventDefault();
    var err = $('#l-err'); err.textContent = 'Đang đăng nhập...';
    signIn(val('l-email').trim(), val('l-pw')).then(function () { location.hash = '#/today'; render(); })
      .catch(function (x) { signOut(); render(); var e2 = $('#l-err'); if (e2) e2.textContent = x.message; });
  });
  document.addEventListener('input', function (e) {
    if (e.target.dataset.f === 'q') {
      ui.q = e.target.value; var p = e.target.selectionStart; render();
      var q = $('#q'); if (q) { q.focus(); try { q.setSelectionRange(p, p); } catch (x) { /* bỏ qua */ } }
    }
  });

  /* ---------- Định tuyến ---------- */
  function render() {
    var app = $('#app');
    if (REMOTE && !session) { app.innerHTML = viewLogin(); return; }
    if (!db) { app.innerHTML = '<p>Đang tải...</p>'; return; }
    if (!me) { app.innerHTML = viewLogin(); return; }
    var p = location.hash.replace('#/', '').split('/'), html;
    if (p[0] === 'c' && p[1]) html = viewDetail(p[1]);
    else if (p[0] === 'customers') html = viewCustomers();
    else if (p[0] === 'pipeline') html = viewPipeline();
    else if (p[0] === 'reports') html = viewReports();
    else if (p[0] === 'settings') html = viewSettings();
    else html = viewToday();
    var y = window.scrollY; app.innerHTML = html; if (p[0] === location.hash.replace('#/', '').split('/')[0]) window.scrollTo(0, y);
  }
  window.addEventListener('hashchange', function () { closeModal(); window.scrollTo(0, 0); render(); });

  if (REMOTE) loadSession(); else { var saved = lsGet(SKEY); me = USERS.filter(function (u) { return u.id === saved; })[0] || null; }
  render();
  loadDb().then(render).catch(function (x) {
    if (REMOTE) { signOut(); render(); var e2 = $('#l-err'); if (e2) e2.textContent = 'Không tải được dữ liệu: ' + x.message; }
    else $('#app').innerHTML = '<p>Không tải được dữ liệu. Hãy mở app qua máy chủ web (không mở trực tiếp file).</p>';
  });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(function () { /* bỏ qua */ });
})();
