import { renderWall, slideshow, shareUrl } from './wall.js';
import { fb, auth, db, configured, $, $$, esc, toast, sound, fmtTime, isoTime, toDate, resizeImage, lightbox, barsHTML, notConfiguredHTML, TYPE_LABEL, LETTERS, optList, limitText } from './common.js';
const { doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot, query, where, serverTimestamp, writeBatch } = fb;

let user = null;
let C = null;            // { id, ...course }
let Q = [];              // questions in course
let STU = {};            // uid -> student
let ANN = [];            // announcements
let READS = [];          // read receipts
let ANS = [];            // answers of selected question
let KEYS = {};           // qid -> correct[]
let KEYX = {};           // qid -> full answer-key doc (quiz items, manual scores)
let selQ = null, tab = 'q', editing = null, qmImage, quickStart = false;
let selMode = false, selSet = new Set();
let unsub = [], unsubAns = null, counts = null;
let RC = [], RCK = {}, CHK = [], CHK_ALL = [], selRc = null, unsubChk = null, rcSummary = null; // 點名
let TOP = [], POSTS = [], selTop = null; // 討論區
let HW = [], SUBS = [], AGR = {}, selHw = null, unsubSubs = null, editingHw = null, STATS = null; // 作業／統計

if (!configured) { document.body.innerHTML = notConfiguredHTML(); throw new Error('not configured'); }

const col = name => collection(db, 'courses', C.id, name);
const pad2 = n => String(n).padStart(2, '0');
const ymdhm = v => { const d = toDate(v); return d ? `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : ''; };
const dref = (name, id) => doc(db, 'courses', C.id, name, id);
const newId = () => doc(collection(db, '_')).id;
const joinUrl = code => new URL('s.html?c=' + code, location.href).href;
function fail(e) { console.error(e); toast(e.code === 'permission-denied' ? '沒有權限（這個 Google 帳號不是教師帳號？）' : '發生錯誤：' + (e.message || e)); }
function show(v) {
  ['vLogin', 'vCourses', 'vCourse'].forEach(x => $('#' + x).classList.toggle('hidden', x !== v));
  $('#logoutBtn').classList.toggle('hidden', v === 'vLogin');
}

// ---------- auth ----------
$('#loginBtn').onclick = async () => {
  $('#loginErr').textContent = '';
  try { await fb.signInWithPopup(auth, new fb.GoogleAuthProvider()); }
  catch (e) { $('#loginErr').textContent = '登入失敗：' + (e.code || e.message); }
};
$('#logoutBtn').onclick = () => { location.hash = ''; fb.signOut(auth); };
// Teacher accounts (keep the same as teacherEmails() in firestore.rules).
// Anyone else who signs in here is a student: send them to the student page, already signed in.
const TEACHERS = ['cc36@gm.cnu.edu.tw', 'chingtw2006@gmail.com', ...(window.YUVIO_TEACHERS || [])];
fb.onAuthStateChanged(auth, u => {
  user = u && !u.isAnonymous ? u : null;
  if (!user) { closeCourse(); show('vLogin'); $('#crumb').textContent = ''; return; }
  if (!TEACHERS.includes((user.email || '').toLowerCase())) { location.replace('s.html' + location.search); return; }
  route();
});

// ---------- routing ----------
window.onhashchange = () => user && route();
async function route() {
  const m = location.hash.match(/^#c\/(\w+)(?:\/(\w))?/);
  if (m) { await openCourse(m[1]); if (m[2]) { tab = m[2]; renderAll(); history.replaceState(null, '', '#c/' + m[1]); } return; }
  closeCourse(); document.body.classList.remove('present'); loadCourses();
}

// ---------- courses ----------
// ---------- 轉移課程: old account offers, new account accepts ----------
let MYCOURSES = [];
async function renderMoveIn() {
  const box = $('#moveBox'); box.innerHTML = '';
  try {
    const snap = await getDocs(query(collection(db, 'courses'), where('moveTo', '==', (user.email || '').toLowerCase())));
    const inc = snap.docs.filter(d => d.data().owner !== user.uid);
    if (!inc.length) return;
    box.innerHTML = `<div class="card move-card"><b>📦 有 ${inc.length} 門課程要轉到這個帳號</b><div class="small muted" style="margin:6px 0">${inc.map(d => esc(d.data().name)).join('、')}</div>
      <p class="small">接收後，課程、學生、題目、作答和點名紀錄都會在這個帳號；原帳號就看不到了。</p><button class="primary" id="moveAccept">接收全部課程</button></div>`;
    $('#moveAccept').onclick = async () => {
      $('#moveAccept').disabled = true;
      try {
        const b = writeBatch(db);
        inc.forEach(d => b.update(d.ref, { owner: user.uid, moveTo: '', teacherName: d.data().teacherName || user.displayName || '' }));
        await b.commit(); toast(`已接收 ${inc.length} 門課程`); loadCourses();
      } catch (e) { fail(e); $('#moveAccept').disabled = false; }
    };
  } catch (e) { console.error(e); }
}
$('#moveBtn').onclick = async () => {
  const pending = MYCOURSES.filter(c => c.moveTo);
  if (pending.length && confirm(`有 ${pending.length} 門課正在等待 ${pending[0].moveTo} 接收。\n要取消轉移嗎？（按「取消」則可以改寄到別的帳號）`)) {
    const b = writeBatch(db); pending.forEach(c => b.update(doc(db, 'courses', c.id), { moveTo: '' })); await b.commit().catch(fail); toast('已取消轉移'); return loadCourses();
  }
  const to = (prompt('把「所有課程」轉到哪個 Google 帳號？\n（對方也必須是 YUVIO 教師帳號，登入後按「接收全部課程」）', 'cc36@gm.cnu.edu.tw') || '').trim().toLowerCase();
  if (!to) return;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return toast('email 格式不對');
  if (to === (user.email || '').toLowerCase()) return toast('這就是目前的帳號');
  if (!confirm(`把 ${MYCOURSES.length} 門課程轉給 ${to}？\n對方登入 YUVIO 按「接收」之前，你仍然可以使用和取消。`)) return;
  try {
    const b = writeBatch(db); MYCOURSES.forEach(c => b.update(doc(db, 'courses', c.id), { moveTo: to })); await b.commit();
    toast(`已送出，請用 ${to} 登入 YUVIO 接收`); loadCourses();
  } catch (e) { fail(e); }
};
async function loadCourses() {
  show('vCourses'); $('#crumb').textContent = user.email;
  $('#newCourseBtn').classList.remove('hidden');
  try {
    const snap = await getDocs(query(collection(db, 'courses'), where('owner', '==', user.uid)));
    renderMoveIn(); MYCOURSES = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    $('#moveBtn').classList.toggle('hidden', !MYCOURSES.length);
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.semester || '').localeCompare(a.semester || '') || a.name.localeCompare(b.name));
    const sems = [...new Set(list.map(c => c.semester || '其他'))];
    $('#courseGrid').innerHTML = list.length ? sems.map(sem => `<div class="sem-line"><i></i>學期 ${esc(sem)}</div><div class="zcourses">` +
      list.filter(c => (c.semester || '其他') === sem).map(c => `
      <div class="zcourse" data-id="${c.id}">
        <div class="zc-n">課程人數：${c.studentCount || 0}</div>
        <div class="zc-name">${esc(c.name)}</div>
        ${c.moveTo ? `<div class="zc-move">📦 等待 ${esc(c.moveTo)} 接收</div>` : ''}
        <div class="zc-code">${esc(c.code)}</div>
        <div class="zc-btns"><button data-go="r">開啟點名</button><button data-go="">進入課程</button></div>
      </div>`).join('') + '</div>').join('') : '<p class="muted">還沒有課程。按「＋ 新增課程」開始。</p>';
    $$('.zcourse').forEach(el => el.onclick = e => { const b = e.target.closest('[data-go]'); location.hash = 'c/' + el.dataset.id + (b && b.dataset.go ? '/' + b.dataset.go : ''); });
  } catch (e) {
    console.error(e);
    $('#newCourseBtn').classList.add('hidden');
    $('#courseGrid').innerHTML = e.code === 'permission-denied'
      ? `<div class="card" style="max-width:520px"><h3>這個帳號不是 YUVIO 教師帳號</h3>
         <p class="muted"><b>${esc(user.email)}</b> 沒有教師權限，無法建立或查看課程。</p>
         <p class="muted small">請按右上角「登出」，再用教師的 Google 帳號登入。學生不需要登入，掃 QR code 即可作答。</p></div>`
      : `<p style="color:var(--warn)">無法讀取課程：${esc(e.message || e)}</p>`;
  }
}
async function newCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    const c = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    if (!(await getDoc(doc(db, 'codes', c))).exists()) return c;
  }
}
$('#newCourseBtn').onclick = async () => {
  const name = prompt('課程名稱'); if (!name) return;
  const semester = prompt('學期（例如 115-2）', '115-2') || '';
  try {
    const code = await newCode(); const id = newId();
    const b = writeBatch(db);
    b.set(doc(db, 'courses', id), { name: name.slice(0, 100), semester: semester.slice(0, 20), code, owner: user.uid, teacherName: user.displayName || user.email.split('@')[0], currentQ: null, createdAt: serverTimestamp() });
    b.set(doc(db, 'codes', code), { courseId: id });
    await b.commit();
    location.hash = 'c/' + id;
  } catch (e) { fail(e); }
};
$('#backBtn').onclick = () => location.hash = '';

// ---------- open course (live listeners) ----------
// roster lines pasted with the old 加選 put the email inside the name ("林岱蓉 B1201059@gm.cnu.edu.tw"): split them once
let rosterFixed = null;
function fixRosterEmails() {
  if (!C || rosterFixed === C.id) return;
  const re = /\s*([^@\s]+@[^@\s]+\.[^@\s]+)\s*/;
  const bad = (C.roster || []).filter(r => re.test(r.name || ''));
  rosterFixed = C.id; if (!bad.length) return;
  const rosterEmail = { ...(C.rosterEmail || {}) };
  const roster = (C.roster || []).map(r => {
    const m = (r.name || '').match(re); if (!m) return r;
    const email = m[1].toLowerCase(), name = (r.name.replace(re, ' ').trim() || r.name).slice(0, 40);
    rosterEmail[r.studentId] = email; return { ...r, name, email };
  });
  updateDoc(doc(db, 'courses', C.id), { roster, rosterEmail }).then(() => toast(`已整理 ${bad.length} 位學生的 email`)).catch(e => console.error(e));
}
// ---------- 作品牆 ----------
let WALL = { walls: [], posts: [], likes: [], cmts: [] }, wallUI = { open: new Set(), form: null }, wallT;
function renderWallT() {
  if (!C || tab !== 'w') return;
  // don't redraw under the teacher's typing
  const a = document.activeElement; if (a && a.closest && a.closest('#wallT') && /INPUT|TEXTAREA/.test(a.tagName)) { clearTimeout(wallT); wallT = setTimeout(renderWallT, 1500); return; }
  renderWall($('#wallT'), { cid: C.id, courseName: C.name, me: { uid: user.uid, studentId: '', name: C.teacherName || user.displayName || '老師' }, teacher: true, roster: studentList().map(x => ({ studentId: x.studentId, name: x.name })), ...WALL, ui: wallUI, refresh: renderWallT });
  if (!WALL.walls.length) $('#wallT').insertAdjacentHTML('afterbegin', '<div class="card muted">還沒有欄位。按「＋ 新增欄位」，例如：U1_resume、期中作品、生長變化。</div>');
}
$('#wAddCol').onclick = async () => {
  const t = (prompt('欄位名稱（例：U1_resume(1-10)）') || '').trim(); if (!t) return;
  try { await setDoc(dref('walls', newId()), { title: t.slice(0, 80), open: true, view: 'all', order: WALL.walls.length, at: serverTimestamp() }); } catch (e) { fail(e); }
};
$('#wShow').onclick = () => slideshow({ ...WALL });
$('#wShare').onclick = () => {
  const on = WALL.walls.filter(w => w.pub);
  if (!on.length) return alert('還沒有公開的欄位。\n請在欄位的 ⋮ →「🔗 公開分享連結」開啟，就會有不用登入的展示網頁。');
  prompt(`整面牆的公開連結（顯示 ${on.length} 個公開欄位：${on.map(w => w.title).join('、')}）\n複製後可以傳給主任或在研討會展示：`, shareUrl(C.id));
};
function closeCourse() { unsub.forEach(f => f()); unsub = []; if (unsubAns) unsubAns(); unsubAns = null; if (unsubChk) unsubChk(); unsubChk = null; C = null; counts = null; RC = []; RCK = {}; CHK = []; CHK_ALL = []; selRc = null; rcSummary = null; TOP = []; POSTS = []; selTop = null; HW = []; SUBS = []; AGR = {}; selHw = null; if (unsubSubs) unsubSubs(); unsubSubs = null; editingHw = null; STATS = null; }
async function openCourse(cid) {
  firstQSnap = true; curFolder = null; CNT = {}; cntAt = {}; selMode = false; selSet = new Set(); lastSaved = null;
  if (C && C.id === cid) return;
  closeCourse();
  const s = await getDoc(doc(db, 'courses', cid)).catch(fail);
  if (!s || !s.exists()) { toast('找不到課程'); location.hash = ''; return; }
  C = { id: s.id, ...s.data() };
  if (!C.teacherName) updateDoc(doc(db, 'courses', C.id), { teacherName: user.displayName || user.email.split('@')[0] }).catch(() => {});
  show('vCourse'); selQ = null; tab = 'a';
  $('#crumb').textContent = C.name;
  const url = joinUrl(C.code);
  const qr = await window.QRCode.toDataURL(url, { margin: 1, width: 440 });
  ['#qrImg0', '#qrImg1'].forEach(x => $(x).src = qr);
  ['#code0', '#code1'].forEach(x => $(x).textContent = C.code);
  ['#url0', '#url1'].forEach(x => $(x).textContent = url);
  renderHeader();
  unsub.push(onSnapshot(doc(db, 'courses', cid), d => { if (d.exists()) { C = { id: d.id, ...d.data() }; fixRosterEmails(); renderHeader(); renderQList(); renderDisc(); renderGroups(); renderStudents(); syncCount(); } }, fail));
  unsub.push(onSnapshot(col('questions'), snap => {
    Q = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(a.createdAt) || 0) - (toDate(b.createdAt) || 0));
    if (firstQSnap) { firstQSnap = false; if (!selQ) { const live = Q.find(q => q.status === 'live'); if (live) selectQ(live.id); } }
    renderQList(); renderDetail();
  }, fail));
  unsub.push(onSnapshot(col('keys'), snap => { KEYS = {}; KEYX = {}; snap.docs.forEach(d => { KEYS[d.id] = d.data().correct || []; KEYX[d.id] = d.data(); }); renderDetail(); }, fail));
  unsub.push(onSnapshot(col('students'), snap => { STU = {}; snap.docs.forEach(d => STU[d.id] = d.data()); renderWallT(); renderHeader(); renderDetail(); renderStudents(); renderAnns(); renderGroups(); syncCount(); }, fail));
  unsub.push(onSnapshot(col('announcements'), snap => { ANN = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now())); renderAnns(); }, fail));
  unsub.push(onSnapshot(col('reads'), snap => { READS = snap.docs.map(d => d.data()); renderAnns(); }, fail));
  unsub.push(onSnapshot(col('rollcalls'), snap => {
    RC = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.openedAt) || Date.now()) - (toDate(a.openedAt) || Date.now()));
    if (!selRc) { const open = RC.find(r => r.status === 'open'); if (open) selectRc(open.id); }
    renderRc();
  }, fail));
  unsub.push(onSnapshot(col('rollkeys'), snap => { RCK = {}; snap.docs.forEach(d => RCK[d.id] = d.data()); renderRc(); }, fail));
  unsub.push(onSnapshot(col('checkins'), snap => { CHK_ALL = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderRc(); }, fail));
  unsub.push(onSnapshot(col('assignments'), snap => { HW = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now())); renderHw(); }, fail));
  unsub.push(onSnapshot(col('agrades'), snap => { AGR = {}; snap.docs.forEach(d => AGR[d.id] = d.data()); renderHw(); }, fail));
  WALL = { walls: [], posts: [], likes: [], cmts: [] }; wallUI = { open: new Set(), form: null };
  [['walls', 'walls'], ['wposts', 'posts'], ['wlikes', 'likes'], ['wcomments', 'cmts']].forEach(([n, k]) =>
    unsub.push(onSnapshot(col(n), snap => { WALL[k] = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderWallT(); }, fail)));
  unsub.push(onSnapshot(col('topics'), snap => { TOP = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now())); renderDisc(); }, fail));
  unsub.push(onSnapshot(col('posts'), snap => { POSTS = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(a.at) || Date.now()) - (toDate(b.at) || Date.now())); renderDisc(); }, fail));
  renderAll();
}
function renderHeader() {
  if (!C) return;
  $('#cName').textContent = C.name; $('#cSem').textContent = C.semester || '—'; $('#cCode').textContent = C.code;
  const n = studentList().length; $('#joinedN').textContent = n; $('#nJoined').textContent = n;
  $('#sName').value = C.name; $('#sSem').value = C.semester || ''; $('#sTeacher').value = C.teacherName || ''; $('#sTa').value = C.ta || '';
}
// Students keyed by student ID (one person may join from two phones)
function studentList() {
  const by = {}, dropped = new Set((C && C.dropped) || []);
  Object.entries(STU).forEach(([uid, s]) => {
    if (dropped.has(s.studentId)) return;
    const x = (by[s.studentId] = by[s.studentId] || { studentId: s.studentId, name: s.name, email: s.email || '', uids: [], lastSeen: s.lastSeen, joinedAt: s.joinedAt });
    x.uids.push(uid);
    if ((toDate(s.lastSeen) || 0) > (toDate(x.lastSeen) || 0)) x.lastSeen = s.lastSeen;
  });
  ((C && C.roster) || []).forEach(r => { if (!by[r.studentId] && !dropped.has(r.studentId)) by[r.studentId] = { studentId: r.studentId, name: r.name, email: r.email || '', uids: [], pending: true }; });
  return Object.values(by).sort((a, b) => a.studentId.localeCompare(b.studentId));
}
// keep 修課人數 on the course doc (students can read it)
let cntT;
function syncCount() {
  if (!C) return; const n = studentList().length;
  if (C.studentCount === n) return;
  clearTimeout(cntT); const cid = C.id; cntT = setTimeout(() => updateDoc(doc(db, 'courses', cid), { studentCount: n }).catch(() => {}), 1500);
}

$$('.tabs button').forEach(b => b.onclick = () => {
  if (b.dataset.tab === 'q') { curFolder = null; selMode = false; selSet = new Set(); if ($('#qSearch')) $('#qSearch').value = ''; if (selQ) { tab = 'q'; selectQ(null); } }
  tab = b.dataset.tab; renderAll();
});
function renderAll() {
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  ['a', 'q', 'd', 'r', 's', 't', 'x', 'w'].forEach(t => $('#tab-' + t).classList.toggle('hidden', t !== tab));
  renderWallT(); renderQList(); renderDetail(); renderAnns(); renderStudents(); renderRc(); renderDisc(); renderHw(); renderGroups();
}

// ---------- question bank (Zuvio style: folders card + question cards) ----------
let firstQSnap = true, curFolder = null, CNT = {}, cntAt = {}, flashId = null, lastSaved = null;
const folderNames = () => [...new Set([...((C && C.folders) || []), ...Q.map(q => q.folder).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true }));
$('#qSearch').oninput = renderQList;
function loadCounts(list) {
  const now = Date.now();
  list.forEach(q => {
    if (q.id === selQ) { CNT[q.id] = ANS.length; return; }
    if (cntAt[q.id] && (q.status !== 'live' || now - cntAt[q.id] < 15000) && !(q.status !== 'live' && cntAt[q.id] < (toDate(q.closedAt) || 0))) return;
    cntAt[q.id] = now;
    fb.getCountFromServer(query(col('answers'), where('questionId', '==', q.id)))
      .then(r => { const n = r.data().count; if (CNT[q.id] !== n) { CNT[q.id] = n; renderQList(); } }).catch(e => console.error(e));
  });
}
setInterval(() => { if (C && tab === 'q' && !selQ && Q.some(q => q.status === 'live')) loadCounts(Q.filter(q => q.status === 'live')); }, 15000);
function qCardHTML(q, showFolder) {
  const live = effStatus(q) === 'live';
  const st = effStatus(q) === 'live' ? '<span class="qc-live">開放作答中</span>' : statusPill(q);
  const box = selMode ? `<input type="checkbox" class="selbox" data-sel="${q.id}" ${selSet.has(q.id) ? 'checked' : ''}>` : '';
  const more = [['edit', '編輯'], ['dup', '複製'], ['move', '移至...'], ['csv', '下載數據'], ['del', '刪除']]
    .map(([a, l]) => `<button data-qa="${a}">${l}</button>`).join('');
  return `<div class="qcard ${live ? 'is-live' : ''} ${flashId === q.id ? 'flash' : ''}" data-id="${q.id}"${lastSaved === q.id ? ' data-last' : ''}>
    <div class="qc-side">
      <button class="qc-btn ${live ? 'stop' : ''}" data-qa="${live ? 'stop' : 'start'}" title="${live ? '結束這一題的作答' : '開放給學生回答這個題目'}"><span class="ic">${live ? '■' : '▶'}</span>${live ? '結束作答' : '開放作答'}</button>
      ${live ? '' : `<button class="qc-btn ${effStatus(q) === 'sched' ? 'sched' : ''}" data-qa="sched" title="預先排定開放作答的時間"><span class="ic">⏰</span>排程</button>`}
    </div>
    <div class="qc-main">
      <div class="qc-head">${box}<b>${TYPE_LABEL[q.type]}</b>${st}${showFolder && q.folder ? `<span class="small muted">📁 ${esc(q.folder)}</span>` : ''}<div class="spacer"></div>
        <span class="qc-n">👤 已作答：${CNT[q.id] ?? '…'} 人</span>
        <div class="dd"><button class="qc-more" data-more>☰ 更多</button><div class="dd-menu right hidden">${more}</div></div></div>
      <div class="qc-body" data-qa="${selMode ? 'sel' : 'open'}" title="點擊題目可以觀看作答結果">${esc(q.title)}${q.image ? ' <span class="muted small">🖼</span>' : ''}${(q.type === 'quiz' || q.type === 'survey') && (q.items || []).length ? `<div class="qc-sub">${q.items.slice(0, 6).map((it, i) => `<div>${i + 1}. ${TYPE_LABEL[it.type]} ${esc(it.title)}</div>`).join('')}</div>` : ''}</div>
    </div></div>`;
}
function renderQList() {
  if (!C) return;
  const s = $('#qSearch').value.trim().toLowerCase();
  const folders = folderNames();
  let html = '', shown;
  if (s) {
    shown = Q.filter(q => (q.title + (q.folder || '')).toLowerCase().includes(s));
    html = `<div class="crumb-line small muted">搜尋「${esc(s)}」：${shown.length} 題</div>` + (shown.map(q => qCardHTML(q, true)).join('') || '<p class="muted">找不到題目</p>');
    setBankTitle(null);
  } else if (curFolder) {
    shown = Q.filter(q => q.folder === curFolder);
    setBankTitle(curFolder);
    html = shown.map(q => qCardHTML(q)).join('') || `<div class="empty-bank">這個資料夾還沒有題目。<br>按「＋ 新增題目」會直接建在這裡，或用「搬移題目」把題目移進來。</div>`;
  } else {
    shown = Q.filter(q => !q.folder);
    setBankTitle(null);
    const cnt = f => Q.filter(q => q.folder === f).length;
    html = folders.map(f => `<div class="fcard" data-f="${esc(f)}"><div class="fc-head"><span>📁 資料夾</span><div class="spacer"></div><span>📚 題目數：${cnt(f)} 題</span>
        <div class="dd"><button class="fc-more" data-fmore>☰ 更多</button><div class="dd-menu right hidden"><button data-fa="rename">重新命名</button><button data-fa="del">刪除</button></div></div></div>
      <div class="fc-row">${esc(f)}</div></div>`).join('');
    html += shown.map(q => qCardHTML(q)).join('');
    if (!Q.length) html += '<div class="empty-bank">還沒有題目，按左上「＋ 新增題目」開始出題。</div>';
  }
  $('#qList').innerHTML = html;
  loadCounts(shown || []);
  // wire up
  $$('#qList .fcard[data-f]').forEach(el => {
    const f = el.dataset.f;
    el.onclick = e => { if (e.target.closest('.dd')) return; curFolder = f; renderQList(); };
    const mb = el.querySelector('[data-fmore]');
    mb.onclick = e => { e.stopPropagation(); const m = mb.nextElementSibling, was = !m.classList.contains('hidden'); closeMenus(); m.classList.toggle('hidden', was); };
    el.querySelectorAll('[data-fa]').forEach(b => b.onclick = e => { e.stopPropagation(); closeMenus(); if (b.dataset.fa === 'rename') renameFolder(f); else deleteFolder(f); });
  });

  $$('#qList .qcard').forEach(card => {
    const q = Q.find(x => x.id === card.dataset.id);
    card.querySelectorAll('[data-qa]').forEach(b => b.onclick = e => { e.stopPropagation(); closeMenus(); cardAction(q, b.dataset.qa).catch(fail); });
    const mb = card.querySelector('[data-more]');
    mb.onclick = e => { e.stopPropagation(); const m = mb.nextElementSibling, was = !m.classList.contains('hidden'); closeMenus(); m.classList.toggle('hidden', was); };
    const sb = card.querySelector('.selbox'); if (sb) sb.onclick = e => { e.stopPropagation(); toggleSel(q.id); };
  });
  $('#bulkBar').classList.toggle('hidden', !selMode);
  renderLiveDock();
  $('#selN').textContent = selSet.size;
  $('#folders').innerHTML = folderNames().map(f => `<option value="${esc(f)}">`).join('');
  if (flashId) { const el = $(`#qList .qcard[data-id="${flashId}"]`); if (el) el.scrollIntoView({ block: 'center' }); flashId = null; }
}
function setBankTitle(folder) {
  const el = $('#fCrumb');
  $('#newFolderBtn').classList.toggle('hidden', !!folder);
  if (!folder) { el.innerHTML = '<div class="spacer"></div><b>課程題庫</b><div class="spacer"></div>'; return; }
  el.innerHTML = `<a href="#" data-crumb>← 返回課程題庫</a><div class="spacer"></div><b>📁 ${esc(folder)}</b><div class="spacer"></div><span style="width:120px"></span>`;
  el.querySelector('[data-crumb]').onclick = e => { e.preventDefault(); curFolder = null; renderQList(); };
}
let dockOpen = false;
function bigPick(name) {
  sound.fanfare();
  const o = document.createElement('div'); o.className = 'qr-big';
  o.innerHTML = `<div class="small muted">🎲 抽到</div><div style="font-size:80px;font-weight:800;color:var(--brand)">${esc(name)}</div><div class="small muted">點一下關閉</div>`;
  o.onclick = () => o.remove(); document.body.appendChild(o);
}
function renderLiveDock() {
  const el = $('#liveDock'); if (!el || !C) return;
  const live = Q.filter(q => effStatus(q) === 'live');
  el.classList.toggle('hidden', !live.length || !!selQ);
  if (!live.length) return;
  el.innerHTML = `<button class="ld-head" data-ld="toggle"><span>${dockOpen ? '︿' : '﹀'}</span>📱 開放作答中 ${live.length} 題</button>` +
    (dockOpen ? live.map(q => `<div class="ld-item"><button data-ld="stop" data-id="${q.id}">■<br><span>結束</span></button><div data-ld="open" data-id="${q.id}"><div class="small">${TYPE_LABEL[q.type]}</div>${esc(q.title.slice(0, 40))}</div></div>`).join('') : '');
  el.querySelectorAll('[data-ld]').forEach(b => b.onclick = () => {
    const q = Q.find(x => x.id === b.dataset.id);
    if (b.dataset.ld === 'toggle') { dockOpen = !dockOpen; renderLiveDock(); }
    else if (b.dataset.ld === 'stop' && q) qAction(q, 'stop').catch(fail);
    else if (b.dataset.ld === 'open' && q) { dockOpen = false; tab = 'q'; selectQ(q.id); renderAll(); }
  });
}
function toggleSel(id) { selSet.has(id) ? selSet.delete(id) : selSet.add(id); renderQList(); }
function closeMenus() { $$('.dd-menu').forEach(m => m.classList.add('hidden')); }
document.addEventListener('click', e => { if (!e.target.closest('.dd')) closeMenus(); });
async function cardAction(q, act) {
  if (!q) return;
  if (act === 'sel') return toggleSel(q.id);
  if (act === 'open') return selectQ(q.id);
  if (act === 'sched') return openSched(q);
  if (act === 'csv') return questionCsvLoad(q);
  if (act === 'move') {
    const f = await pickFolder(`把「${q.title.slice(0, 20)}」移到…`, q.folder || '');
    if (f === null) return;
    await ensureFolder(f); await updateDoc(dref('questions', q.id), { folder: f }); toast(f ? `已移到「${f}」` : '已移到未分類'); return;
  }
  if (act === 'reveal' || act === 'hide') { if (q.id !== selQ) { selectQ(q.id); await new Promise(r => setTimeout(r, 600)); } }
  await qAction(q, act);
  if (act === 'dup') { selectQ(null); }
}
// folders are kept on the course doc (C.folders) so empty folders exist too
async function ensureFolder(f) { if (f && !(C.folders || []).includes(f)) await updateDoc(doc(db, 'courses', C.id), { folders: [...(C.folders || []), f] }); }
$('#newFolderBtn').onclick = async () => {
  const f = (prompt('新資料夾名稱（例：Unit 1、期中考、第3週）') || '').trim().slice(0, 100);
  if (!f) return;
  if (folderNames().includes(f)) { curFolder = f; renderQList(); return toast('資料夾已存在，已開啟'); }
  try { await ensureFolder(f); curFolder = f; $('#qSearch').value = ''; renderQList(); toast(`已建立資料夾「${f}」`); } catch (e) { fail(e); }
};
async function renameFolder(f) {
  const n = (prompt('資料夾新名稱', f) || '').trim().slice(0, 100);
  if (!n || n === f) return;
  try {
    const b = writeBatch(db);
    Q.filter(q => q.folder === f).forEach(q => b.update(dref('questions', q.id), { folder: n }));
    b.update(doc(db, 'courses', C.id), { folders: [...new Set([...(C.folders || []).filter(x => x !== f), n])] });
    if (curFolder === f) curFolder = n;
    await b.commit(); toast('已重新命名');
  } catch (e) { fail(e); }
}
async function deleteFolder(f) {
  const n = Q.filter(q => q.folder === f).length;
  if (!confirm(n ? `刪除資料夾「${f}」？\n裡面的 ${n} 題會移到「未分類」（題目不會刪除）。` : `刪除空資料夾「${f}」？`)) return;
  try {
    const b = writeBatch(db);
    Q.filter(q => q.folder === f).forEach(q => b.update(dref('questions', q.id), { folder: '' }));
    b.update(doc(db, 'courses', C.id), { folders: (C.folders || []).filter(x => x !== f) });
    await b.commit(); curFolder = null; toast('已刪除資料夾');
  } catch (e) { fail(e); }
}
// folder picker modal → resolves to folder name ('' = 未分類) or null (cancel)
function pickFolder(title, current) {
  return new Promise(res => {
    const m = $('#folderModal'); m.classList.remove('hidden');
    $('#fmTitle').textContent = title; $('#fmNew').value = '';
    $('#fmList').innerHTML = [['', '（未分類）'], ...folderNames().map(f => [f, '📁 ' + f])]
      .map(([v, l]) => `<button class="fm-item ${v === current ? 'on' : ''}" data-v="${esc(v)}">${esc(l)}</button>`).join('');
    const done = v => { m.classList.add('hidden'); res(v); };
    $$('#fmList [data-v]').forEach(b => b.onclick = () => done(b.dataset.v));
    $('#fmGo').onclick = () => { const v = $('#fmNew').value.trim().slice(0, 100); if (v) done(v); else toast('請輸入資料夾名稱'); };
    $('#fmClose').onclick = () => done(null);
  });
}
$('#newMenuBtn').onclick = e => { e.stopPropagation(); const m = $('#newMenu'), was = !m.classList.contains('hidden'); closeMenus(); m.classList.toggle('hidden', was); };
$('#quickBtn').onclick = () => { closeMenus(); openEditor(null, 'quick'); };
$('#selExport').onclick = e => { e.preventDefault(); closeMenus(); selMode = true; selSet = new Set(); renderQList(); toast('勾選要匯出的題目，再按「匯出至其他課程…」'); };
$('#moveMenuBtn').onclick = e => { e.stopPropagation(); const m = $('#moveMenu'), was = !m.classList.contains('hidden'); closeMenus(); m.classList.toggle('hidden', was); };
$('#backBank').onclick = e => { e.preventDefault(); selectQ(null); };
$('#qrBig').onclick = () => {
  const o = document.createElement('div'); o.className = 'qr-big';
  o.innerHTML = `<img src="${$('#qrImg0').src}"><div class="joincode">${esc(C.code)}</div><div class="muted">${esc($('#url0').textContent)}</div><div class="small muted">點一下關閉</div>`;
  o.onclick = () => o.remove(); document.body.appendChild(o);
};
$('#selAllBtn').onclick = () => { $$('#qList .qcard').forEach(c => selSet.add(c.dataset.id)); renderQList(); };
$('#selCancel').onclick = () => { selMode = false; selSet = new Set(); renderQList(); };
function selectQ(id) {
  selQ = id; ANS = [];
  if (unsubAns) unsubAns();
  unsubAns = id ? onSnapshot(query(col('answers'), where('questionId', '==', id)), snap => {
    ANS = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(a.at) || Date.now()) - (toDate(b.at) || Date.now()));
    CNT[id] = ANS.length; renderDetail(); syncStats();
  }, fail) : null;
  $('#qBank').classList.toggle('hidden', !!id); $('#qMain').classList.toggle('hidden', !id);
  renderLiveDock();
  if (!id) window.scrollTo(0, 0);
  renderQList(); renderDetail();
}
function countsFor(q, ans) { return optList(q).map((_, i) => ans.filter(a => (a.choice || []).includes(i)).length); }
// Keep the stats students see up to date while results are shown
let statsT;
const sameSet = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
const keyItems = q => ((KEYX[q.id] || {}).items || []).map(x => (x && x.c) || []);
function quizScore(q, a) {
  const kx = KEYX[q.id] || {}, ki = keyItems(q), manual = kx.manual || {};
  let auto = 0, man = 0, max = 0;
  (q.items || []).forEach((it, i) => {
    const p = Number(it.points) || 0; max += p;
    const ans = (a && a.items && a.items[i]) || {};
    if (it.type === 'text') { const m = manual[a.uid + '_' + i]; if (m != null && m !== '') man += Number(m) || 0; }
    else if ((ki[i] || []).length && sameSet(ans.choice, ki[i])) auto += p;
  });
  return { auto, manual: man, total: auto + man, max };
}
function peerStats(q, ans) {
  const K = (q.criteria || []).length;
  const groups = (q.groups || []).map(name => ({ name, sums: Array(K).fill(0), n: 0, comments: [] }));
  // (scores are 1..max per criterion; see critMax)
  ans.forEach(a => (a.items || []).forEach(r => {
    const x = groups[r.g];
    if (!x || r.g === a.group || !Array.isArray(r.s) || r.s.length !== K || r.s.some(v => !v)) return;
    r.s.forEach((v, k) => x.sums[k] += Number(v)); x.n++;
    if (r.c) x.comments.push({ c: r.c, who: a.name, sid: a.studentId });
  }));
  groups.forEach(x => {
    x.avg = x.sums.map(v => x.n ? Math.round(v / x.n * 10) / 10 : 0);
    x.total = x.n ? Math.round(x.sums.reduce((s, v) => s + v, 0) / x.n * 10) / 10 : 0;
  });
  const order = groups.filter(x => x.n).sort((a, b) => b.total - a.total);
  groups.forEach(x => x.rank = x.n ? order.findIndex(o => o.total === x.total) + 1 : null);
  return groups;
}
const critMax = (q, k) => Number(((q.scales || [])[k] || {}).max) || q.max || 5;
const peerTotalMax = q => (q.criteria || []).reduce((t, _, k) => t + critMax(q, k), 0);
function itemCounts(q, ans) {
  return (q.items || []).map((it, i) => ({ c: it.type === 'text' ? [] : it.options.map((_, j) => ans.filter(a => (((a.items || [])[i] || {}).choice || []).includes(j)).length) }));
}
function statsFor(q, ans) {
  if (q.type === 'survey') return { total: ans.length, items: itemCounts(q, ans) };
  if (q.type === 'single' || q.type === 'multi') return { total: ans.length, counts: countsFor(q, ans) };
  if (q.type === 'peer') return { total: ans.length, groups: peerStats(q, ans).map(x => ({ avg: x.avg, total: x.total, n: x.n, rank: x.rank, comments: x.comments.map(c => c.c) })) };
  if (q.type === 'quiz') {
    const sc = ans.map(a => quizScore(q, a).total);
    return { total: ans.length, avg: sc.length ? Math.round(sc.reduce((s, v) => s + v, 0) / sc.length * 10) / 10 : 0, max: sc.length ? Math.max(...sc) : 0 };
  }
  return null;
}
function syncStats() {
  const q = Q.find(x => x.id === selQ);
  if (!q || !q.showResult) return;
  const stats = statsFor(q, ANS); if (!stats) return;
  if (JSON.stringify(stats) === JSON.stringify(q.stats)) return;
  clearTimeout(statsT); statsT = setTimeout(() => updateDoc(dref('questions', q.id), { stats }).catch(fail), 800);
}

// ---------- question detail (Zuvio-style 檢討頁面) ----------
const DISP_KEYS = [['roster', '全班名單'], ['dist', '成績分布'], ['votes', '票數統計'], ['text', '問答內容'], ['names', '作答人名'], ['correct', '正確答案']];
let DISP = (() => { try { return { roster: true, dist: true, votes: true, text: true, names: false, correct: false, ...JSON.parse(localStorage.getItem('yuvio_disp') || '{}') }; } catch { return { roster: true, dist: true, votes: true, text: true, names: false, correct: false }; } })();
let histW = 10;
const OPT_COLORS = ['#8bc34a', '#5b9bd5', '#f0c419', '#e05252', '#9c7bd1', '#f39c4a', '#4db6ac', '#a1887f', '#f06292', '#90a4ae'];
function pieSVG(counts, size = 170) {
  const tot = counts.reduce((a, b) => a + b, 0), r = size / 2 - 4, c = size / 2;
  if (!tot) return `<svg width="${size}" height="${size}"><circle cx="${c}" cy="${c}" r="${r}" fill="#f3f5f7" stroke="#c9d1d9" stroke-dasharray="4 4"/></svg>`;
  let ang = -Math.PI / 2, out = '';
  counts.forEach((n, i) => {
    if (!n) return;
    const col = OPT_COLORS[i % OPT_COLORS.length];
    if (n === tot) { out += `<circle cx="${c}" cy="${c}" r="${r}" fill="${col}"/>`; return; }
    const a2 = ang + 2 * Math.PI * n / tot, large = a2 - ang > Math.PI ? 1 : 0;
    out += `<path d="M${c},${c} L${c + r * Math.cos(ang)},${c + r * Math.sin(ang)} A${r},${r} 0 ${large} 1 ${c + r * Math.cos(a2)},${c + r * Math.sin(a2)} Z" fill="${col}" stroke="#fff" stroke-width="1.5"/>`;
    ang = a2;
  });
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${out}</svg>`;
}
// one choice question: pie + option boxes; names per option when 作答人名 is on
let anonNow = false;
function voteBlock(options, pick, correct, imgs) {
  const counts = options.map((_, j) => pick.filter(p => p.choice.includes(j)).length), n = pick.length;
  const showOk = DISP.correct && correct && correct.length;
  let h = '';
  if (DISP.votes) h += `<div class="vc-body"><div class="vc-pie">${pieSVG(counts)}</div><div class="vc-opts">` + options.map((o, j) => {
    const ok = showOk && correct.includes(j);
    return `<div class="opt-wrap"><span class="ob-i">${ok ? '<span class="zj">正解</span>' : j + 1}</span><div class="opt-box ${ok ? 'ok' : ''}" style="border-left-color:${OPT_COLORS[j % OPT_COLORS.length]}"><div class="ob-t">${imgs && imgs[j] ? `<img class="ob-img" src="${imgs[j]}" data-lb>` : ''}${esc(o)}</div>
      <div class="ob-v">${counts[j]}票<br><span class="small">(${n ? (counts[j] * 100 / n).toFixed(2) : '0.00'}%)</span></div>
      ${anonNow ? '' : `<button class="ob-dice" data-dice="${esc(JSON.stringify(pick.filter(p => p.choice.includes(j)).map(p => p.name)))}" title="從選這個答案的同學隨機抽一位">🎲</button>`}</div>
      ${DISP.names ? `<div class="ob-names">${pick.filter(p => p.choice.includes(j)).map(p => `<span>${esc(p.name)}</span>`).join('') || '<span class="muted">—</span>'}</div>` : ''}</div>`;
  }).join('') + '</div></div>';
  if (DISP.names && correct && correct.length && DISP.correct) {
    const right = pick.filter(p => sameSet(p.choice, correct)), wrong = pick.filter(p => !sameSet(p.choice, correct));
    h += `<div class="rw-names"><div><b class="ok-c">答對 ${right.length} 人</b>：${right.map(p => esc(p.name)).join('、') || '—'}</div><div><b class="no-c">答錯 ${wrong.length} 人</b>：${wrong.map(p => esc(p.name)).join('、') || '—'}</div></div>`;
  }
  return h;
}
function otherBlock(q) {
  const k = q.options.length, list = ANS.filter(a => (a.choice || []).includes(k) && a.text);
  return `<div class="other-list"><b>「其他」的回答（${list.length}）</b>${list.map(a => `<div><span>${esc(a.text)}</span>${DISP.names ? ` <span class="muted small">— ${esc(a.name)}</span>` : ''}</div>`).join('') || '<div class="muted">—</div>'}</div>`;
}
function textBlock(list) {   // list: [{name, sid, text, image, extra}]
  if (!DISP.text) return '';
  if (!list.length) return '<p class="muted small">等待學生作答…</p>';
  return '<div class="answers">' + list.map(a => `<div class="ans">${a.image ? `<img src="${a.image}" loading="lazy" data-lb>` : ''}${a.text ? `<div class="txt">${esc(a.text)}</div>` : ''}
    ${DISP.names ? `<div class="who">${esc(a.name)} · ${esc(a.sid)}</div>` : ''}${a.extra || ''}</div>`).join('') + '</div>';
}
function histHTML(q) {
  const max = (q.items || []).reduce((s, it) => s + (Number(it.points) || 0), 0);
  const sc = ANS.map(a => quizScore(q, a).total), bins = [];
  for (let lo = 0; lo < Math.max(max, 1); lo += histW) bins.push({ lo, hi: lo + histW, n: 0 });
  if (bins.length > 1) { const last = bins[bins.length - 1]; last.top = true; }
  sc.forEach(v => { const b = bins.find((x, i) => v < x.hi || i === bins.length - 1); if (b) b.n++; });
  const srt = [...sc].sort((a, b) => a - b), N = sc.length, mean = N ? sc.reduce((a, b) => a + b, 0) / N : 0;
  const sd = N ? Math.sqrt(sc.reduce((t, v) => t + (v - mean) ** 2, 0) / N) : 0;
  const med = N ? (N % 2 ? srt[(N - 1) / 2] : (srt[N / 2 - 1] + srt[N / 2]) / 2) : 0;
  const freq = {}; sc.forEach(v => freq[v] = (freq[v] || 0) + 1); const mode = N ? Number(Object.entries(freq).sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]) : 0;
  const statsRow = `<div class="zstats">${[['平均', mean.toFixed(2)], ['最高分', N ? srt[N - 1] : 0], ['最低分', N ? srt[0] : 0], ['眾數', mode], ['中位數', med.toFixed(2)], ['標準差', sd.toFixed(2)], ['變異係數', mean ? (sd / mean).toFixed(2) : '0.00']].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>`;
  const top = Math.max(1, ...bins.map(b => b.n));
  return `<div class="hist-card"><div class="row"><span class="small">更改組距</span>${[5, 10, 15].map(w => `<button class="hw-btn ${w === histW ? 'on' : ''}" data-hw="${w}">${w}</button>`).join('')}<div class="spacer"></div><b>成績分布</b><div class="spacer"></div>
    <span class="small muted">滿分 ${max}</span></div>
    <div class="hist">${bins.map(b => `<div class="hb"><span class="hn">${b.n}人</span><div class="hbar" style="height:${b.n / top * 150}px"></div><span class="hl">${b.top ? b.lo + '以上' : b.lo + '-' + b.hi}</span></div>`).join('')}</div></div>` + statsRow;
}
function renderDetail() {
  if (!C) return;
  const q = Q.find(x => x.id === selQ);
  $('#qBank').classList.toggle('hidden', !!q); $('#qMain').classList.toggle('hidden', !q);
  $('#qDetail').classList.toggle('hidden', !q);
  if (!q) return;
  const es = effStatus(q);
  $('#qStatus').innerHTML = statusPill(q);
  $('#qType').textContent = TYPE_LABEL[q.type];
  $('#qFolder').textContent = q.folder ? '📁 ' + q.folder : '';
  $('#qtitle').textContent = q.title;
  $('#qImg').classList.toggle('hidden', !q.image); if (q.image) $('#qImg').src = q.image;
  $('#nAns').textContent = ANS.length;

  const live = es === 'live';
  $('#qSideBtns').innerHTML = `<button data-act="present">🖥 投影模式</button><button data-act="${live ? 'stop' : 'start'}" class="${live ? 'live' : ''}">${live ? '■ 結束作答' : '▶ 開放作答'}</button>
    <button data-act="sched">⏰ 排程</button><button data-act="edit">✏️ 編輯題目</button>`;
  $('#gradeBtn').classList.toggle('hidden', q.type !== 'quiz');
  $('#gradeBtn').onclick = () => detailAction(q, 'grade');
  const mgmt = [['lockToggle', `<span class="cbx">${q.lock ? '' : '✓'}</span> 可改答案多次交卷`], [q.showResult ? 'hide' : 'reveal', q.showResult ? '🙈 隱藏學生端結果' : '📢 公布結果給學生'], ['reset', '🧹 清除全部紀錄']];
  $('#qBar').innerHTML = `<button data-act="pick">🎲 隨機抽點</button>
    <div class="dd"><button data-dd>顯示資訊 ▾</button><div class="dd-menu hidden disp-menu">${DISP_KEYS.filter(([k]) => k !== 'dist' || q.type === 'quiz').map(([k, l]) => `<label><input type="checkbox" data-disp="${k}" ${DISP[k] ? 'checked' : ''}> ${l}</label>`).join('')}</div></div>
    <div class="dd"><button data-dd>答案管理 ▾</button><div class="dd-menu hidden">${mgmt.map(([a, l]) => `<button data-act="${a}">${l}</button>`).join('')}</div></div>
    <button data-act="csv">⬇ 下載數據</button>`;
  $$('#qSideBtns [data-act], #qBar [data-act]').forEach(b => b.onclick = e => { e.stopPropagation(); closeMenus(); detailAction(q, b.dataset.act).catch(fail); });
  $$('#qBar [data-dd]').forEach(b => b.onclick = e => { e.stopPropagation(); const m = b.nextElementSibling, was = !m.classList.contains('hidden'); closeMenus(); m.classList.toggle('hidden', was); });
  $$('#qBar [data-disp]').forEach(c => { c.onclick = e => e.stopPropagation(); c.onchange = () => { DISP[c.dataset.disp] = c.checked; try { localStorage.setItem('yuvio_disp', JSON.stringify(DISP)); } catch { } renderDetail(); $(`#qBar [data-disp="${c.dataset.disp}"]`).closest('.dd-menu').classList.remove('hidden'); }; });

  // 全班名單: blue = 已作答, grey = 未作答
  const done = new Set(ANS.map(a => a.studentId)), roster = studentList();
  $('#qRoster').classList.toggle('hidden', !DISP.roster);
  $('#qRoster').innerHTML = roster.map(s => `<span class="${done.has(s.studentId) ? 'did' : ''}" title="${esc(s.studentId)}">${esc(s.name)}</span>`).join('') || '<span class="muted">還沒有學生加入</span>';

  const correct = KEYS[q.id] || [];
  let html = q.anon && q.type !== 'survey' ? '<p class="small muted">🙈 匿名作答：不顯示學生姓名。</p>' : '';
  const keepNames = DISP.names; if (q.anon) DISP.names = false; anonNow = !!q.anon;
  if (q.type === 'single' || q.type === 'multi') {
    html += `<div class="vote-card"><div class="vc-head"><b>${TYPE_LABEL[q.type]}</b></div>${voteBlock(optList(q), ANS.map(a => ({ name: a.name, choice: a.choice || [] })), correct, q.optImgs)}${q.other ? otherBlock(q) : ''}</div>`;
  } else if (q.type === 'quiz') {
    html += quizResultsHTML(q);
  } else if (q.type === 'peer') {
    html += peerResultsHTML(q);
  } else if (q.type === 'survey') {
    html += surveyResultsHTML(q);
  } else {
    html += textBlock(ANS.map(a => ({ name: a.name, sid: a.studentId, text: a.text, image: a.image })));
  }
  DISP.names = keepNames;
  $('#results').innerHTML = html;
  $$('#results img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  $$('#results [data-hw]').forEach(b => b.onclick = () => { histW = Number(b.dataset.hw); renderDetail(); });
  $$('#results [data-dice]').forEach(b => b.onclick = () => { const L = JSON.parse(b.dataset.dice); if (!L.length) return toast('沒有同學選這個答案'); const a = new Uint32Array(1); crypto.getRandomValues(a); bigPick(L[a[0] % L.length]); });
  $$('#results input.manual').forEach(inp => inp.onchange = () => {
    const v = inp.value === '' ? null : Math.max(0, Number(inp.value));
    updateDoc(dref('keys', q.id), { ['manual.' + inp.dataset.uid + '_' + inp.dataset.i]: v }).then(() => toast('已儲存分數')).catch(fail);
  });
}
async function questionCsvLoad(q) {
  const snap = await getDocs(query(col('answers'), where('questionId', '==', q.id)));
  questionCsv(q, snap.docs.map(d => d.data()));
}
async function detailAction(q, act) {
  if (act === 'pick') return $('#pickBtn').click();
  if (act === 'sched') return openSched(q);
  if (act === 'csv') return questionCsv(q, ANS);
  if (act === 'lockToggle') return updateDoc(dref('questions', q.id), { lock: !q.lock }).then(() => toast(q.lock ? '已改成：可改答案多次交卷' : '已改成：交卷一次就不能改答案'));
  if (act === 'grade') { const el = $('#results details'); if (el) { el.open = true; el.scrollIntoView({ behavior: 'smooth' }); } return; }
  return qAction(q, act);
}
function questionCsv(q, ANS = window.__ANS || []) {
  const items = q.items || [];
  const head = ['學號', '姓名', ...(q.type === 'quiz' || q.type === 'survey' ? items.map((it, i) => `第${i + 1}題`) : ['答案']), ...(q.type === 'quiz' ? ['總分'] : (q.type === 'single' || q.type === 'multi') ? ['正確'] : []), '作答時間'];
  const ans = a => (q.type === 'quiz' || q.type === 'survey') ? items.map((it, i) => { const x = (a.items || [])[i] || {}; return it.type === 'text' ? (x.text || '') : (x.choice || []).map(j => j + 1).join(','); })
    : q.type === 'peer' ? [(a.items || []).map(r => `${q.groups[r.g]}:${(r.s || []).join('/')}`).join(' ')]
    : [(q.type === 'single' || q.type === 'multi') ? (a.choice || []).map(j => j === q.options.length ? `其他:${a.text || ''}` : j + 1).join(',') : (a.text || '') + (a.image ? ' [照片]' : '')];
  const extra = a => q.type === 'quiz' ? [quizScore(q, a).total] : (q.type === 'single' || q.type === 'multi') ? [(KEYS[q.id] || []).length ? (sameSet(a.choice, KEYS[q.id]) ? '✓' : '✗') : ''] : [];
  const rows = [...ANS].sort((a, b) => a.studentId.localeCompare(b.studentId)).map(a => [q.anon ? '' : a.studentId, q.anon ? '匿名' : a.name, ...ans(a), ...extra(a), isoTime(a.at)]);
  if (q.anon) rows.sort(() => Math.random() - .5);
  download(`${C.name}_${q.title.slice(0, 20)}.csv`, '﻿' + [head, ...rows].map(l => l.map(csvCell).join(',')).join('\r\n'), 'text/csv');
}
function quizResultsHTML(q) {
  const kx = KEYX[q.id] || {}, ki = keyItems(q);
  let h = DISP.dist ? histHTML(q) : '';
  (q.items || []).forEach((it, i) => {
    const pts = Number(it.points) || 0;
    let avg = 0;
    if (ANS.length) avg = ANS.reduce((t, a) => { const x = (a.items || [])[i] || {}; return t + (it.type === 'text' ? Number((kx.manual || {})[a.uid + '_' + i] || 0) : ((ki[i] || []).length && sameSet(x.choice, ki[i]) ? pts : 0)); }, 0) / ANS.length;
    h += `<div class="vote-card"><div class="vc-head"><b>${i + 1}　${TYPE_LABEL[it.type]}</b><div class="spacer"></div><span>平均：${avg.toFixed(2)}　配分：${pts}</span></div><div class="vc-title">${esc(it.title)}</div>`;
    if (it.type !== 'text') h += voteBlock(it.options, ANS.map(a => ({ name: a.name, choice: (((a.items || [])[i]) || {}).choice || [] })), ki[i]);
    else h += textBlock(ANS.map(a => { const m = (kx.manual || {})[a.uid + '_' + i]; return { name: a.name, sid: a.studentId, text: ((a.items || [])[i] || {}).text || '（未作答）',
      extra: `<div class="row small noprez" style="margin-top:6px;gap:6px">得分 <input class="manual" type="number" min="0" max="${pts}" data-uid="${a.uid}" data-i="${i}" value="${m ?? ''}"> / ${pts}</div>` }; }));
    h += '</div>';
  });
  h += `<details class="noprez" ${DISP.names ? 'open' : ''} style="margin-top:16px"><summary class="small muted">成績表</summary><table style="margin-top:6px"><tr><th>學號</th><th>姓名</th><th>選擇題（自動）</th><th>問答題（老師）</th><th>總分</th><th>時間</th></tr>` +
    [...ANS].sort((a, b) => a.studentId.localeCompare(b.studentId)).map(a => { const s = quizScore(q, a); return `<tr><td>${esc(a.studentId)}</td><td>${esc(a.name)}</td><td>${s.auto}</td><td>${s.manual}</td><td><b>${s.total}</b> / ${s.max}</td><td class="muted">${fmtTime(a.at)}</td></tr>`; }).join('') + '</table></details>';
  return h;
}
function surveyResultsHTML(q) {
  let h = `<p class="small muted" style="margin-top:8px">${q.anon ? '匿名問卷：不顯示學生姓名。' : ''}</p>`;
  const saveNames = DISP.names; if (q.anon) DISP.names = false;
  (q.items || []).forEach((it, i) => {
    h += `<div class="vote-card"><div class="vc-head"><b>${i + 1}　${TYPE_LABEL[it.type]}</b></div><div class="vc-title">${esc(it.title)}</div>`;
    if (it.type !== 'text') h += voteBlock(it.options, ANS.map(a => ({ name: a.name, choice: (((a.items || [])[i]) || {}).choice || [] })), []);
    else h += textBlock(ANS.map(a => ({ name: a.name, sid: a.studentId, text: ((a.items || [])[i] || {}).text || '' })).filter(x => x.text));
    h += '</div>';
  });
  DISP.names = saveNames;
  return h;
}
// ---------- 排程 ----------
const tsMs = v => { const d = toDate(v); return d ? d.getTime() : null; };
function effStatus(q) {
  if (q.status !== 'live') return q.status || 'draft';
  const now = Date.now(), st = tsMs(q.startAt), en = tsMs(q.endAt);
  if (st && now < st) return 'sched';
  if (en && now > en) return 'closed';
  return 'live';
}
function statusPill(q) {
  const es = effStatus(q);
  if (es === 'sched') return `<span class="pill sched">⏰ 排程 ${ymdhm(q.startAt).slice(5)} 開始</span>`;
  if (es === 'live') return `<span class="pill live">● 作答中</span>${q.endAt ? `<span class="small muted"> 至 ${ymdhm(q.endAt).slice(5)}</span>` : ''}`;
  if (es === 'closed') return '<span class="pill closed">已結束</span>';
  return '';
}
function openSched(q) {
  const m = $('#schedModal'); m.classList.remove('hidden');
  $('#schedQ').textContent = q.title.slice(0, 40);
  const st = toDate(q.startAt), en = toDate(q.endAt), now = new Date();
  $('#schedStart').value = toLocalInput(st || now);
  $('#schedEnd').value = toLocalInput(en || new Date((st || now).getTime() + 60 * 60e3));
  $('#schedClear').classList.toggle('hidden', !(q.startAt || q.endAt));
  $('#schedCancel').onclick = () => m.classList.add('hidden');
  $('#schedClear').onclick = async () => { await updateDoc(dref('questions', q.id), { status: 'draft', startAt: null, endAt: null }).catch(fail); m.classList.add('hidden'); toast('已取消排程'); };
  $('#schedGo').onclick = async () => {
    const a = new Date($('#schedStart').value), b = new Date($('#schedEnd').value);
    if (isNaN(a) || isNaN(b)) return toast('請選擇開始和關閉時間');
    if (b <= a) return toast('關閉時間要晚於開始時間');
    if (b <= new Date()) return toast('關閉時間已經過了');
    try {
      await updateDoc(dref('questions', q.id), { status: 'live', startAt: fb.Timestamp.fromDate(a), endAt: fb.Timestamp.fromDate(b), openedAt: fb.Timestamp.fromDate(a), showResult: false, correct: [], itemsCorrect: null, stats: null });
      m.classList.add('hidden'); toast(`已排程：${toLocalInput(a).replace('T', ' ')} ～ ${toLocalInput(b).replace('T', ' ')}`);
    } catch (e) { fail(e); }
  };
}
// when a scheduled question's close time has passed, mark it closed (keeps lists tidy)
const autoClosed = new Set();
setInterval(() => {
  if (!C) return;
  Q.filter(q => q.status === 'live' && q.endAt && Date.now() > tsMs(q.endAt) && !autoClosed.has(q.id)).forEach(q => { autoClosed.add(q.id); updateDoc(dref('questions', q.id), { status: 'closed', closedAt: q.endAt }).catch(e => console.error(e)); });
  if (tab === 'q') { renderQList(); if (selQ) renderDetail(); }
}, 20000);
function peerResultsHTML(q) {
  const groups = peerStats(q, ANS), K = (q.criteria || []).length;
  let h = `<table class="rank-table" style="margin-top:14px"><tr><th>組別</th>${q.criteria.map((c, k) => `<th>${esc(c)}<div class="small muted" style="font-weight:400">1–${critMax(q, k)}</div></th>`).join('')}<th>平均總分</th><th>評分人數</th><th>名次</th></tr>` +
    groups.map(x => `<tr><td><b>${esc(x.name)}</b></td>${x.avg.map(v => `<td>${x.n ? v : '—'}</td>`).join('')}<td><b>${x.n ? x.total : '—'}</b></td><td>${x.n}</td><td>${x.rank ?? '—'}</td></tr>`).join('') +
    `</table><p class="small muted">平均總分滿分 ${peerTotalMax(q)} 分。學生不能評自己的組。</p>`;
  if (q.comment) h += `<details class="noprez" style="margin-top:10px"><summary class="small muted">評語（含評分者姓名，只有老師看得到）</summary>` +
    groups.map(x => `<div style="margin:8px 0"><b>${esc(x.name)}</b>${x.comments.map(c => `<div class="small">・${esc(c.c)} <span class="muted">— ${esc(c.who)} ${esc(c.sid)}</span></div>`).join('') || '<div class="small muted">（無）</div>'}</div>`).join('') + '</details>';
  h += `<details class="noprez" style="margin-top:6px"><summary class="small muted">評分者名單</summary><table style="margin-top:6px"><tr><th>學號</th><th>姓名</th><th>自己組別</th><th>評了幾組</th></tr>` +
    ANS.map(a => `<tr><td>${esc(a.studentId)}</td><td>${esc(a.name)}</td><td>${a.group >= 0 ? esc(q.groups[a.group] || '') : '（無）'}</td><td>${(a.items || []).length}</td></tr>`).join('') + '</table></details>';
  return h;
}

async function deleteAnswersOf(qid) {
  const snap = await getDocs(query(col('answers'), where('questionId', '==', qid)));
  await commitDeletes(snap.docs.map(d => d.ref));
}
async function commitDeletes(refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const b = writeBatch(db); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit();
  }
}
async function qAction(q, act) {
  const qref = dref('questions', q.id);
  if (act === 'present') {
    document.body.classList.toggle('present');
    if (document.body.classList.contains('present')) { toast('按 Esc 離開投影模式'); document.documentElement.requestFullscreen?.().catch(() => {}); }
    return;
  }
  if (act === 'edit') return openEditor(q);
  if (act === 'dup') {
    const id = newId(); const { id: _, ...rest } = q;
    const b = writeBatch(db);
    b.set(dref('questions', id), { ...rest, title: q.title + '（複製）', status: 'draft', showResult: false, correct: [], itemsCorrect: null, stats: null, createdAt: serverTimestamp() });
    b.set(dref('keys', id), { correct: KEYS[q.id] || [], items: (KEYX[q.id] || {}).items || [] });
    await b.commit(); selectQ(id); return;
  }
  if (act === 'del') {
    if (!confirm('刪除這一題和所有作答？')) return;
    await deleteAnswersOf(q.id);
    const b = writeBatch(db); b.delete(qref); b.delete(dref('keys', q.id));
    if (C.currentQ === q.id) b.update(doc(db, 'courses', C.id), { currentQ: null });
    await b.commit(); selectQ(null); return;
  }
  if (act === 'start') {
    const b = writeBatch(db);
    b.update(qref, { status: 'live', showResult: false, correct: [], itemsCorrect: null, stats: null, openedAt: serverTimestamp(), startAt: null, endAt: null });
    b.update(doc(db, 'courses', C.id), { currentQ: q.id });
    return b.commit();
  }
  if (act === 'stop') return updateDoc(qref, { status: 'closed', closedAt: serverTimestamp(), startAt: null, endAt: null });
  if (act === 'reveal') {
    const b = writeBatch(db);
    b.update(qref, { showResult: true, correct: KEYS[q.id] || [], itemsCorrect: q.type === 'quiz' ? ((KEYX[q.id] || {}).items || []) : null, stats: statsFor(q, ANS) });
    b.update(doc(db, 'courses', C.id), { currentQ: q.id });
    return b.commit();
  }
  if (act === 'hide') return updateDoc(qref, { showResult: false, correct: [], itemsCorrect: null, stats: null });
  if (act === 'reset') {
    if (!confirm('清除這一題所有學生的作答？')) return;
    await deleteAnswersOf(q.id);
    return updateDoc(qref, { status: 'draft', showResult: false, correct: [], itemsCorrect: null, stats: null });
  }
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { document.body.classList.remove('present'); $('#lightbox').classList.add('hidden'); } });
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('present'); });

// ---------- question editor ----------
$('#newQBtn').onclick = () => { closeMenus(); $('#chooser').classList.remove('hidden'); };
$('#chClose').onclick = () => $('#chooser').classList.add('hidden');
$$('#chooser [data-new]').forEach(b => b.onclick = () => { $('#chooser').classList.add('hidden'); openEditor(null, b.dataset.new); });
function openEditor(q, preset) {
  editing = q; qmImage = undefined;
  quickStart = !q && preset === 'quick';
  if (quickStart) preset = 'single';
  $('#qmTitle').textContent = q ? '編輯' : quickStart ? '⚡ 快問快答（儲存後立即開始作答）' : '新增：' + TYPE_LABEL[preset || 'single'];
  $('#qmSave').textContent = quickStart ? '▶ 開始作答' : '儲存';
  $('#qmType').value = q ? (q.type === 'image' ? 'text' : q.type) : (preset === 'image' ? 'text' : preset || 'single');
  const pr = q ? (q.type === 'image' ? 'must' : q.photo || 'no') : 'opt';
  $$('input[name=photoRule]').forEach(r => r.checked = r.value === pr);
  // 交卷規則／答題設定
  $$('input[name=lockRule]').forEach(r => r.checked = r.value === (q && q.lock ? '1' : '0'));
  $('#setShuffleQ').checked = !!(q && q.shuffleQ); $('#setShuffleO').checked = !!(q && q.shuffleO); $('#setAnon').checked = !!(q && q.anon);
  // 計分考卷
  $('#qzItems').innerHTML = '';
  if (q && (q.type === 'quiz' || q.type === 'survey')) { const ki = q.type === 'quiz' ? keyItems(q) : []; (q.items || []).forEach((it, i) => addQzItem(it, ki[i] || [])); }
  else { addQzItem({ type: 'single' }); }
  qzTotal();
  // 同儕互評
  $('#prGroups').value = q && q.type === 'peer' ? q.groups.join('\n') : Array.from({ length: 6 }, (_, i) => `第${i + 1}組`).join('\n');
  $('#prCritRows').innerHTML = '';
  if (q && q.type === 'peer') q.criteria.forEach((c, k) => addCrit({ name: c, max: critMax(q, k), lo: ((q.scales || [])[k] || {}).lo || '', hi: ((q.scales || [])[k] || {}).hi || '' }));
  else ['內容', '表達', '創意', '時間掌控'].forEach(c => addCrit({ name: c }));
  $('#prComment').checked = q && q.type === 'peer' ? !!q.comment : true;
  $('#prUseRoster').checked = !!(q && q.type === 'peer' && q.roster);
  $('#qmFolder').value = q ? (q.folder || '') : (curFolder || '');
  $('#qmText').value = q ? q.title : '';
  $('#qmImg').value = '';
  setImgPrev(q && q.image);
  $('#qmOpts').innerHTML = '';
  const key = q ? KEYS[q.id] || [] : [];
  (q && q.options && q.options.length ? q.options : ['', '', '', '']).forEach((o, i) => addOpt(o, key.includes(i), q && q.optImgs ? q.optImgs[i] : null));
  $('#qmOther').checked = !!(q && q.other);
  $('#qmLimit').checked = !!(q && q.limit); $('#qmLimitM').value = (q && q.limit && q.limit.m) || 'max'; $('#qmLimitN').value = (q && q.limit && q.limit.n) || 2;
  syncType();
  $('#qModal').classList.remove('hidden');
  $('#qmText').focus();
}
function setImgPrev(src) { $('#qmImgPrev').classList.toggle('hidden', !src); $('#qmImgDel').classList.toggle('hidden', !src); if (src) $('#qmImgPrev').src = src; }
$('#qmImg').onchange = async e => { const f = e.target.files[0]; if (!f) return; qmImage = await resizeImage(f, 1200); setImgPrev(qmImage); };
$('#qmImgDel').onclick = () => { qmImage = null; $('#qmImg').value = ''; setImgPrev(null); };
function addOpt(v = '', ok = false, img = null) {
  const n = $('#qmOpts').children.length; if (n >= 10) return;
  const d = document.createElement('div'); d.className = 'opt-row'; d._img = img || null;
  d.innerHTML = `<b style="width:18px">${LETTERS[n]}</b><input type="text" value="${esc(v)}"><input type="checkbox" ${ok ? 'checked' : ''} title="正確答案"><label class="opt-imgbtn" title="選項圖片">🖼<input type="file" accept="image/*" hidden></label><img class="opt-thumb hidden" title="點一下移除圖片"><button class="ghost small opt-del">✕</button>`;
  const th = d.querySelector('.opt-thumb'), showT = () => { th.classList.toggle('hidden', !d._img); if (d._img) th.src = d._img; };
  d.querySelector('input[type=file]').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { d._img = await resizeImage(f, 600, 90000); showT(); } catch { toast('圖片讀取失敗'); } };
  th.onclick = () => { if (confirm('移除這個選項的圖片？')) { d._img = null; showT(); } };
  showT();
  d.querySelector('.opt-del').onclick = () => { d.remove(); [...$('#qmOpts').children].forEach((x, i) => x.querySelector('b').textContent = LETTERS[i]); };
  $('#qmOpts').appendChild(d);
}
$('#qmAddOpt').onclick = () => addOpt();
$('#qmType').onchange = syncType;
function syncType() {
  const t = $('#qmType').value;
  $('#qmOptsBox').classList.toggle('hidden', !['single', 'multi'].includes(t));
  $('#photoBox').classList.toggle('hidden', t !== 'text');
  $('#qmLimitRow').classList.toggle('hidden', t !== 'multi');
  $('#qzBox').classList.toggle('hidden', t !== 'quiz' && t !== 'survey');
  $('#qzBox').classList.toggle('survey-mode', t === 'survey');
  $('#qzLabel').textContent = t === 'survey' ? '題組題目（不計分）' : '考卷題目（單選／複選自動計分；問答題由老師評分）';
  $('#prBox').classList.toggle('hidden', t !== 'peer');
  $('#setBox').classList.toggle('hidden', false);
  $('#orderSet').classList.toggle('hidden', !['quiz', 'survey'].includes(t));
  $('#anonWrap').classList.toggle('hidden', ['quiz', 'peer'].includes(t));
  $('#qmImgBox').classList.toggle('hidden', t === 'peer');
  $('#qmTextLabel').textContent = t === 'quiz' ? '考卷名稱／說明' : t === 'survey' ? '題組／問卷名稱（例如：期中回饋問卷）' : t === 'peer' ? '互評敘述（例如：期末報告互評，根據同學的表現評分）' : '題目';
}
function addQzItem(it = {}, correct = []) {
  const type = it.type || 'single';
  const d = document.createElement('div'); d.className = 'qz-item'; d.dataset.type = type;
  d.innerHTML = `<div class="row small" style="gap:6px"><b class="qz-no"></b><span class="pill">${TYPE_LABEL[type]}</span><div class="spacer"></div><span class="qz-pts-label">配分</span> <input type="number" class="qz-pts" min="0" max="100" value="${it.points ?? 10}"><button class="ghost small qz-del" title="刪除">✕</button></div>
    <textarea class="qz-title" rows="2" placeholder="題目" style="margin-top:6px">${esc(it.title || '')}</textarea>
    ${type !== 'text' ? '<div class="qz-opts" style="margin-top:6px"></div><button class="small qz-addopt">＋ 選項</button> <span class="small muted qz-correct-hint">勾選＝正確答案</span>' : '<p class="small muted qz-correct-hint" style="margin:4px 0 0">學生輸入文字，老師在結果頁給分。</p>'}`;
  const optsBox = d.querySelector('.qz-opts');
  const addO = (v = '', ok = false) => {
    const n = optsBox.children.length; if (n >= 10) return;
    const r = document.createElement('div'); r.className = 'opt-row';
    r.innerHTML = `<b style="width:18px">${LETTERS[n]}</b><input type="text" value="${esc(v)}"><input type="checkbox" ${ok ? 'checked' : ''} title="正確答案"><button class="ghost small">✕</button>`;
    r.querySelector('button').onclick = () => { r.remove(); [...optsBox.children].forEach((x, i) => x.querySelector('b').textContent = LETTERS[i]); };
    optsBox.appendChild(r);
  };
  if (optsBox) { (it.options && it.options.length ? it.options : ['', '', '', '']).forEach((o, i) => addO(o, correct.includes(i))); d.querySelector('.qz-addopt').onclick = () => addO(); }
  d.querySelector('.qz-del').onclick = () => { d.remove(); qzTotal(); };
  d.querySelector('.qz-pts').oninput = qzTotal;
  $('#qzItems').appendChild(d); qzTotal();
}
function qzTotal() {
  const items = [...$('#qzItems').children];
  items.forEach((d, i) => d.querySelector('.qz-no').textContent = `第 ${i + 1} 題`);
  $('#qzTotal').textContent = items.reduce((s, d) => s + (Number(d.querySelector('.qz-pts').value) || 0), 0);
}
$$('#qzBox [data-add]').forEach(b => b.onclick = () => addQzItem({ type: b.dataset.add }));
$('#prRoster').onclick = () => {
  const g = groupsOf(); if (!g.length) return toast('這門課還沒有分組名單（學生 → 分組名單）');
  $('#prGroups').value = g.map(x => x.name).join('\n'); $('#prUseRoster').checked = true; toast('已帶入分組名單');
};
$('#prGen').onclick = () => { const n = Math.min(30, Math.max(1, Number($("#prN").value) || 6)); $('#prGroups').value = Array.from({ length: n }, (_, i) => `第${i + 1}組`).join('\n'); };
const lines = v => v.split('\n').map(x => x.trim()).filter(Boolean);
function addCrit(c = {}) {
  const d = document.createElement('div'); d.className = 'crit-edit';
  const max = Number(c.max) || 5;
  d.innerHTML = `<div class="row small" style="gap:6px"><b class="cr-no"></b><input class="cr-name" placeholder="例：參與度" value="${esc(c.name || '')}" style="flex:2">
      評分區間 1– <select class="cr-max" style="width:auto">${[3, 4, 5, 7, 10].map(v => `<option ${v === max ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <button class="ghost small cr-del" title="刪除項目">✕</button></div>
    <div class="row small" style="gap:6px;margin-top:6px"><span class="muted">評分敘述（選填）</span><input class="cr-lo" placeholder="最低：例 非常差" value="${esc(c.lo || '')}"><input class="cr-hi" placeholder="最高：例 非常好" value="${esc(c.hi || '')}"></div>`;
  d.querySelector('.cr-del').onclick = () => { d.remove(); critNo(); };
  $('#prCritRows').appendChild(d); critNo();
}
function critNo() { [...$('#prCritRows').children].forEach((d, i) => d.querySelector('.cr-no').textContent = i + 1); }
$('#prAddCrit').onclick = () => { if ($('#prCritRows').children.length < 8) addCrit({}); };
$('#qmCancel').onclick = () => $('#qModal').classList.add('hidden');
$('#qmSave').onclick = async () => {
  const type = $('#qmType').value;
  const choice = ['single', 'multi'].includes(type);
  const rows = choice ? [...$('#qmOpts').children].map(d => ({ t: d.querySelector('input[type=text]').value.trim().slice(0, 300), ok: d.querySelector('input[type=checkbox]').checked, img: d._img || null })).filter(r => r.t || r.img) : [];
  const data = { type, folder: $('#qmFolder').value.trim().slice(0, 100), title: $('#qmText').value.trim().slice(0, 2000), options: rows.map(r => r.t) };
  const correct = rows.map((r, i) => r.ok ? i : -1).filter(i => i >= 0);
  if (qmImage !== undefined && type !== 'peer') data.image = qmImage;
  if (choice) {
    data.optImgs = rows.some(r => r.img) ? rows.map(r => r.img) : null;
    data.other = $('#qmOther').checked;
    const n = Math.max(1, Math.min(rows.length, Number($('#qmLimitN').value) || 1));
    data.limit = type === 'multi' && $('#qmLimit').checked ? { m: $('#qmLimitM').value, n } : null;
    if (JSON.stringify(data).length + (data.image || '').length > 950000) return toast('圖片太多或太大，請減少幾張');
  }
  if (type === 'text') data.photo = ($$('input[name=photoRule]').find(r => r.checked) || {}).value || 'opt';
  if (!data.title) return toast(type === 'quiz' ? '請輸入考卷名稱' : type === 'peer' ? '請輸入活動名稱' : '請輸入題目');
  if (choice && data.options.length < 2) return toast('至少兩個選項');
  let keyDoc = { correct };
  if (type === 'quiz' || type === 'survey') {
    const survey = type === 'survey';
    const blocks = [...$('#qzItems').children];
    if (!blocks.length) return toast('請至少加入一題');
    const items = [], kItems = [];
    for (const [i, d] of blocks.entries()) {
      const t = d.dataset.type, title = d.querySelector('.qz-title').value.trim().slice(0, 2000);
      if (!title) return toast(`第 ${i + 1} 題還沒有題目`);
      const rows = t === 'text' ? [] : [...d.querySelectorAll('.opt-row')].map(r => ({ t: r.querySelector('input[type=text]').value.trim().slice(0, 300), ok: r.querySelector('input[type=checkbox]').checked })).filter(r => r.t);
      if (t !== 'text' && rows.length < 2) return toast(`第 ${i + 1} 題至少要兩個選項`);
      if (!survey && t !== 'text' && !rows.some(r => r.ok)) return toast(`第 ${i + 1} 題請勾選正確答案`);
      items.push({ type: t, title, points: survey ? 0 : Math.max(0, Number(d.querySelector('.qz-pts').value) || 0), options: rows.map(r => r.t) });
      kItems.push({ c: survey ? [] : rows.map((r, j) => r.ok ? j : -1).filter(j => j >= 0) });
    }
    data.items = items; keyDoc = { correct: [], items: survey ? [] : kItems };
    data.shuffleQ = $('#setShuffleQ').checked; data.shuffleO = $('#setShuffleO').checked;
  }
  data.lock = ($$('input[name=lockRule]').find(r => r.checked) || {}).value === '1';
  data.anon = !['quiz', 'peer'].includes(type) && $('#setAnon').checked;
  if (type === 'peer') {
    const groups = lines($('#prGroups').value).map(x => x.slice(0, 40)).slice(0, 30);
    const rowsC = [...$('#prCritRows').children].map(d => ({ name: d.querySelector('.cr-name').value.trim().slice(0, 40), max: Number(d.querySelector('.cr-max').value) || 5, lo: d.querySelector('.cr-lo').value.trim().slice(0, 20), hi: d.querySelector('.cr-hi').value.trim().slice(0, 20) })).filter(c => c.name);
    if (groups.length < 1) return toast('至少要一組');
    if (!rowsC.length) return toast('至少要一個互評項目');
    Object.assign(data, { groups, criteria: rowsC.map(c => c.name), scales: rowsC.map(c => ({ max: c.max, lo: c.lo, hi: c.hi })), max: Math.max(...rowsC.map(c => c.max)), comment: $('#prComment').checked, roster: $('#prUseRoster').checked });
  }
  try {
    const id = editing ? editing.id : newId();
    const b = writeBatch(db);
    if (editing) {
      if (editing.showResult) { data.correct = correct; if (type === 'quiz') data.itemsCorrect = keyDoc.items; }
      b.update(dref('questions', id), data);
    } else b.set(dref('questions', id), { ...data, image: data.image || null, status: 'draft', showResult: false, correct: [], itemsCorrect: null, stats: null, createdAt: serverTimestamp() });
    b.set(dref('keys', id), keyDoc, { merge: true });
    if (quickStart) {
      b.update(dref('questions', id), { status: 'live', openedAt: serverTimestamp() });
      b.update(doc(db, 'courses', C.id), { currentQ: id });
    }
    await b.commit();
    $('#qModal').classList.add('hidden');
    if (quickStart || (editing && selQ === id)) selectQ(id);
    else { curFolder = data.folder || null; $('#qSearch').value = ''; flashId = lastSaved = id; selectQ(null); toast(editing ? '已儲存' : `已新增到「${data.folder || '課程題庫'}」，按 ▶ 開放作答 開始`); }
  } catch (e) { fail(e); }
};

// ---------- 題庫 tools: select / move / copy between courses ----------
$('#selToggle').onclick = e => { e.preventDefault(); closeMenus(); selMode = true; selSet = new Set(); renderQList(); toast('勾選要移動的題目，再按「移至資料夾…」'); };
$('#bulkMove').onclick = async () => {
  if (!selSet.size) return toast('請先勾選題目');
  const f = await pickFolder(`把 ${selSet.size} 題移到…`, curFolder || '');
  if (f === null) return;
  try {
    await ensureFolder(f);
    const b = writeBatch(db); selSet.forEach(id => b.update(dref('questions', id), { folder: f })); await b.commit();
    toast(`已移動 ${selSet.size} 題`); selSet = new Set(); selMode = false; renderQList();
  } catch (e) { fail(e); }
};
$('#bulkDel').onclick = async () => {
  if (!selSet.size) return toast('請先勾選題目');
  if (!confirm(`刪除 ${selSet.size} 題和它們的所有作答？`)) return;
  try {
    for (const id of selSet) {
      await deleteAnswersOf(id);
      const b = writeBatch(db); b.delete(dref('questions', id)); b.delete(dref('keys', id)); await b.commit();
    }
    if (selSet.has(selQ)) selectQ(null);
    toast('已刪除'); selSet = new Set(); selMode = false; renderQList();
  } catch (e) { fail(e); }
};
let xfMode = 'export', xfSrcQs = [];
async function myOtherCourses() {
  const snap = await getDocs(query(collection(db, 'courses'), where('owner', '==', user.uid)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => c.id !== C.id).sort((a, b) => (b.semester || '').localeCompare(a.semester || ''));
}
async function openXfer(mode) {
  xfMode = mode;
  const cs = await myOtherCourses().catch(fail);
  if (!cs || !cs.length) return toast('沒有其他課程');
  $('#xfTitle').textContent = mode === 'export' ? `匯出 ${selSet.size} 題至其他課程` : '從其他課程匯入題目';
  $('#xfCourse').innerHTML = '<option value="">— 請選擇 —</option>' + cs.map(c => `<option value="${c.id}">${esc(c.semester || '')} ${esc(c.name)}</option>`).join('');
  $('#xfQs').classList.add('hidden'); $('#xfQs').innerHTML = '';
  $('#xfHint').textContent = mode === 'export' ? '題目會複製一份到選擇的課程（不含學生作答）。' : '選課程後，勾選要匯入的題目（不含學生作答）。';
  $('#xferModal').classList.remove('hidden');
}
$('#bulkCopy').onclick = () => { if (!selSet.size) return toast('請先勾選題目'); openXfer('export'); };
$('#importBtn').onclick = e => { e.preventDefault(); closeMenus(); openXfer('import'); };
$('#xfClose').onclick = $('#xfCancel').onclick = () => $('#xferModal').classList.add('hidden');
$('#xfCourse').onchange = async () => {
  if (xfMode !== 'import' || !$('#xfCourse').value) return;
  try {
    const snap = await getDocs(collection(db, 'courses', $('#xfCourse').value, 'questions'));
    xfSrcQs = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.folder || '').localeCompare(b.folder || '') || (toDate(a.createdAt) || 0) - (toDate(b.createdAt) || 0));
    $('#xfQs').innerHTML = xfSrcQs.length ? `<label class="inline small"><input type="checkbox" id="xfAll"> 全選</label>` + xfSrcQs.map(q => `<label class="xf-q"><input type="checkbox" value="${q.id}"><span><span class="small muted">${esc(q.folder || '未分類')} · ${TYPE_LABEL[q.type]}</span><br>${esc(q.title)}</span></label>`).join('') : '<p class="muted small">這門課沒有題目</p>';
    $('#xfQs').classList.remove('hidden');
    const all = $('#xfAll'); if (all) all.onchange = () => $$('#xfQs .xf-q input').forEach(c => c.checked = all.checked);
  } catch (e) { fail(e); }
};
async function copyQuestions(fromCid, qs, toCid) {
  for (const q of qs) {
    const k = await getDoc(doc(db, 'courses', fromCid, 'keys', q.id));
    const kd = k.exists() ? k.data() : {};
    const { id: _, ...rest } = q;
    const nid = newId();
    const b = writeBatch(db);
    b.set(doc(db, 'courses', toCid, 'questions', nid), { ...rest, status: 'draft', showResult: false, correct: [], itemsCorrect: null, stats: null, openedAt: null, closedAt: null, createdAt: serverTimestamp() });
    b.set(doc(db, 'courses', toCid, 'keys', nid), { correct: kd.correct || [], items: kd.items || [] });
    await b.commit();
  }
}
$('#xfGo').onclick = async () => {
  const target = $('#xfCourse').value; if (!target) return toast('請選擇課程');
  try {
    $('#xfGo').disabled = true;
    if (xfMode === 'export') {
      await copyQuestions(C.id, Q.filter(q => selSet.has(q.id)), target);
      toast(`已匯出 ${selSet.size} 題`); selSet = new Set(); selMode = false; renderQList();
    } else {
      const ids = $$('#xfQs .xf-q input:checked').map(c => c.value);
      if (!ids.length) { $('#xfGo').disabled = false; return toast('請勾選題目'); }
      await copyQuestions(target, xfSrcQs.filter(q => ids.includes(q.id)), C.id);
      toast(`已匯入 ${ids.length} 題`);
    }
    $('#xferModal').classList.add('hidden');
  } catch (e) { fail(e); } finally { $('#xfGo').disabled = false; }
};

// ---------- 點名 roll call: 快速簽到 / GPS簽到 / 教師手動點名 ----------
const STATUS = ['出席', '遲到', '請假', '缺席'];
// 簽到碼: crypto-random 4 digits; skips easy-to-guess ones (0004, 1111, 1234, 4321, 2020…) and the previous code
let lastRcCode = '';
function newRcCode() {
  const weak = c => /^(\d)\1\1\1$/.test(c) || '0123456789'.includes(c) || '9876543210'.includes(c) || /^00/.test(c) || /^(\d\d)\1$/.test(c) || /^(19|20)\d\d$/.test(c);
  let c;
  do { const a = new Uint32Array(1); crypto.getRandomValues(a); c = String(a[0] % 10000).padStart(4, '0'); } while (weak(c) || c === lastRcCode);
  return (lastRcCode = c);
}
// optional: change the code every 30 s while the roll call is open (a code sent to friends off campus expires fast)
setInterval(() => {
  if (!C || !$('#rcRotate') || !$('#rcRotate').checked) return;
  RC.filter(r => r.status === 'open' && r.mode !== 'gps' && r.mode !== 'manual').forEach(r => updateDoc(dref('rollkeys', r.id), { code: newRcCode() }).catch(e => console.error(e)));
}, 30000);
function weekdayLabel(d) { return d.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }); }
async function startRc(extra) {
  if (RC.some(r => r.status === 'open') && !confirm('還有一個點名沒有結束，要再開一個新的嗎？')) return;
  try {
    const id = newId(), late = Math.max(0, Number($('#rcLate').value) || 0);
    const b = writeBatch(db);
    b.set(dref('rollcalls', id), { title: weekdayLabel(new Date()), status: 'open', mode: 'code', lateAfter: late, openedAt: serverTimestamp(), closedAt: null, ...extra });
    b.set(dref('rollkeys', id), { code: newRcCode(), marks: {} });
    await b.commit(); selectRc(id);
  } catch (e) { fail(e); }
}
$('#rcStart').onclick = () => startRc({});
$('#rcGps').onclick = () => {
  if (!navigator.geolocation) return toast('這台裝置不支援定位');
  toast('取得老師位置中…（請允許瀏覽器使用位置）');
  navigator.geolocation.getCurrentPosition(p => startRc({ mode: 'gps', lat: p.coords.latitude, lng: p.coords.longitude, radius: Number($('#rcRadius').value) || 100, acc: Math.round(p.coords.accuracy || 0) }),
    err => toast(err.code === 1 ? '請允許瀏覽器使用位置後再試' : '無法取得位置，請再試一次'), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
};
$('#rcManual').onclick = async () => {
  try {
    const id = newId(), b = writeBatch(db);
    b.set(dref('rollcalls', id), { title: weekdayLabel(new Date()), status: 'manual', mode: 'manual', lateAfter: 0, openedAt: serverTimestamp(), closedAt: null });
    b.set(dref('rollkeys', id), { code: newRcCode(), marks: {} });
    await b.commit(); selectRc(id);
  } catch (e) { fail(e); }
};
$('#rcDl').onclick = () => $('#expRc').click();
function selectRc(id) { selRc = id; rcSummary = null; renderRc(); }
// status of one student in one roll call: manual mark > check-in time > absent
function rcStatus(r, key, chk, sid) {
  const m = ((key || {}).marks || {})[sid];
  if (m) return { s: m, manual: true, at: chk && chk.at, dist: chk && chk.dist };
  if (chk) {
    const late = r.lateAfter > 0 && toDate(r.openedAt) && toDate(chk.at) && (toDate(chk.at) - toDate(r.openedAt)) > r.lateAfter * 60000;
    return { s: late ? '遲到' : '出席', at: chk.at, dist: chk.dist };
  }
  return { s: r.status === 'open' ? '未簽到' : r.status === 'manual' ? '未點' : '缺席' };
}
const chipCls = s => s === '出席' ? 'done' : s === '遲到' ? 'late' : s === '請假' ? 'res' : (s === '未簽到' || s === '未點') ? '' : 'abs';
function rcRows(r) {
  const key = RCK[r.id] || {}, bySid = {};
  CHK_ALL.filter(c => c.rid === r.id).forEach(c => { if (!bySid[c.studentId] || toDate(c.at) < toDate(bySid[c.studentId].at)) bySid[c.studentId] = c; });
  return studentList().map(st => ({ st, ...rcStatus(r, key, bySid[st.studentId], st.studentId) }));
}
const modeLabel = r => r.mode === 'gps' ? '📍 GPS' : r.mode === 'manual' ? '✍️ 手動' : '⚡ 快速';
function renderRc() {
  if (!C) return;
  $('#rcCount').textContent = `共有 ${RC.length} 張出席紀錄表`;
  $('#rcList').innerHTML = RC.map(r => {
    const rows = rcRows(r), n = rows.filter(x => x.s === '出席' || x.s === '遲到').length, tot = rows.length;
    return `<div class="qitem ${r.id === selRc ? 'on' : ''}" data-rc="${r.id}"><div class="row small muted" style="gap:6px">${r.status === 'open' ? '<span class="pill live">點名中</span>' : r.status === 'manual' ? '<span class="pill">手動點名</span>' : '<span class="pill closed">已結束</span>'}${modeLabel(r)}</div>
      <div class="row"><div class="t">${ymdhm(r.openedAt) || esc(r.title)}</div><div class="spacer"></div><span class="small">出席人數：<b>${n}/${tot}</b> ${tot ? Math.round(n * 100 / tot) : 0}%</span></div></div>`;
  }).join('') || '<p class="muted small">還沒有點名紀錄</p>';
  $$('#rcList [data-rc]').forEach(el => el.onclick = () => selectRc(el.dataset.rc));
  if (rcSummary) return renderRcSummary();
  const r = RC.find(x => x.id === selRc);
  if (!r) { $('#rcMain').innerHTML = '<div class="card muted">左側選擇一種點名方式，或點選一張出席紀錄表。</div>'; return; }
  const key = RCK[r.id] || {}, rows = rcRows(r);
  const cnt = s => rows.filter(x => x.s === s).length;
  const live = r.status === 'open', manual = r.mode === 'manual', gps = r.mode === 'gps';
  const mk = (sid, cur) => `<div class="mk-btns">${STATUS.map((s, i) => `<button class="s${i + 1} ${cur === s ? 'on' : ''}" data-mk="${esc(sid)}" data-v="${s}">${s}</button>`).join('')}</div>`;
  let h = `<div class="card">
    <div class="row wrap noprez" style="gap:8px;margin-bottom:10px">
      ${manual ? '<button class="primary" data-rcact="allin">全部設為出席</button><button data-rcact="done">完成點名</button>' : live ? `<button class="live" data-rcact="close">■ 結束點名</button>${gps ? '' : '<button data-rcact="code">換一組簽到碼</button>'}` : '<button data-rcact="reopen">重新開放簽到</button>'}
      ${!manual ? '<button data-rcact="present">投影</button>' : ''}<div class="spacer"></div><button data-rcact="dl">下載這次</button><button class="danger" data-rcact="del">刪除</button>
    </div>
    <div class="row" style="align-items:flex-start;gap:24px;flex-wrap:wrap">
      <div style="flex:1;min-width:220px">
        <div class="small muted">${live ? '<span class="pill live">● 點名中</span>' : manual ? '<span class="pill">✍️ 教師手動點名</span>' : '<span class="pill closed">已結束</span>'} ${ymdhm(r.openedAt)} · ${modeLabel(r)}${r.lateAfter && !manual ? ` · 超過 ${r.lateAfter} 分鐘算遲到` : ''}</div>
        ${live && !gps ? `<div class="small muted" style="margin-top:14px">簽到碼</div><div class="rc-code">${esc(key.code || '----')}</div><div class="small muted">學生：手機 → 課程 → 點名簽到 → 輸入簽到碼</div>` : ''}
        ${live && gps ? `<div class="rc-code" style="font-size:40px;letter-spacing:2px">📍 GPS 簽到中</div><div class="small muted">學生：手機 → 課程 → 點名簽到 → 取得位置並簽到（${r.radius} 公尺內）</div>` : ''}
        ${manual ? '<p class="small muted" style="margin-top:10px">不用手機：直接點每位學生的狀態。沒點的算「缺席」。</p>' : ''}
      </div>
      <div class="row" style="gap:20px">
        <div class="stat"><span class="small muted">出席</span><span class="bignum" style="color:var(--ok)">${cnt('出席')}</span></div>
        <div class="stat"><span class="small muted">遲到</span><span class="bignum" style="color:#b45309">${cnt('遲到')}</span></div>
        <div class="stat"><span class="small muted">請假</span><span class="bignum" style="color:var(--brand)">${cnt('請假')}</span></div>
        <div class="stat"><span class="small muted">${live ? '未簽到' : manual ? '未點' : '缺席'}</span><span class="bignum" style="color:var(--warn)">${cnt(live ? '未簽到' : manual ? '未點' : '缺席') + (manual ? cnt('缺席') : 0)}</span></div>
      </div>
    </div>
    <table class="noprez" style="margin-top:14px"><tr><th>學號</th><th>姓名</th><th>狀態</th>${manual ? '' : `<th>簽到時間</th>${gps ? '<th>距離</th>' : ''}`}<th>${manual ? '點名' : '手動設定'}</th></tr>
    ${rows.map(x => `<tr><td>${esc(x.st.studentId)}</td><td>${esc(x.st.name)}</td><td><span class="chip ${chipCls(x.s)}">${x.s}</span>${x.manual && !manual ? ' <span class="small muted">（手動）</span>' : ''}</td>
      ${manual ? '' : `<td class="muted">${x.at ? fmtTime(x.at) : ''}</td>${gps ? `<td class="muted">${x.dist != null ? x.dist + ' m' : ''}</td>` : ''}`}
      <td>${manual ? mk(x.st.studentId, (key.marks || {})[x.st.studentId]) : `<select class="rc-mark" data-sid="${esc(x.st.studentId)}" style="width:auto;padding:3px 6px"><option value="">自動</option>${STATUS.map(s => `<option ${((key.marks || {})[x.st.studentId] === s) ? 'selected' : ''}>${s}</option>`).join('')}</select>`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">還沒有學生</td></tr>'}
    </table>
    ${manual ? '' : '<p class="small muted noprez">「自動」＝依簽到時間判斷。學生如果沒手機，可以直接在這裡設定。</p>'}
  </div>`;
  $('#rcMain').innerHTML = h;
  $$('#rcMain [data-rcact]').forEach(b => b.onclick = () => rcAction(r, b.dataset.rcact, rows).catch(fail));
  $$('#rcMain .rc-mark').forEach(sel => sel.onchange = () => updateDoc(dref('rollkeys', r.id), { ['marks.' + sel.dataset.sid]: sel.value || null }).then(() => toast('已更新')).catch(fail));
  $$('#rcMain [data-mk]').forEach(b => b.onclick = () => {
    const cur = (key.marks || {})[b.dataset.mk];
    updateDoc(dref('rollkeys', r.id), { ['marks.' + b.dataset.mk]: cur === b.dataset.v ? null : b.dataset.v }).catch(fail);
  });
}
async function rcAction(r, act, rows) {
  const ref = dref('rollcalls', r.id);
  if (act === 'close') { await updateDoc(ref, { status: 'closed', closedAt: serverTimestamp() }); r.status = 'closed'; RC = RC.map(x => x.id === r.id ? { ...x, status: 'closed' } : x); return publishStats(true); }
  if (act === 'reopen') return updateDoc(ref, { status: 'open', closedAt: null });
  if (act === 'code') return updateDoc(dref('rollkeys', r.id), { code: newRcCode() });
  if (act === 'allin') { const marks = {}; rows.forEach(x => { if (!((RCK[r.id] || {}).marks || {})[x.st.studentId]) marks['marks.' + x.st.studentId] = '出席'; }); return Object.keys(marks).length ? updateDoc(dref('rollkeys', r.id), marks) : null; }
  if (act === 'done') { await updateDoc(ref, { closedAt: serverTimestamp() }); toast('已完成點名'); return publishStats(true); }
  if (act === 'present') { document.body.classList.add('present', 'present-rc'); document.documentElement.requestFullscreen?.().catch(() => {}); toast('按 Esc 離開投影'); return; }
  if (act === 'dl') {
    const lines = [['學號', '姓名', '狀態', '簽到時間', '距離(公尺)'], ...rows.map(x => [x.st.studentId, x.st.name, x.s === '未點' ? '缺席' : x.s, x.at ? isoTime(x.at) : '', x.dist ?? ''])];
    return download(`${C.name}_點名_${ymdhm(r.openedAt).replace(/[: ]/g, '')}.csv`, '﻿' + lines.map(l => l.map(csvCell).join(',')).join('\r\n'), 'text/csv');
  }
  if (act === 'del') {
    if (!confirm(`刪除 ${ymdhm(r.openedAt)} 這張出席紀錄表和所有簽到？`)) return;
    await commitDeletes(CHK_ALL.filter(c => c.rid === r.id).map(c => dref('checkins', c.id)));
    const b = writeBatch(db); b.delete(ref); b.delete(dref('rollkeys', r.id)); await b.commit();
    selectRc(null);
  }
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('present-rc'); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') document.body.classList.remove('present-rc'); });

async function loadAllCheckins() { return (await getDocs(col('checkins'))).docs.map(d => d.data()); }
function attendanceMatrix(all) {
  const rcs = [...RC].sort((a, b) => (toDate(a.openedAt) || 0) - (toDate(b.openedAt) || 0));
  const studs = studentList();
  const rows = studs.map(st => {
    const cells = rcs.map(r => {
      const mine = all.filter(c => c.rid === r.id && c.studentId === st.studentId).sort((a, b) => toDate(a.at) - toDate(b.at))[0];
      return rcStatus(r, RCK[r.id], mine, st.studentId).s;
    });
    const present = cells.filter(s => s === '出席' || s === '遲到').length;
    return { st, cells, present, rate: rcs.length ? Math.round(present * 100 / rcs.length) : 0 };
  });
  return { rcs, rows };
}
$('#rcSummaryBtn').onclick = async () => {
  rcSummary = attendanceMatrix(CHK_ALL); selRc = null; renderRc();
};
function renderRcSummary() {
  const { rcs, rows } = rcSummary;
  const short = r => { const d = toDate(r.openedAt); return d ? `${d.getMonth() + 1}/${d.getDate()}` : '—'; };
  const sym = { '出席': '✓', '遲到': '遲', '請假': '假', '缺席': '✗', '未簽到': '·' };
  $('#rcMain').innerHTML = `<div class="card"><div class="row"><h3>出席統計</h3><div class="spacer"></div><button class="small" id="rcSumClose">關閉</button></div>
    <p class="small muted">✓ 出席 · 遲 遲到 · 假 請假 · ✗ 缺席。出席率＝(出席＋遲到) ÷ 點名次數。</p>
    <div style="overflow:auto"><table class="rank-table"><tr><th>學號</th><th>姓名</th>${rcs.map(r => `<th>${short(r)}</th>`).join('')}<th>出席率</th></tr>
    ${rows.map(x => `<tr><td>${esc(x.st.studentId)}</td><td>${esc(x.st.name)}</td>${x.cells.map(s => `<td><span class="chip ${chipCls(s)}" style="padding:1px 7px">${sym[s] || s}</span></td>`).join('')}<td><b>${x.rate}%</b></td></tr>`).join('') || '<tr><td class="muted" colspan="3">還沒有資料</td></tr>'}
    </table></div></div>`;
  $('#rcSumClose').onclick = () => { rcSummary = null; renderRc(); };
}
$('#expRc').onclick = async () => {
  try {
    const { rcs, rows } = attendanceMatrix(CHK_ALL);
    const head = ['學號', '姓名', ...rcs.map(r => ymdhm(r.openedAt) || r.title), '出席次數', '出席率'];
    const lines = [head, ...rows.map(x => [x.st.studentId, x.st.name, ...x.cells.map(c => c === '未點' ? '缺席' : c), x.present, x.rate + '%'])];
    download(`${C.name}_點名紀錄.csv`, '\uFEFF' + lines.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv');
  } catch (e) { fail(e); }
};

// ---------- 隨機抽點 random pick ----------
let pkPicked = [];   // studentIds already picked in this sitting
async function pickPool() {
  let pool = studentList();
  if ($('#pkScope').value === 'present') {
    const r = RC[0];
    if (!r) { toast('還沒有點名紀錄，改用全部學生'); $('#pkScope').value = 'all'; return pool; }
    const chk = (await getDocs(query(col('checkins'), where('rid', '==', r.id)))).docs.map(d => d.data());
    pool = pool.filter(st => { const s = rcStatus(r, RCK[r.id], chk.find(c => c.studentId === st.studentId), st.studentId).s; return s === '出席' || s === '遲到'; });
  }
  if ($('#pkNoRepeat').checked) pool = pool.filter(st => !pkPicked.includes(st.studentId));
  return pool;
}
function pkInfo(n) { $('#pkInfo').textContent = `可抽 ${n} 人${pkPicked.length ? `，已抽 ${pkPicked.length} 人` : ''}`; }
$('#pkSound').checked = sound.on(); $('#pkSound').onchange = () => sound.set($('#pkSound').checked);
$('#pickBtn').onclick = async () => { $('#pickModal').classList.remove('hidden'); pkInfo((await pickPool()).length); };
$('#pkClose').onclick = () => $('#pickModal').classList.add('hidden');
$('#pkScope').onchange = $('#pkNoRepeat').onchange = async () => pkInfo((await pickPool()).length);
$('#pkReset').onclick = async () => { pkPicked = []; $('#pkHist').innerHTML = ''; $('#pkStage').textContent = '準備好了嗎？'; pkInfo((await pickPool()).length); };
$('#pkGo').onclick = async () => {
  const pool = await pickPool();
  const n = Math.min(Math.max(1, Number($('#pkN').value) || 1), pool.length);
  if (!pool.length) { $('#pkStage').textContent = '沒有可以抽的學生了'; return; }
  // pick n distinct students
  const sh = [...pool];
  for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; }
  const chosen = sh.slice(0, n);
  $('#pkGo').disabled = true;
  const stage = $('#pkStage'); stage.classList.add('rolling');
  const t0 = Date.now(), dur = 2600; let k = 0;
  sound.roll(dur / 1000);
  await new Promise(done => {
    (function spin() {
      const el = Date.now() - t0;
      const sample = Array.from({ length: n }, () => pool[Math.floor(Math.random() * pool.length)]);
      stage.innerHTML = sample.map(st => `<div>${esc(st.name)}</div>`).join('');
      sound.tick(k++);
      if (el < dur) setTimeout(spin, 45 + el / 14); else done();
    })();
  });
  stage.classList.remove('rolling');
  sound.fanfare(); stage.classList.add('landed'); setTimeout(() => stage.classList.remove('landed'), 900);
  stage.innerHTML = chosen.map(st => `<div>${esc(st.name)} <span class="pick-sid">${esc(st.studentId)}</span></div>`).join('');
  chosen.forEach(st => pkPicked.push(st.studentId));
  $('#pkHist').innerHTML = '<b>已抽：</b>' + pkPicked.map(sid => { const st = studentList().find(x => x.studentId === sid); return esc(st ? st.name : sid); }).join('、');
  $('#pkGo').disabled = false;
  pkInfo((await pickPool()).length);
};

// ---------- 學生討論區 discussion ----------
$('#discOn').onchange = () => updateDoc(doc(db, 'courses', C.id), { discussOn: $('#discOn').checked }).then(() => toast($('#discOn').checked ? '討論區已開放' : '討論區已關閉')).catch(fail);
$('#dPost').onclick = async () => {
  const title = $('#dTitle').value.trim(); if (!title) return toast('請輸入討論主題');
  try {
    const id = newId();
    await setDoc(dref('topics', id), { title: title.slice(0, 200), body: $('#dBody').value.slice(0, 5000), open: true, at: serverTimestamp() });
    $('#dTitle').value = ''; $('#dBody').value = ''; selTop = id; renderDisc(); toast('已新增討論');
  } catch (e) { fail(e); }
};
function renderDisc() {
  if (!C) return;
  const on = C.discussOn !== false;
  $('#discOn').checked = on;
  $('#discOnTxt').textContent = on ? '開放中：學生可以在「回饋討論」回覆。' : '已關閉：學生看得到內容，但不能回覆。';
  $('#dList').innerHTML = TOP.map(t => { const n = POSTS.filter(p => p.tid === t.id).length; return `<div class="qitem ${t.id === selTop ? 'on' : ''}" data-top="${t.id}"><div class="row small muted" style="gap:6px">${t.open === false ? '<span class="pill closed">已關閉回覆</span>' : ''}${t.uid ? `<span class="pill brand">${esc(t.name || '學生')}</span>` : ''}${n} 則回覆 · ${fmtTime(t.at)}</div><div class="t">${esc(t.title)}</div></div>`; }).join('') || '<p class="muted small">還沒有討論主題</p>';
  $$('#dList [data-top]').forEach(el => el.onclick = () => { selTop = el.dataset.top; renderDisc(); });
  const t = TOP.find(x => x.id === selTop);
  if (!t) { $('#dMain').innerHTML = '<div class="card muted">左側新增討論主題，或點選一個主題查看同學的回覆。</div>'; return; }
  const ps = POSTS.filter(p => p.tid === t.id);
  $('#dMain').innerHTML = `<div class="card">
    <div class="row wrap" style="gap:8px"><h3 style="flex:1">${esc(t.title)}</h3>
      <button class="small" data-dact="toggle">${t.open === false ? '重新開放回覆' : '關閉回覆'}</button><button class="small danger" data-dact="del">刪除主題</button></div>
    ${t.body ? `<div style="white-space:pre-wrap;margin:8px 0">${esc(t.body)}</div>` : ''}
    <div class="small muted" style="margin:8px 0">${ps.length} 則回覆</div>
    <div>${ps.map(p => `<div class="post ${p.teacher ? 'teacher' : ''}"><div class="row who"><span><b>${esc(p.name)}</b> ${p.teacher ? '' : esc(p.studentId)} · ${fmtTime(p.at)}</span><div class="spacer"></div><button class="ghost small danger" data-pdel="${p.id}">刪除</button></div><div class="txt">${esc(p.text)}</div></div>`).join('') || '<p class="muted small">還沒有人回覆</p>'}</div>
    <label>老師回覆</label><textarea id="dReply" rows="2" placeholder="以「老師」身分回覆"></textarea>
    <div class="row" style="margin-top:8px"><div class="spacer"></div><button class="primary" id="dReplyBtn">回覆</button></div>
  </div>`;
  $$('#dMain [data-dact]').forEach(b => b.onclick = async () => {
    try {
      if (b.dataset.dact === 'toggle') return updateDoc(dref('topics', t.id), { open: t.open === false });
      if (!confirm(`刪除「${t.title}」和所有回覆？`)) return;
      await commitDeletes(ps.map(p => dref('posts', p.id))); await deleteDoc(dref('topics', t.id)); selTop = null; renderDisc();
    } catch (e) { fail(e); }
  });
  $$('#dMain [data-pdel]').forEach(b => b.onclick = () => { if (confirm('刪除這則回覆？')) deleteDoc(dref('posts', b.dataset.pdel)).catch(fail); });
  $('#dReplyBtn').onclick = async () => {
    const text = $('#dReply').value.trim(); if (!text) return;
    try { await setDoc(dref('posts', newId()), { tid: t.id, uid: user.uid, studentId: '', name: '老師', teacher: true, text: text.slice(0, 2000), at: serverTimestamp() }); $('#dReply').value = ''; }
    catch (e) { fail(e); }
  };
}

// ---------- sub-tabs ----------
$$('.subtabs button').forEach(b => b.onclick = () => {
  const box = b.parentElement;
  [...box.children].forEach(x => { x.classList.toggle('on', x === b); const p = $('#sub-' + x.dataset.sub); if (p) p.classList.toggle('hidden', x !== b); });
});

// ---------- 分組名單 groups (stored on the course doc), Zuvio-style ----------
const groupsOf = () => (C && C.groups) || [];
const saveGroups = g => updateDoc(doc(db, 'courses', C.id), { groups: g }).catch(fail);
let gSelSet = new Set();
$('#gNew').onclick = () => {
  const g = groupsOf(), sel = [...gSelSet];
  const name = prompt('新組別名稱', `第${g.length + 1}組`); if (!name || !name.trim()) return;
  saveGroups([...g.map(x => ({ ...x, members: (x.members || []).filter(m => !gSelSet.has(m)) })), { name: name.trim().slice(0, 40), members: sel }]).then(() => { gSelSet = new Set(); toast(sel.length ? `已建立「${name.trim()}」，${sel.length} 人` : `已建立「${name.trim()}」`); });
};
$('#gRandom').onclick = () => {
  const studs = studentList().map(s => s.studentId);
  if (!studs.length) return toast('還沒有學生');
  const n = Number(prompt('自動分組：要分成幾組？（會重新分配全班）', String(Math.max(2, groupsOf().length || 6))));
  if (!n || n < 1) return;
  for (let i = studs.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [studs[i], studs[j]] = [studs[j], studs[i]]; }
  const g = Array.from({ length: Math.min(n, 30) }, (_, i) => ({ name: (groupsOf()[i] || {}).name || `第${i + 1}組`, members: [] }));
  studs.forEach((sid, i) => g[i % g.length].members.push(sid));
  gSelSet = new Set(); saveGroups(g).then(() => toast('已自動分組'));
};
$('#gClear').onclick = () => { if (confirm('清除所有分組？')) { gSelSet = new Set(); saveGroups([]); } };
$('#gAll').onclick = e => { e.preventDefault(); $$('#gUn input[data-gs]').forEach(c => gSelSet.add(c.dataset.gs)); renderGroups(); };
$('#gNone').onclick = e => { e.preventDefault(); gSelSet = new Set(); renderGroups(); };
$('#gSearch').oninput = renderGroups;
$('#gCsv').onclick = () => {
  const studs = studentList(), g = groupsOf();
  const lines = [['組別', '學號', '姓名'], ...g.flatMap(x => (x.members || []).map(sid => [x.name, sid, (studs.find(s => s.studentId === sid) || {}).name || ''])),
    ...studs.filter(s => !g.some(x => (x.members || []).includes(s.studentId))).map(s => ['未分組', s.studentId, s.name])];
  download(`${C.name}_分組名單.csv`, '﻿' + lines.map(l => l.map(csvCell).join(',')).join('\r\n'), 'text/csv');
};
function renderGroups() {
  if (!C) return;
  const g = groupsOf(), studs = studentList(), q = ($('#gSearch').value || '').trim().toLowerCase();
  const name = sid => (studs.find(s => s.studentId === sid) || {}).name || sid;
  const assigned = new Set(g.flatMap(x => x.members || []));
  const un = studs.filter(s => !assigned.has(s.studentId) && (!q || (s.studentId + s.name).toLowerCase().includes(q)));
  gSelSet.forEach(sid => { if (assigned.has(sid) || !studs.some(s => s.studentId === sid)) gSelSet.delete(sid); });
  $('#gTotal').textContent = studs.length; $('#gSel').textContent = gSelSet.size;
  $('#gUn').innerHTML = un.map((s, i) => `<label><input type="checkbox" data-gs="${esc(s.studentId)}" ${gSelSet.has(s.studentId) ? 'checked' : ''}> <span class="muted small">${esc(s.studentId)}</span> ${esc(s.name)}</label>`).join('') || '<p class="muted small">全部都分好組了</p>';
  $('#gBoard').innerHTML = g.map((x, i) => `<div class="gbox"><div class="gh"><span data-rn="${i}" class="clickable" title="改組名">${esc(x.name)}</span><span class="small muted">(${(x.members || []).length})</span><div class="spacer"></div>
      <button class="small" data-addto="${i}" ${gSelSet.size ? '' : 'disabled'}>＋ 加入已勾選</button><button class="ghost small danger" data-gdel="${i}" title="刪除組別">✕</button></div>
      ${(x.members || []).filter(sid => !q || (sid + name(sid)).toLowerCase().includes(q)).map(sid => `<div class="gm"><span><span class="muted small">${esc(sid)}</span> ${esc(name(sid))}</span><button class="ghost small muted" data-out="${i}|${esc(sid)}" title="移出">✕</button></div>`).join('') || '<div class="small muted">（空）</div>'}</div>`).join('') || '<p class="muted small" style="text-align:center">還沒有組別。勾選左邊學生後按「加入新組別」，或按「自動分組」。</p>';
  $$('#gUn [data-gs]').forEach(c => c.onchange = () => { c.checked ? gSelSet.add(c.dataset.gs) : gSelSet.delete(c.dataset.gs); $('#gSel').textContent = gSelSet.size; $$('#gBoard [data-addto]').forEach(b => b.disabled = !gSelSet.size); });
  $$('#gBoard [data-addto]').forEach(b => b.onclick = () => { const i = Number(b.dataset.addto); saveGroups(g.map((x, j) => j === i ? { ...x, members: [...(x.members || []), ...gSelSet] } : x)).then(() => { gSelSet = new Set(); }); });
  $$('#gBoard [data-out]').forEach(b => b.onclick = () => { const [i, sid] = b.dataset.out.split('|'); saveGroups(g.map((x, j) => j === Number(i) ? { ...x, members: (x.members || []).filter(m => m !== sid) } : x)); });
  $$('#gBoard [data-gdel]').forEach(b => b.onclick = () => { const i = Number(b.dataset.gdel); if (confirm(`刪除「${g[i].name}」？組員會回到未分組。`)) saveGroups(g.filter((_, j) => j !== i)); });
  $$('#gBoard [data-rn]').forEach(el => el.onclick = () => { const i = Number(el.dataset.rn), nm = prompt('組名', g[i].name); if (nm && nm.trim()) saveGroups(g.map((x, j) => j === i ? { ...x, name: nm.trim().slice(0, 40) } : x)); });
}

// ---------- 作業 assignments ----------
const toLocalInput = d => d ? `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '';
function resetHwForm() {
  editingHw = null; $('#hwFormTitle').textContent = '＋ 新增作業'; $('#hwSave').textContent = '發布作業'; $('#hwCancelEdit').classList.add('hidden');
  $('#hwTitle').value = ''; $('#hwBody').value = ''; $('#hwMax').value = 100;
  const d = new Date(Date.now() + 7 * 864e5); d.setHours(23, 59, 0, 0); $('#hwDue').value = toLocalInput(d);
  $('#hwText').checked = $('#hwImg').checked = $('#hwLink').checked = true; $('#hwLate').checked = false;
}
resetHwForm();
$('#hwCancelEdit').onclick = resetHwForm;
$('#hwSave').onclick = async () => {
  const title = $('#hwTitle').value.trim(); if (!title) return toast('請輸入作業名稱');
  const due = $('#hwDue').value ? new Date($('#hwDue').value) : null;
  if (!due || isNaN(due)) return toast('請設定截止時間');
  const kinds = { text: $('#hwText').checked, img: $('#hwImg').checked, link: $('#hwLink').checked };
  if (!kinds.text && !kinds.img && !kinds.link) return toast('至少選一種繳交方式');
  const data = { title: title.slice(0, 200), body: $('#hwBody').value.slice(0, 5000), due, max: Math.max(0, Number($('#hwMax').value) || 0), kinds, allowLate: $('#hwLate').checked };
  try {
    if (editingHw) { await updateDoc(dref('assignments', editingHw), data); toast('已更新作業'); selHw = editingHw; }
    else { const id = newId(); await setDoc(dref('assignments', id), { ...data, closed: false, published: false, at: serverTimestamp() }); selectHw(null); toast('已發布作業'); }
    resetHwForm();
  } catch (e) { fail(e); }
};
// 作業 list: one card per assignment, like 公告 (click a card for 繳交狀況 + 評分)
let HWCNT = {}, hwCntAt = {};
function renderHwCards() {
  const now = new Date(), total = studentList().length;
  HW.forEach(h => {
    if (hwCntAt[h.id] && Date.now() - hwCntAt[h.id] < 20000) return;
    hwCntAt[h.id] = Date.now();
    fb.getCountFromServer(query(col('submissions'), where('hid', '==', h.id))).then(r => { const n = r.data().count; if (HWCNT[h.id] !== n) { HWCNT[h.id] = n; if (!selHw && tab === 'a') renderHwCards(); } }).catch(e => console.error(e));
  });
  $('#hwMain').innerHTML = (HW.length ? `<div class="small muted" style="margin:0 2px 8px">共 ${HW.length} 份作業，點一份看繳交狀況與評分</div>` : '') + (HW.map(h => {
    const past = toDate(h.due) < now;
    const st = h.closed ? '<span class="pill closed">已停止繳交</span>' : past ? (h.allowLate ? '<span class="pill">已截止（可遲交）</span>' : '<span class="pill closed">已截止</span>') : '<span class="pill live">繳交中</span>';
    const ways = [h.kinds?.text && '文字', h.kinds?.img && '照片', h.kinds?.link && '連結'].filter(Boolean).join('、');
    return `<div class="card hw-card" data-hw="${h.id}">
      <div class="row"><h3>${esc(h.title)}</h3><div class="spacer"></div>${st}${h.published ? '<span class="pill brand">已公布成績</span>' : ''}</div>
      <div class="small muted" style="margin-top:4px">截止 ${fmtTime(h.due)} · 滿分 ${h.max ?? 100}${ways ? ' · ' + ways : ''}</div>
      ${h.body ? `<div class="hw-body">${esc(h.body)}</div>` : ''}
      <div class="row small" style="margin-top:8px"><span>已繳交 <b>${HWCNT[h.id] ?? '…'}</b> / ${total}</span><div class="spacer"></div><span class="muted">查看繳交與評分 ›</span></div>
    </div>`;
  }).join('') || '<div class="card muted">還沒有作業。左邊填好後按「發布作業」。</div>');
  $$('#hwMain [data-hw]').forEach(el => el.onclick = () => selectHw(el.dataset.hw));
}
function selectHw(id) {
  if (!id) hwCntAt = {};
  selHw = id; SUBS = [];
  if (unsubSubs) unsubSubs();
  unsubSubs = id ? onSnapshot(query(col('submissions'), where('hid', '==', id)), snap => { SUBS = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderHw(); }, fail) : null;
  hwImgs = {}; renderHw();
}
let hwImgs = {}; // uid -> images (loaded on demand)
function hwStatus(h, sub) {
  if (!sub) return toDate(h.due) < new Date() ? { s: '未繳交', c: 'abs' } : { s: '未繳交', c: '' };
  return sub.late ? { s: '遲交', c: 'late' } : { s: '已繳交', c: 'done' };
}
function renderHw() {
  if (!C) return;
  const now = new Date();
  $('#hwList').innerHTML = HW.map(h => {
    const n = h.id === selHw ? SUBS.length : null, past = toDate(h.due) < now;
    return `<div class="qitem ${h.id === selHw ? 'on' : ''}" data-hw="${h.id}"><div class="row small muted" style="gap:6px">${h.closed ? '<span class="pill closed">已停止繳交</span>' : past ? '<span class="pill">已截止</span>' : '<span class="pill live">繳交中</span>'}${h.published ? '<span class="pill brand">已公布成績</span>' : ''}截止 ${fmtTime(h.due)}</div><div class="t">${esc(h.title)}</div></div>`;
  }).join('') || '<p class="muted small">還沒有作業</p>';
  $$('#hwList [data-hw]').forEach(el => el.onclick = () => selectHw(el.dataset.hw));
  const h = HW.find(x => x.id === selHw);
  if (!h) { renderHwCards(); return; }
  const g = (AGR[h.id] || {}).g || {};
  const studs = studentList();
  const subOf = st => SUBS.filter(x => st.uids.includes(x.uid)).sort((a, b) => toDate(b.at) - toDate(a.at))[0];
  const rows = studs.map(st => ({ st, sub: subOf(st) }));
  const nSub = rows.filter(r => r.sub).length, nLate = rows.filter(r => r.sub && r.sub.late).length;
  $('#hwMain').innerHTML = `<a href="#" id="hwBack" class="hw-back">← 返回作業列表</a><div class="card">
    <div class="row wrap" style="gap:8px"><h3 style="flex:1">${esc(h.title)}</h3>
      <button class="small" data-hact="edit">編輯</button>
      <button class="small" data-hact="${h.closed ? 'open' : 'close'}">${h.closed ? '重新開放繳交' : '停止繳交'}</button>
      <button class="small primary" data-hact="publish">${h.published ? '更新已公布的成績' : '公布成績給學生'}</button>
      <button class="small" data-hact="csv">下載 CSV</button>
      <button class="small danger" data-hact="del">刪除</button></div>
    <div class="small muted" style="margin:6px 0">截止 ${fmtTime(h.due)}${h.allowLate ? '（截止後可遲交）' : ''} · 滿分 ${h.max} · 繳交方式：${[h.kinds?.text && '文字', h.kinds?.img && '照片', h.kinds?.link && '連結'].filter(Boolean).join('、')}</div>
    ${h.body ? `<div style="white-space:pre-wrap;margin-bottom:8px">${esc(h.body)}</div>` : ''}
    <div class="row" style="gap:22px;margin:8px 0 12px">
      <div class="stat"><span class="small muted">準時繳交</span><span class="bignum" style="color:var(--ok)">${nSub - nLate}</span></div>
      <div class="stat"><span class="small muted">遲交</span><span class="bignum" style="color:#b45309">${nLate}</span></div>
      <div class="stat"><span class="small muted">未繳交</span><span class="bignum" style="color:var(--warn)">${studs.length - nSub}</span></div></div>
    ${rows.map(({ st, sub }) => { const sts = hwStatus(h, sub), gr = g[st.studentId] || {};
      return `<div class="hw-sub"><div class="row wrap" style="gap:8px"><b>${esc(st.name)}</b><span class="small muted">${esc(st.studentId)}</span><span class="chip ${sts.c}">${sts.s}</span>${sub ? `<span class="small muted">${fmtTime(sub.at)}${sub.edits ? `（修改 ${sub.edits} 次）` : ''}</span>` : ''}<div class="spacer"></div>
        <span class="small">分數</span><input class="manual" type="number" min="0" max="${h.max}" data-gs="${esc(st.studentId)}" value="${gr.score ?? ''}"><span class="small muted">/ ${h.max}</span></div>
        ${sub ? `${sub.text ? `<div class="txt" style="white-space:pre-wrap;margin-top:6px">${esc(sub.text)}</div>` : ''}
          ${sub.link ? `<div class="small" style="margin-top:4px">🔗 <a href="${esc(/^https?:\/\//.test(sub.link) ? sub.link : 'https://' + sub.link)}" target="_blank" rel="noopener">${esc(sub.link)}</a></div>` : ''}
          ${sub.nImg ? (hwImgs[sub.uid] ? `<div class="hw-imgs">${hwImgs[sub.uid].map(src => `<img src="${src}" data-lb>`).join('')}</div>` : `<button class="small" data-loadimg="${sub.uid}" style="margin-top:6px">📷 顯示 ${sub.nImg} 張照片</button>`) : ''}` : ''}
        <input class="hw-cmt" data-gc="${esc(st.studentId)}" placeholder="評語（選填，公布後學生看得到）" value="${esc(gr.comment || '')}" style="margin-top:6px"></div>`; }).join('') || '<p class="muted">還沒有學生加入</p>'}
  </div>`;
  const saveG = (sid, field, val) => setDoc(dref('agrades', h.id), { g: { [sid]: { ...(g[sid] || {}), [field]: val } } }, { merge: true }).then(() => toast('已儲存')).catch(fail);
  $$('#hwMain [data-gs]').forEach(el => el.onchange = () => saveG(el.dataset.gs, 'score', el.value === '' ? null : Number(el.value)));
  $$('#hwMain [data-gc]').forEach(el => el.onchange = () => saveG(el.dataset.gc, 'comment', el.value.slice(0, 1000)));
  $$('#hwMain [data-loadimg]').forEach(b => b.onclick = async () => {
    try { const d = await getDoc(dref('subimgs', h.id + '_' + b.dataset.loadimg)); hwImgs[b.dataset.loadimg] = d.exists() ? (d.data().images || []) : []; renderHw(); } catch (e) { fail(e); }
  });
  $$('#hwMain img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  $$('#hwMain [data-hact]').forEach(b => b.onclick = () => hwAction(h, b.dataset.hact, rows, g).catch(fail));
  $('#hwBack').onclick = e => { e.preventDefault(); selectHw(null); };
}
async function hwAction(h, act, rows, g) {
  const ref = dref('assignments', h.id);
  if (act === 'edit') {
    editingHw = h.id; $('#hwFormTitle').textContent = '編輯作業'; $('#hwSave').textContent = '儲存修改'; $('#hwCancelEdit').classList.remove('hidden');
    $('#hwTitle').value = h.title; $('#hwBody').value = h.body || ''; $('#hwMax').value = h.max; $('#hwDue').value = toLocalInput(toDate(h.due));
    $('#hwText').checked = !!h.kinds?.text; $('#hwImg').checked = !!h.kinds?.img; $('#hwLink').checked = !!h.kinds?.link; $('#hwLate').checked = !!h.allowLate;
    $('#hwTitle').focus(); return;
  }
  if (act === 'close') return updateDoc(ref, { closed: true });
  if (act === 'open') return updateDoc(ref, { closed: false });
  if (act === 'publish') {
    if (!confirm('把分數和評語公布給學生？（之後修改分數，要再按一次「更新已公布的成績」）')) return;
    const b = writeBatch(db); let n = 0;
    rows.forEach(({ st }) => { const gr = g[st.studentId]; if (!gr || (gr.score == null && !gr.comment)) return;
      st.uids.forEach(u => { b.set(dref('feedback', h.id + '_' + u), { hid: h.id, uid: u, score: gr.score ?? null, max: h.max, comment: gr.comment || '', at: serverTimestamp() }); n++; }); });
    b.update(ref, { published: true }); await b.commit(); toast(`已公布 ${n ? '' : '（目前沒有分數）'}`); return;
  }
  if (act === 'csv') {
    const lines = [['學號', '姓名', '狀態', '繳交時間', '文字', '連結', '照片數', '分數', '滿分', '評語'],
      ...rows.map(({ st, sub }) => { const gr = g[st.studentId] || {}; return [st.studentId, st.name, hwStatus(h, sub).s, sub ? isoTime(sub.at) : '', sub ? sub.text : '', sub ? sub.link : '', sub ? sub.nImg || 0 : '', gr.score ?? '', h.max, gr.comment || '']; })];
    return download(`${C.name}_${h.title}_作業.csv`, '\uFEFF' + lines.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv');
  }
  if (act === 'del') {
    if (!confirm(`刪除作業「${h.title}」和所有學生繳交？`)) return;
    const refs = [];
    for (const n of ['submissions', 'subimgs', 'feedback']) (await getDocs(query(col(n), where('hid', '==', h.id)))).docs.forEach(d => refs.push(d.ref));
    await commitDeletes(refs);
    const b = writeBatch(db); b.delete(ref); b.delete(dref('agrades', h.id)); await b.commit();
    selectHw(null);
  }
}

// ---------- 統計資料下載 (4 cards + 學期總表) ----------
async function loadStats() {
  const answers = (await getDocs(col('answers'))).docs.map(d => d.data());
  const att = attendanceMatrix(CHK_ALL);
  const opened = Q.filter(q => q.status !== 'draft' && !['quiz', 'peer'].includes(q.type));
  const quizzes = Q.filter(q => q.type === 'quiz' && q.status !== 'draft').sort((a, b) => (toDate(a.openedAt) || 0) - (toDate(b.openedAt) || 0));
  const hws = [...HW].sort((a, b) => toDate(a.due) - toDate(b.due));
  const subs = (await getDocs(col('submissions'))).docs.map(d => d.data());
  const rows = studentList().map(st => {
    const mine = answers.filter(a => st.uids.includes(a.uid) || a.studentId === st.studentId);
    const answered = opened.filter(q => mine.some(a => a.questionId === q.id)).length;
    const qz = quizzes.map(q => { const a = mine.find(x => x.questionId === q.id); return a ? quizScore(q, a).total : null; });
    const hw = hws.map(h => { const gr = ((AGR[h.id] || {}).g || {})[st.studentId] || {}; const sub = subs.find(x => x.hid === h.id && st.uids.includes(x.uid)); return { score: gr.score ?? null, sub: !!sub, late: !!(sub && sub.late) }; });
    const ar = att.rows.find(r => r.st.studentId === st.studentId) || { rate: 0, cells: [] };
    return { st, rate: ar.rate, cells: ar.cells, answered, qz, hw };
  });
  return { rows, opened, quizzes, hws, att, answers, subs };
}
let statView = null;
$$('#tab-t [data-stat]').forEach(b => b.onclick = () => showStat(b.dataset.stat));
async function showStat(v) {
  statView = v;
  $$('#tab-t [data-stat]').forEach(b => b.classList.toggle('on', b.dataset.stat === v));
  $('#statBox').innerHTML = '<p class="muted" style="text-align:center">載入中…</p>';
  try {
    if (v === 'person') return renderStatPerson();
    if (v === 'attend') return renderStatAttend();
    if (v === 'feedback') return renderStatFeedback();
    STATS = await loadStats();
    if (v === 'course') renderStatCourse(); else renderStats();
  } catch (e) { fail(e); }
}
const csvOut = (name, lines) => download(`${C.name}_${name}.csv`, '﻿' + lines.map(l => l.map(csvCell).join(',')).join('\r\n'), 'text/csv');
const statHead = (title, note) => `<div class="row wrap" style="gap:8px;margin-bottom:8px"><h3>${title}</h3><div class="spacer"></div><button class="small" id="statDl">⬇ 下載 CSV</button></div>${note ? `<p class="small muted">${note}</p>` : ''}`;
// 個人作答狀況: pick a student
function renderStatPerson() {
  const studs = studentList();
  $('#statBox').innerHTML = `<div class="card"><h3>個人作答狀況</h3><p class="small muted">點一位學生，查看他的出缺席、題目、考卷、作業。</p>
    <input id="spSearch" placeholder="搜尋學號或姓名" style="max-width:260px;margin:6px 0 10px"><div id="spList" class="gun"></div></div>`;
  const draw = () => { const q = $('#spSearch').value.trim().toLowerCase();
    $('#spList').innerHTML = studs.filter(s => !q || (s.studentId + s.name).toLowerCase().includes(q)).map(s => `<div><span class="muted small">${esc(s.studentId)}</span> <span class="clickable" data-stu="${esc(s.studentId)}">${esc(s.name)}</span></div>`).join('') || '<p class="muted small">還沒有學生</p>';
    $$('#spList [data-stu]').forEach(el => el.onclick = () => openStudent(el.dataset.stu)); };
  $('#spSearch').oninput = draw; draw();
}
// 課程作答狀況: students × questions
function renderStatCourse() {
  const { rows, opened, answers } = STATS;
  const cell = (q, st) => { const a = answers.find(x => x.questionId === q.id && (st.uids.includes(x.uid) || x.studentId === st.studentId)); if (!a) return null;
    if (q.type === 'single' || q.type === 'multi') { const key = KEYS[q.id] || []; const txt = (a.choice || []).map(j => LETTERS[j]).join(''); return { txt, ok: key.length ? JSON.stringify([...(a.choice || [])].sort()) === JSON.stringify([...key].sort()) : null }; }
    return { txt: '✓', ok: null }; };
  $('#statBox').innerHTML = `<div class="card" style="overflow:auto">${statHead('課程作答狀況', `每一列是一位學生，每一欄是一題（${opened.length} 題）。綠色＝答對，紅色＝答錯，✓＝已作答。`)}
    <table class="stat-table"><tr><th>學號</th><th>姓名</th><th>作答</th>${opened.map((q, i) => `<th title="${esc(q.title)}">${i + 1}<div class="small muted">${esc((q.folder || '').slice(0, 6))}</div></th>`).join('')}</tr>
    ${rows.map(r => `<tr><td>${esc(r.st.studentId)}</td><td>${esc(r.st.name)}</td><td>${r.answered}/${opened.length}</td>${opened.map(q => { const c = cell(q, r.st); return `<td>${c ? `<span class="chip ${c.ok === true ? 'done' : c.ok === false ? 'abs' : ''}" style="padding:0 6px">${esc(c.txt)}</span>` : '<span class="muted">—</span>'}</td>`; }).join('')}</tr>`).join('')}</table>
    <div class="small muted" style="margin-top:8px">${opened.map((q, i) => `${i + 1}. ${esc(q.title.slice(0, 30))}`).join('　')}</div></div>`;
  $('#statDl').onclick = () => csvOut('課程作答狀況', [['學號', '姓名', '作答數', ...opened.map((q, i) => `${i + 1}.${q.title}`)], ...rows.map(r => [r.st.studentId, r.st.name, r.answered, ...opened.map(q => { const c = cell(q, r.st); return c ? c.txt + (c.ok === true ? '(對)' : c.ok === false ? '(錯)' : '') : ''; })])]);
}
// 出缺席紀錄
function renderStatAttend() {
  const { rcs, rows } = attendanceMatrix(CHK_ALL);
  const short = r => { const d = toDate(r.openedAt); return d ? `${d.getMonth() + 1}/${d.getDate()}` : '—'; };
  const sym = { '出席': '✓', '遲到': '遲', '請假': '假', '缺席': '✗', '未簽到': '·', '未點': '✗' };
  $('#statBox').innerHTML = `<div class="card" style="overflow:auto">${statHead('出缺席紀錄', '✓ 出席 · 遲 遲到 · 假 請假 · ✗ 缺席。出席率＝(出席＋遲到) ÷ 點名次數。')}
    <table class="stat-table"><tr><th>學號</th><th>姓名</th>${rcs.map(r => `<th>${short(r)}</th>`).join('')}<th>出席率</th></tr>
    ${rows.map(x => `<tr><td>${esc(x.st.studentId)}</td><td>${esc(x.st.name)}</td>${x.cells.map(s => `<td><span class="chip ${chipCls(s)}" style="padding:1px 7px">${sym[s] || s}</span></td>`).join('')}<td><b>${x.rate}%</b></td></tr>`).join('') || '<tr><td class="muted" colspan="3">還沒有資料</td></tr>'}</table></div>`;
  $('#statDl').onclick = () => $('#expRc').click();
}
// 學生回饋紀錄 (討論區)
function renderStatFeedback() {
  const studs = studentList();
  const by = st => POSTS.filter(p => !p.teacher && (st.uids.includes(p.uid) || p.studentId === st.studentId));
  const tops = st => TOP.filter(t => t.uid && (st.uids.includes(t.uid) || t.studentId === st.studentId));
  $('#statBox').innerHTML = `<div class="card">${statHead('學生回饋紀錄', `討論區：${TOP.length} 個主題、${POSTS.filter(p => !p.teacher).length} 則學生回覆。點學生展開內容。`)}
    <table><tr><th>學號</th><th>姓名</th><th>發起主題</th><th>回覆數</th><th>最後發言</th></tr>
    ${studs.map(st => { const ps = by(st), ts = tops(st), last = [...ps, ...ts].map(p => toDate(p.at)).filter(Boolean).sort((a, b) => b - a)[0];
      return `<tr><td>${esc(st.studentId)}</td><td><details><summary class="clickable">${esc(st.name)}</summary>${[...ts.map(t => `<div class="small">📌 ${esc(t.title)}</div>`), ...ps.map(p => `<div class="small">・${esc(p.text.slice(0, 120))} <span class="muted">— ${esc((TOP.find(t => t.id === p.tid) || {}).title || '')}</span></div>`)].join('') || '<div class="small muted">沒有發言</div>'}</details></td><td>${ts.length}</td><td>${ps.length}</td><td class="muted">${last ? fmtTime(last) : ''}</td></tr>`; }).join('')}</table></div>`;
  $('#statDl').onclick = () => csvOut('學生回饋紀錄', [['學號', '姓名', '類型', '討論主題', '內容', '時間'],
    ...TOP.filter(t => t.uid && t.studentId).map(t => [t.studentId, t.name, '發起主題', t.title, t.body || '', isoTime(t.at)]),
    ...POSTS.filter(p => !p.teacher).map(p => [p.studentId, p.name, '回覆', (TOP.find(t => t.id === p.tid) || {}).title || '', p.text, isoTime(p.at)])]);
}
// 學期總表
function renderStats() {
  if (!STATS) return;
  const { rows, opened, quizzes, hws, att } = STATS;
  $('#statBox').innerHTML = `<div class="card" style="overflow:auto">${statHead('學期總表', '每位學生的出席、課堂作答、考卷、作業一次看。點姓名看個人狀況。')}<table class="stat-table"><tr><th>學號</th><th>姓名</th><th>出席率<div class="small muted">${att.rcs.length} 次</div></th><th>課堂作答<div class="small muted">${opened.length} 題</div></th>${quizzes.map(q => `<th title="${esc(q.title)}">${esc(q.title.slice(0, 8))}<div class="small muted">考卷</div></th>`).join('')}${hws.map(h => `<th title="${esc(h.title)}">${esc(h.title.slice(0, 8))}<div class="small muted">作業 /${h.max}</div></th>`).join('')}</tr>
    ${rows.map(r => `<tr><td>${esc(r.st.studentId)}</td><td><span class="clickable" data-stu="${esc(r.st.studentId)}">${esc(r.st.name)}</span></td><td>${att.rcs.length ? r.rate + '%' : '—'}</td><td>${r.answered} / ${opened.length}</td>${r.qz.map(v => `<td>${v ?? '<span class="muted">—</span>'}</td>`).join('')}${r.hw.map(x => `<td>${x.score ?? (x.sub ? `<span class="chip ${x.late ? 'late' : 'done'}" style="padding:0 6px">${x.late ? '遲交' : '已繳'}</span>` : '<span class="chip abs" style="padding:0 6px">未繳</span>')}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="4" class="muted">還沒有學生</td></tr>'}
  </table></div>`;
  $$('#statBox [data-stu]').forEach(el => el.onclick = () => openStudent(el.dataset.stu));
  $('#statDl').onclick = () => {
    const grp = sid => ((C.groups || []).find(g => (g.members || []).includes(sid)) || {}).name || '';
    csvOut('學期總表', [['學號', '姓名', '組別', `出席率(${att.rcs.length}次)`, `課堂作答(${opened.length}題)`, ...quizzes.map(q => `考卷:${q.title}`), ...hws.map(h => `作業:${h.title}(/${h.max})`)],
      ...rows.map(r => [r.st.studentId, r.st.name, grp(r.st.studentId), att.rcs.length ? r.rate + '%' : '', r.answered, ...r.qz.map(v => v ?? ''), ...r.hw.map(x => x.score ?? (x.sub ? (x.late ? '遲交' : '已繳') : '未繳'))])]);
  };
}
// publish each student's numbers + class rank (shown on the student's 課堂資訊 → 課程相關)
const rankOf = (vals, v) => 1 + vals.filter(x => x > v).length;
async function publishStats(quiet) {
  try {
    const answers = (await getDocs(col('answers'))).docs.map(d => d.data());
    const opened = Q.filter(q => q.status !== 'draft');
    const gradable = opened.filter(q => (q.type === 'single' || q.type === 'multi') && (KEYS[q.id] || []).length && q.showResult);
    const att = attendanceMatrix(CHK_ALL), studs = studentList().filter(s => s.uids.length);
    const per = studs.map(st => {
      const mine = answers.filter(a => st.uids.includes(a.uid));
      const answered = opened.filter(q => mine.some(a => a.questionId === q.id)).length;
      const correct = gradable.filter(q => { const a = mine.find(x => x.questionId === q.id); return a && JSON.stringify([...(a.choice || [])].sort()) === JSON.stringify([...KEYS[q.id]].sort()); }).length;
      const ar = att.rows.find(r => r.st.studentId === st.studentId) || { cells: [], rate: 0 };
      const rc = {}; att.rcs.forEach((r, i) => { const s = ar.cells[i]; if (r.status !== 'open') rc[r.id] = (s === '未點' || s === '未簽到') ? '缺席' : s; });
      return { st, answered, correct, rate: ar.rate, rc };
    });
    const n = studentList().length;
    for (let i = 0; i < per.length; i += 200) {
      const b = writeBatch(db);
      per.slice(i, i + 200).forEach(p => p.st.uids.forEach(u => b.set(dref('pubstats', u), {
        answered: p.answered, opened: opened.length, correct: p.correct, graded: gradable.length, rc: p.rc, n,
        rankAnswer: rankOf(per.map(x => x.answered), p.answered), rankCorrect: gradable.length ? rankOf(per.map(x => x.correct), p.correct) : null,
        rankAttend: att.rcs.length ? rankOf(per.map(x => x.rate), p.rate) : null, at: serverTimestamp() })));
      await b.commit();
    }
    $('#pubInfo').textContent = `學生端排名已更新（${fmtTime(new Date())}）`;
    if (!quiet) toast('已更新學生端統計');
  } catch (e) { if (!quiet) fail(e); else console.error(e); }
}
$('#pubStats').onclick = () => publishStats(false);
async function openStudent(sid) {
  const st = studentList().find(s => s.studentId === sid); if (!st) return;
  $('#smTitle').textContent = `${st.name}（${st.studentId}）個人狀況`;
  $('#smBody').innerHTML = '<p class="muted">載入中…</p>'; $('#stuModal').classList.remove('hidden');
  try {
    if (!STATS) STATS = await loadStats();
    const { rows, opened, quizzes, hws, att, answers } = STATS;
    const r = rows.find(x => x.st.studentId === sid) || { cells: [], qz: [], hw: [], answered: 0, rate: 0 };
    const grp = ((C.groups || []).find(g => (g.members || []).includes(sid)) || {}).name;
    const mine = answers.filter(a => st.uids.includes(a.uid) || a.studentId === sid);
    const sym = { '出席': '✓', '遲到': '遲', '請假': '假', '缺席': '✗', '未簽到': '·' };
    $('#smBody').innerHTML = `
      <div class="row wrap" style="gap:24px;margin:6px 0 12px">
        <div class="stat"><span class="small muted">出席率</span><span class="bignum">${att.rcs.length ? r.rate + '%' : '—'}</span></div>
        <div class="stat"><span class="small muted">課堂作答</span><span class="bignum">${r.answered}<span class="small muted"> / ${opened.length}</span></span></div>
        <div class="stat"><span class="small muted">作業繳交</span><span class="bignum">${r.hw.filter(x => x.sub).length}<span class="small muted"> / ${hws.length}</span></span></div>
        <div class="stat"><span class="small muted">組別</span><span class="bignum" style="font-size:24px">${esc(grp || '—')}</span></div></div>
      <h4>出缺席</h4><div class="row wrap small" style="gap:6px;margin-bottom:10px">${att.rcs.map((rc, i) => { const s = r.cells[i]; return `<span class="chip ${chipCls(s)}" title="${esc(rc.title)}">${(toDate(rc.openedAt) ? (toDate(rc.openedAt).getMonth() + 1) + '/' + toDate(rc.openedAt).getDate() : '')} ${sym[s] || s}</span>`; }).join('') || '<span class="muted">沒有點名紀錄</span>'}</div>
      <h4>考卷</h4><table style="margin-bottom:10px">${quizzes.map((q, i) => { const max = (q.items || []).reduce((t, it) => t + (Number(it.points) || 0), 0); return `<tr><td>${esc(q.title)}</td><td>${r.qz[i] ?? '<span class="muted">未作答</span>'} / ${max}</td></tr>`; }).join('') || '<tr><td class="muted">沒有考卷</td></tr>'}</table>
      <h4>作業</h4><table style="margin-bottom:10px">${hws.map((h, i) => { const x = r.hw[i], gr = ((AGR[h.id] || {}).g || {})[sid] || {}; return `<tr><td>${esc(h.title)}</td><td><span class="chip ${x.sub ? (x.late ? 'late' : 'done') : 'abs'}">${x.sub ? (x.late ? '遲交' : '已繳交') : '未繳交'}</span></td><td>${x.score ?? '—'} / ${h.max}</td><td class="small muted">${esc(gr.comment || '')}</td></tr>`; }).join('') || '<tr><td class="muted">沒有作業</td></tr>'}</table>
      <h4>課堂題目</h4><table>${opened.map(q => { const a = mine.find(x => x.questionId === q.id); let txt = '';
        if (a) txt = (q.type === 'single' || q.type === 'multi') ? (a.choice || []).map(j => LETTERS[j]).join(', ') : q.type === 'survey' ? '已填答' : (a.text || (a.image ? '📷 照片' : '已作答'));
        return `<tr><td class="small muted">${esc(q.folder || '')}</td><td>${esc(q.title.slice(0, 40))}</td><td>${a ? esc(txt) : '<span class="chip abs">未作答</span>'}</td></tr>`; }).join('') || '<tr><td class="muted">沒有題目</td></tr>'}</table>`;
  } catch (e) { fail(e); }
}
$('#smClose').onclick = () => $('#stuModal').classList.add('hidden');

// ---------- announcements ----------
$('#aPost').onclick = async () => {
  const title = $('#aTitle').value.trim(); if (!title) return toast('請輸入標題');
  try {
    await setDoc(dref('announcements', newId()), { title: title.slice(0, 200), body: $('#aBody').value.slice(0, 10000), at: serverTimestamp() });
    $('#aTitle').value = ''; $('#aBody').value = ''; toast('已發布');
  } catch (e) { fail(e); }
};
function renderAnns() {
  if (!C) return;
  const all = studentList();
  $('#aList').innerHTML = ANN.map(a => {
    const readUids = {}; READS.filter(r => r.aid === a.id).forEach(r => readUids[r.uid] = r.at);
    const readAt = s => s.uids.map(u => readUids[u]).find(Boolean);
    const read = all.filter(readAt), unread = all.filter(s => !readAt(s));
    return `<div class="card" style="margin-bottom:12px">
      <div class="row"><h3>${esc(a.title)}</h3><div class="spacer"></div><span class="small muted">${fmtTime(a.at)}</span><button class="ghost small danger" data-del="${a.id}">刪除</button></div>
      <div style="white-space:pre-wrap;margin:8px 0">${esc(a.body)}</div>
      <details><summary class="small muted">已讀 ${read.length} / ${all.length}</summary>
        <div class="small" style="margin-top:6px"><b>已讀：</b>${read.map(s => `${esc(s.name)}<span class="muted">(${fmtTime(readAt(s))})</span>`).join('、') || '—'}</div>
        <div class="small" style="margin-top:4px"><b>未讀：</b>${unread.map(s => esc(s.name)).join('、') || '—'}</div>
      </details></div>`;
  }).join('') || '<p class="muted">還沒有公告。</p>';
  $$('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('刪除這則公告？')) return;
    try {
      await commitDeletes(READS.filter(r => r.aid === b.dataset.del).map(r => dref('reads', r.aid + '_' + r.uid)));
      await deleteDoc(dref('announcements', b.dataset.del));
    } catch (e) { fail(e); }
  });
}

// ---------- students ----------
$('#loadCounts').onclick = async () => {
  try {
    const snap = await getDocs(col('answers'));
    counts = {}; snap.docs.forEach(d => { const s = d.data().studentId; counts[s] = (counts[s] || 0) + 1; });
    renderStudents();
  } catch (e) { fail(e); }
};
function renderStudents() {
  if (!C) return;
  const total = Q.filter(q => q.status !== 'draft').length, sort = $('#stuSort').value, q = ($('#stuSearch').value || '').trim().toLowerCase();
  const grpOf = sid => ((C.groups || []).find(g => (g.members || []).includes(sid)) || {}).name || '';
  let list = studentList().filter(s => !q || (s.studentId + s.name).toLowerCase().includes(q));
  if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  if (sort === 'join') list.sort((a, b) => (toDate(a.joinedAt) || Infinity) - (toDate(b.joinedAt) || Infinity));
  const rows = list.map((s, i) => `<tr><td class="muted">${i + 1}</td><td>${esc(s.studentId)}</td><td><span class="clickable" data-stu="${esc(s.studentId)}">${esc(s.name)}</span> <span class="small muted">${esc(grpOf(s.studentId))}</span></td><td class="small">${esc(s.email || '')}</td>
    <td>${s.pending ? '<span class="chip">尚未加入</span>' : '<span class="chip done">已加入</span>'}</td><td>${counts ? `${counts[s.studentId] || 0} / ${total}` : '—'}</td><td class="muted">${s.pending ? '' : fmtTime(s.lastSeen)}</td>
    <td><button class="ghost small danger" data-drop="${esc(s.studentId)}">退選</button></td></tr>`).join('');
  const dropped = (C.dropped || []);
  $('#sTable').innerHTML = `<table><tr><th>#</th><th>學號</th><th>姓名</th><th>Email</th><th>狀態</th><th>作答題數</th><th>最後上線</th><th></th></tr>${rows || '<tr><td colspan="8" class="muted">還沒有學生</td></tr>'}</table>
    ${dropped.length ? `<p class="small muted" style="margin-top:10px">已退選：${dropped.map(sid => `${esc(sid)} <a href="#" data-undrop="${esc(sid)}">復原</a>`).join('、')}</p>` : ''}`;
  $$('#sTable [data-stu]').forEach(el => el.onclick = () => openStudent(el.dataset.stu));
  $$('#sTable [data-drop]').forEach(b => b.onclick = () => dropStudent(b.dataset.drop));
  $$('#sTable [data-undrop]').forEach(a => a.onclick = e => { e.preventDefault(); updateDoc(doc(db, 'courses', C.id), { dropped: (C.dropped || []).filter(x => x !== a.dataset.undrop) }).then(() => toast('已復原，學生可以重新加入')).catch(fail); });
}
$('#stuSort').onchange = renderStudents;
$('#stuSearch').oninput = renderStudents;
async function dropStudent(sid) {
  const st = studentList().find(s => s.studentId === sid); if (!st) return;
  if (!confirm(`退選 ${st.name}（${sid}）？\n他會從名單和分組移除，也不能再用這個學號加入。\n（作答紀錄會保留，可以再「復原」）`)) return;
  try {
    const b = writeBatch(db);
    b.update(doc(db, 'courses', C.id), { dropped: [...new Set([...(C.dropped || []), sid])], roster: (C.roster || []).filter(r => r.studentId !== sid), groups: (C.groups || []).map(g => ({ ...g, members: (g.members || []).filter(m => m !== sid) })) });
    st.uids.forEach(u => b.delete(dref('students', u)));
    b.delete(dref('sids', sid));   // free the 學號 so the right account can rejoin after 復原
    await b.commit(); toast('已退選');
  } catch (e) { fail(e); }
}
// 加選: paste "學號 姓名" lines
$('#addStu').onclick = () => { $('#addModal').classList.remove('hidden'); $('#addText').value = ''; $('#addInfo').textContent = ''; $('#addText').focus(); };
$('#addClose').onclick = () => $('#addModal').classList.add('hidden');
$('#addText').oninput = () => { const n = parseRoster($('#addText').value).length; $('#addInfo').textContent = n ? `讀到 ${n} 位` : ''; };
function parseRoster(t) {
  // 學號 姓名 [email]  (email optional; any column order after 學號)
  return t.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const m = l.split(/[\t,，\s]+/).filter(Boolean);
    const email = (m.find(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)) || '').toLowerCase();
    const rest = m.filter(x => x.toLowerCase() !== email);
    return rest.length >= 2 ? { studentId: rest[0].slice(0, 30), name: rest.slice(1).join(' ').slice(0, 40), ...(email ? { email: email.slice(0, 120) } : {}) } : null;
  }).filter(Boolean);
}
$('#addGo').onclick = async () => {
  const add = parseRoster($('#addText').value); if (!add.length) return toast('格式：一行一位「學號 姓名 email」（email 可省略）');
  const ids = new Set(add.map(r => r.studentId));
  const roster = [...(C.roster || []).filter(r => !ids.has(r.studentId)), ...add];
  // 學號 → Google account lock (Firebase rules only let this account claim the 學號)
  const rosterEmail = { ...(C.rosterEmail || {}) };
  add.forEach(r => { if (r.email) rosterEmail[r.studentId] = r.email; else delete rosterEmail[r.studentId]; });
  const clash = add.filter(r => r.email && STU && Object.values(STU).some(s => s.studentId === r.studentId && s.email && s.email.toLowerCase() !== r.email));
  try {
    await updateDoc(doc(db, 'courses', C.id), { roster, rosterEmail, dropped: (C.dropped || []).filter(x => !ids.has(x)) });
    $('#addModal').classList.add('hidden');
    toast(`已加選 ${add.length} 位（${add.filter(r => r.email).length} 位有 email）`);
    if (clash.length) alert(`注意：${clash.map(r => r.studentId).join('、')} 已經用別的 Google 帳號加入了。\n如果那不是本人，請按「退選」再「復原」，讓正確的帳號重新加入。`);
  } catch (e) { fail(e); }
};
$('#stuCsv').onclick = () => {
  const grpOf = sid => ((C.groups || []).find(g => (g.members || []).includes(sid)) || {}).name || '';
  const lines = [['學號', '姓名', 'Google 帳號', '組別', '狀態', '最後上線'], ...studentList().map(s => [s.studentId, s.name, s.email || '', grpOf(s.studentId), s.pending ? '尚未加入' : '已加入', s.pending ? '' : isoTime(s.lastSeen)])];
  download(`${C.name}_修課名單.csv`, '﻿' + lines.map(l => l.map(csvCell).join(',')).join('\r\n'), 'text/csv');
};

// ---------- export / settings ----------
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const csvCell = v => { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
$('#expCsv').onclick = async () => {
  try {
    const answers = (await getDocs(col('answers'))).docs.map(d => d.data());
    const rows = [['題目資料夾', '題目', '題型', '學號', '姓名', '答案', '是否正確', '分數', '有照片', '作答時間']];
    for (const q of Q) {
      const key = KEYS[q.id] || [];
      for (const a of answers.filter(a => a.questionId === q.id)) {
        if (q.type === 'quiz') {
          const txt = (q.items || []).map((it, i) => { const x = (a.items || [])[i] || {}; return `${i + 1}.` + (it.type === 'text' ? (x.text || '') : (x.choice || []).map(j => LETTERS[j]).join('')); }).join('; ');
          const sc = quizScore(q, a);
          rows.push([q.folder, q.title, TYPE_LABEL[q.type], a.studentId, a.name, txt, '', `${sc.total}/${sc.max}`, '', isoTime(a.at)]);
          continue;
        }
        if (q.type === 'peer') {
          const mine = a.group >= 0 ? `（自己：${q.groups[a.group] || ''}）` : '';
          for (const r of (a.items || [])) {
            const txt = `${q.groups[r.g] || ''}${mine}：` + q.criteria.map((c, k) => `${c}${(r.s || [])[k] ?? ''}`).join(' ') + (r.c ? `「${r.c}」` : '');
            rows.push([q.folder, q.title, TYPE_LABEL[q.type], a.studentId, a.name, txt, '', (r.s || []).reduce((t, v) => t + Number(v || 0), 0), '', isoTime(a.at)]);
          }
          continue;
        }
        const ch = a.choice || [];
        const txt = q.type === 'single' || q.type === 'multi' ? ch.map(i => q.options[i]).join(' / ') : (a.text || '');
        const ok = key.length && ch.length ? (JSON.stringify([...ch].sort()) === JSON.stringify([...key].sort()) ? 'Y' : 'N') : '';
        rows.push([q.folder, q.title, TYPE_LABEL[q.type], a.studentId, a.name, txt, ok, '', a.image ? 'Y' : '', isoTime(a.at)]);
      }
    }
    download(`${C.name}_yuvio.csv`, '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv');
  } catch (e) { fail(e); }
};
$('#expJson').onclick = async () => {
  try {
    const grab = async n => (await getDocs(col(n))).docs.map(d => ({ id: d.id, ...d.data() }));
    const plain = v => JSON.parse(JSON.stringify(v, (k, x) => (x && typeof x === 'object' && typeof x.toDate === 'function') ? x.toDate().toISOString() : x));
    const data = { exportedAt: new Date().toISOString(), course: C, questions: await grab('questions'), keys: await grab('keys'), students: await grab('students'), answers: await grab('answers'), announcements: await grab('announcements'), reads: await grab('reads') };
    download(`${C.name}_yuvio.json`, JSON.stringify(plain(data), null, 1), 'application/json');
  } catch (e) { fail(e); }
};
$('#saveCourse').onclick = () => updateDoc(doc(db, 'courses', C.id), { name: $('#sName').value.trim().slice(0, 100) || C.name, semester: $('#sSem').value.trim().slice(0, 20), teacherName: $('#sTeacher').value.trim().slice(0, 40), ta: $('#sTa').value.trim().slice(0, 40) }).then(() => toast('已儲存')).catch(fail);
$('#delCourse').onclick = async () => {
  if (prompt(`輸入課程名稱「${C.name}」確認刪除（無法復原，建議先下載 JSON）`) !== C.name) return;
  try {
    const cid = C.id, code = C.code;
    closeCourse();
    const refs = [];
    for (const n of ['answers', 'reads', 'keys', 'questions', 'announcements', 'checkins', 'rollkeys', 'rollcalls', 'posts', 'topics', 'subimgs', 'submissions', 'feedback', 'agrades', 'assignments', 'pubstats', 'students', 'sids', 'walls', 'wposts', 'wlikes', 'wcomments'])
      (await getDocs(collection(db, 'courses', cid, n))).docs.forEach(d => refs.push(d.ref));
    await commitDeletes(refs);
    const b = writeBatch(db); b.delete(doc(db, 'codes', code)); b.delete(doc(db, 'courses', cid)); await b.commit();
    toast('已刪除'); location.hash = '';
  } catch (e) { fail(e); }
};
