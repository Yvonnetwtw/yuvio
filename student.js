import { renderWall, wallSeen } from './wall.js';
import { fb, auth, db, configured, $, $$, esc, toast, fmtTime, toDate, resizeImage, lightbox, barsHTML, notConfiguredHTML, TYPE_LABEL, LETTERS, optList, limitText } from './common.js';
const { doc, collection, getDoc, getDocs, setDoc, deleteDoc, onSnapshot, query, where, serverTimestamp, writeBatch } = fb;

if (!configured) { document.body.innerHTML = notConfiguredHTML(); throw new Error('not configured'); }

// ---------- account: Google sign-in; profile + course list live in users/{uid} ----------
['yuvio_me', 'yuvio_profile', 'yuvio_courses'].forEach(k => { try { localStorage.removeItem(k); } catch { } }); // old guest-mode data
// LINE opens links in its own browser, where Google sign-in is blocked: ask LINE to use the real browser
const UA = navigator.userAgent || '';
if (/\bLine\//i.test(UA) && !/openExternalBrowser=1/.test(location.search)) {
  const u = new URL(location.href); u.searchParams.set('openExternalBrowser', '1'); location.replace(u.href);
}
const IN_APP = /\bLine\/|FBAN|FBAV|FB_IAB|Instagram|MicroMessenger|KAKAOTALK|Threads/i.test(UA);
let me = null;          // {studentId, name}
let myCourses = [];     // [{code, id, name, semester, teacher}]
let gUser = null;
const userRef = () => doc(db, 'users', uid);
const saveCourses = () => setDoc(userRef(), { courses: myCourses.map(c => ({ code: c.code, id: c.id, name: c.name || '', semester: c.semester || '', teacher: c.teacher || '' })), at: serverTimestamp() }, { merge: true }).catch(e => console.error(e));

let urlCode = (new URLSearchParams(location.search).get('c') || '').toUpperCase();
let uid = null, courseId = null, course = null;
let RAWQS = [], QS = [], LIVE = [], MYANS = {}, ANN = [], READ = new Set(), openQ = null, pane = 'list';
let RCS = [], MYCHK = {}, PUB = null;
let TOPS = [], POSTS = [], openTop = null, newTopic = false;
let HWS = [], MYSUB = {}, MYFB = {}, openHw = null, hwDraft = null;
let histTab = 'q', histFolder = null, infoTab = 'ann';
let draft = { choice: [], text: '', image: null }, draftFor = null;
let unsub = [], unsubHome = [];

const pad2 = n => String(n).padStart(2, '0');
const ymdhm = v => { const d = toDate(v); return d ? `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : ''; };
const ymd = v => ymdhm(v).slice(0, 10);
const emptyState = (title, sub, img = '🐣') => `<div class="empty"><div class="empty-ic">${img}</div><h3>${title}</h3><p class="muted small">${sub}</p></div><button class="fab" title="重新整理" onclick="location.reload()">↻</button>`;

function show(v) {
  ['vLogin', 'vProfile', 'vHome', 'vMain', 'vMe'].forEach(x => $('#' + x).classList.toggle('hidden', x !== v));
  $('#backBtn').classList.toggle('hidden', v !== 'vMain' && v !== 'vMe');
  if (v === 'vMe') $('#backBtn').dataset.mode = 'home';
  $('#bnav').classList.toggle('hidden', v !== 'vMain');
  $('#homeBtns').classList.toggle('hidden', v !== 'vHome');
  if (v !== 'vMain') $('#cTitle').textContent = '';
  document.body.classList.toggle('in-course', v === 'vMain');
}
function stopCourse() { unsub.forEach(f => f()); unsub = []; courseId = null; }
function stopHome() { unsubHome.forEach(f => f()); unsubHome = []; }

// 排程: a live question with startAt/endAt is only open inside that window
const msOf = v => { const d = toDate(v); return d ? d.getTime() : null; };
function effQ(q) {
  if (q.status !== 'live') return q;
  const now = Date.now(), st = msOf(q.startAt), en = msOf(q.endAt);
  if (st && now < st) return { ...q, status: 'sched' };
  if (en && now > en) return { ...q, status: 'closed' };
  return q;
}
// ---------- start ----------
fb.onAuthStateChanged(auth, async u => {
  stopCourse(); stopHome();
  if (u && (u.isAnonymous || !u.email)) { await fb.signOut(auth); return; }   // old guest login → must use Google
  if (!u) { uid = null; gUser = null; me = null; myCourses = []; return showLogin(); }
  uid = u.uid; gUser = u;
  try {
    const d = await getDoc(userRef());
    const x = d.exists() ? d.data() : {};
    me = x.studentId && x.name ? { studentId: x.studentId, name: x.name } : null;
    myCourses = Array.isArray(x.courses) ? x.courses : [];
  } catch (e) { console.error(e); showLogin(); $('#lErr').textContent = '無法讀取資料：' + (e.code || e.message); return; }
  if (!me) return showProfile(true);
  goAfterLogin();
});
function goAfterLogin() {
  if (urlCode) { const c = urlCode; urlCode = ''; history.replaceState(null, '', location.pathname); joinCourse(c); }
  else showHome();
}

// ---------- Google login ----------
function showLogin() {
  show('vLogin');
  $('#lInApp').classList.toggle('hidden', !IN_APP);
  $('#lErr').textContent = '';
}
$('#gLogin').onclick = async () => {
  $('#lErr').textContent = '';
  try {
    const p = new fb.GoogleAuthProvider(); p.setCustomParameters && p.setCustomParameters({ prompt: 'select_account' });
    await fb.signInWithPopup(auth, p);
  } catch (e) {
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    $('#lErr').textContent = e.code === 'auth/popup-blocked' ? '登入視窗被擋住了，請允許彈出視窗後再按一次。'
      : (e.code === 'auth/unauthorized-domain' || /disallowed_useragent/.test(e.message || '')) ? '這個瀏覽器不能用 Google 登入，請改用 Chrome 或 Safari 開啟。'
      : '登入失敗：' + (e.code || e.message);
    if (IN_APP) $('#lInApp').classList.remove('hidden');
  }
};
$('#lCopy').onclick = async () => { try { await navigator.clipboard.writeText(location.href.replace(/[?&]openExternalBrowser=1/, '')); toast('已複製網址，請貼到 Chrome／Safari'); } catch { prompt('請複製這個網址到瀏覽器：', location.href); } };

// ---------- profile (學號 + 姓名 only) ----------
function showProfile(first) {
  stopCourse(); stopHome(); show('vProfile');
  $('#pTitle').textContent = first ? '歡迎使用 YUVIO' : '我的資料';
  $('#pHint').textContent = first ? `已用 ${gUser ? gUser.email : 'Google'} 登入。第一次使用請輸入學號與姓名（之後不用再輸入）。` : '修改後，下次進入課程時會更新。';
  $('#pSid').value = me ? me.studentId : ''; $('#pName').value = me ? me.name : ((gUser && gUser.displayName) || '');
  $('#pCancel').classList.toggle('hidden', first);
  $('#pBtn').textContent = first ? '開始' : '儲存';
  $('#pErr').textContent = '';
  (me ? $('#pName') : $('#pSid')).focus();
}
$('#pBtn').onclick = async () => {
  const studentId = $('#pSid').value.trim().slice(0, 30), name = $('#pName').value.trim().slice(0, 40);
  if (!studentId || !name) { $('#pErr').textContent = '請輸入學號與姓名'; return; }
  const first = !me;
  try { await setDoc(userRef(), { studentId, name, email: gUser.email, at: serverTimestamp() }, { merge: true }); }
  catch (e) { $('#pErr').textContent = '儲存失敗：' + (e.code || e.message); return; }
  me = { studentId, name };
  if (first) goAfterLogin();
  else { toast('已更新，下次進入課程時生效'); showMe(); }
};
$('#pCancel').onclick = () => showMe();

// ---------- 我的 (profile + logout) ----------
function showMe() {
  stopCourse(); stopHome(); show('vMe');
  $('#meAv').textContent = (me.name || '?').slice(-2);
  $('#meName').textContent = me.name; $('#meName2').textContent = me.name;
  $('#meSid').textContent = '學號 ' + me.studentId; $('#meSid2').textContent = me.studentId;
  $('#meN').textContent = myCourses.length;
  $('#meEmail').textContent = gUser ? gUser.email : '';
}
$('#meBtn').onclick = showMe;
$('#rowName').onclick = () => showProfile(false);
$('#rowSid').onclick = () => showProfile(false);
$('#rowCourses').onclick = showHome;
$('#logoutBtn').onclick = async () => {
  if (!confirm('確定要登出？\n下次用同一個 Google 帳號登入，課程都還在。')) return;
  await fb.signOut(auth);
};

// ---------- home: 全部課程 ----------
const liveState = {};
function showHome() {
  stopCourse(); stopHome(); show('vHome');
  renderHome();
  for (const c of myCourses) {
    if (!c.id) continue;
    unsubHome.push(onSnapshot(doc(db, 'courses', c.id), d => {
      // a course leaves the list only when the teacher deletes it or 退選s this student
      if (!d.exists() || (d.data().dropped || []).includes(me.studentId)) { dropCourse(c.id); return; }
      const data = d.data(); c.name = data.name; c.semester = data.semester; c.teacher = data.teacherName || ''; renderHome();
    }, () => {}));
    unsubHome.push(onSnapshot(query(collection(db, 'courses', c.id, 'rollcalls'), where('status', '==', 'open')),
      q => { liveState[c.id] = { ...(liveState[c.id] || {}), rc: q.docs.length }; renderHome(); }, () => {}));
    unsubHome.push(onSnapshot(query(collection(db, 'courses', c.id, 'questions'), where('status', '==', 'live')),
      q => { liveState[c.id] = { ...(liveState[c.id] || {}), liveIds: q.docs.filter(d => effQ({ id: d.id, ...d.data() }).status === 'live').map(d => d.id) }; renderHome(); }, () => {}));
    unsubHome.push(onSnapshot(query(collection(db, 'courses', c.id, 'answers'), where('uid', '==', uid)),
      q => { liveState[c.id] = { ...(liveState[c.id] || {}), done: new Set(q.docs.map(d => d.data().questionId)) }; renderHome(); }, () => {}));
    unsubHome.push(onSnapshot(collection(db, 'courses', c.id, 'announcements'), s => { annIds[c.id] = s.docs.map(d => d.id); renderHome(); }, () => {}));
    unsubHome.push(onSnapshot(query(collection(db, 'courses', c.id, 'reads'), where('uid', '==', uid)), s => { readIds[c.id] = new Set(s.docs.map(d => d.data().aid)); renderHome(); }, () => {}));
  }
}
const annIds = {}, readIds = {};
function dropCourse(cid) { if (!myCourses.some(x => x.id === cid)) return; myCourses = myCourses.filter(x => x.id !== cid); saveCourses(); renderHome(); }
function unreadOf(cid) { const r = readIds[cid] || new Set(); return (annIds[cid] || []).filter(a => !r.has(a)).length; }
function renderHome() {
  if (!myCourses.length) { $('#courseList').innerHTML = emptyState('還沒有課程', '按右上角 ＋ 輸入課程代碼，或掃老師的 QR code', '📚'); return; }
  const groups = {};
  myCourses.forEach(c => (groups[c.semester || '其他'] = groups[c.semester || '其他'] || []).push(c));
  const sems = Object.keys(groups).sort((a, b) => b.localeCompare(a, 'zh-Hant', { numeric: true }));
  $('#courseList').innerHTML = sems.map(sem => `
    <div class="sem-head"><span>學期 ${esc(sem)}</span><span class="muted small">${groups[sem].length} 堂課程</span></div>
    <div class="sem-list">` + groups[sem].map(c => {
      const st = liveState[c.id] || {}, un = unreadOf(c.id);
      const todo = (st.liveIds || []).filter(id => !(st.done || new Set()).has(id)).length;
      return `<div class="sc-item course-card" data-code="${esc(c.code)}">
        <div class="row"><b class="sc-name">${esc(c.name || c.code)}</b></div>
        <div class="row small" style="margin-top:4px"><span class="muted">${esc(sem)}${c.teacher ? ' ' + esc(c.teacher) : ''}</span><div class="spacer"></div>
          ${st.gone ? '<span class="muted">課程已關閉</span>' : ''}
          ${st.rc ? '<span class="sc-live">● 點名中</span>' : ''}
          ${todo ? `<span class="sc-live">● ${todo} 題待作答</span>` : ''}
          ${un ? `<span class="sc-notice">● ${un} 則通知</span>` : ''}</div>
      </div>`;
    }).join('') + '</div>').join('');
  $$('#courseList .course-card').forEach(el => el.onclick = () => joinCourse(el.dataset.code));
}
// ＋ (top right): join a course by code
function openJoin(code = '') { $('#joinModal').classList.remove('hidden'); $('#hCode').value = code; $('#hErr').textContent = ''; $('#hCode').focus(); }
$('#plusBtn').onclick = () => openJoin();
$('#hClose').onclick = () => $('#joinModal').classList.add('hidden');
$('#hJoin').onclick = () => { const c = $('#hCode').value.trim().toUpperCase(); if (c) joinCourse(c); };
$('#hCode').onkeydown = e => { if (e.key === 'Enter') $('#hJoin').click(); };

// ---------- join / open a course ----------
async function joinCourse(code) {
  $('#hErr').textContent = '';
  try {
    const c = await getDoc(doc(db, 'codes', code));
    if (!c.exists()) throw new Error(`找不到課程代碼「${code}」`);
    const cid = c.data().courseId;
    const sref = doc(db, 'courses', cid, 'students', uid);
    const prev = await getDoc(sref);
    const p = prev.exists() ? prev.data() : null;
    if (!p || p.studentId !== me.studentId || p.name !== me.name || p.email !== gUser.email || !p.lastSeen || Date.now() - toDate(p.lastSeen) > 6 * 3600e3) {
      // one Google account per 學號 in each course
      const cinfo = (await getDoc(doc(db, 'courses', cid))).data() || {};
      const want = (cinfo.rosterEmail || {})[me.studentId];
      if (want && want !== (gUser.email || '').toLowerCase())
        throw Object.assign(new Error(`學號 ${me.studentId} 在老師的名單上登記的是另一個 Google 帳號（${want.replace(/^(.).*(@.*)$/, '$1***$2')}）。\n請用那個帳號登入，或請老師更正。`), { code: 'sid-taken' });
      const claimRef = doc(db, 'courses', cid, 'sids', me.studentId);
      const claim = await getDoc(claimRef);
      if (claim.exists() && claim.data().uid !== uid)
        throw Object.assign(new Error(`學號 ${me.studentId} 已經被另一個 Google 帳號加入這門課。\n如果這是你的學號，請洽老師處理。`), { code: 'sid-taken' });
      const b = writeBatch(db);
      if (!claim.exists()) b.set(claimRef, { uid, at: serverTimestamp() });
      if (p && p.studentId && p.studentId !== me.studentId) {
        const oldRef = doc(db, 'courses', cid, 'sids', p.studentId), oc = await getDoc(oldRef);
        if (oc.exists() && oc.data().uid === uid) b.delete(oldRef);   // release my old 學號
      }
      b.set(sref, { studentId: me.studentId, name: me.name, email: gUser.email, joinedAt: p ? p.joinedAt : serverTimestamp(), lastSeen: serverTimestamp() });
      await b.commit();
    }
    const cs = await getDoc(doc(db, 'courses', cid));
    const data = cs.data() || {};
    myCourses = [{ code, id: cid, name: data.name, semester: data.semester, teacher: data.teacherName || '' }, ...myCourses.filter(x => x.code !== code)]; saveCourses();
    $('#joinModal').classList.add('hidden');
    openCourse(cid, data);
  } catch (e) {
    console.error(e);
    const msg = e.code === 'permission-denied' ? '無法加入這門課（可能已被老師退選），請洽老師' : (e.message || String(e));
    if ($('#vHome').classList.contains('hidden')) showHome();
    openJoin(code); $('#hErr').textContent = msg;
  }
}
function openCourse(cid, data) {
  stopHome(); stopCourse();
  courseId = cid; course = data; pane = 'list'; openQ = null; QS = []; LIVE = []; MYANS = {}; ANN = []; READ = new Set(); RCS = []; MYCHK = {}; PUB = null;
  TOPS = []; POSTS = []; openTop = null; newTopic = false; HWS = []; MYSUB = {}; MYFB = {}; openHw = null; hwDraft = null; histTab = 'q'; histFolder = null; infoTab = 'ann';
  show('vMain');
  $('#cTitle').textContent = data.name || '';
  let firstQ = true, firstRc = true;
  const c = n => collection(db, 'courses', cid, n);
  const mineQ = n => query(c(n), where('uid', '==', uid));
  unsub.push(onSnapshot(doc(db, 'courses', cid), d => { course = d.data() || {}; $('#cTitle').textContent = course.name || ''; render(); }, e => console.error(e)));
  unsub.push(onSnapshot(query(c('questions'), where('status', 'in', ['live', 'closed'])), s => {
    RAWQS = s.docs.map(d => ({ id: d.id, ...d.data() }));
    applyQs(firstQ); firstQ = false; render();
  }, e => console.error(e)));
  function applyQs(first) {
    const before = new Set(LIVE.map(q => q.id));
    QS = RAWQS.map(effQ).filter(q => q.status !== 'sched');
    LIVE = QS.filter(q => q.status === 'live').sort((a, b) => (toDate(b.openedAt) || Date.now()) - (toDate(a.openedAt) || Date.now()));
    const fresh = LIVE.filter(q => !before.has(q.id) && !MYANS[q.id]);
    if (!first && fresh.length) { if (navigator.vibrate) navigator.vibrate(120); toast('老師出了新題目：' + fresh[0].title.slice(0, 20)); }
  }

  unsub.push((() => { const t = setInterval(() => { if (RAWQS.length) { applyQs(false); render(); } }, 15000); return () => clearInterval(t); })());
  unsub.push(onSnapshot(mineQ('answers'), s => { MYANS = {}; s.docs.forEach(d => MYANS[d.data().questionId] = d.data()); render(); }, e => console.error(e)));
  unsub.push(onSnapshot(c('announcements'), s => { ANN = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now())); render(); }, e => console.error(e)));
  unsub.push(onSnapshot(mineQ('reads'), s => { READ = new Set(s.docs.map(d => d.data().aid)); render(); }, e => console.error(e)));
  unsub.push(onSnapshot(c('rollcalls'), s => {
    const wasOpen = new Set(RCS.filter(r => r.status === 'open').map(r => r.id));
    RCS = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.openedAt) || Date.now()) - (toDate(a.openedAt) || Date.now()));
    const fresh = RCS.find(r => r.status === 'open' && !wasOpen.has(r.id));
    if (!firstRc && fresh && !MYCHK[fresh.id]) { if (navigator.vibrate) navigator.vibrate([100, 60, 100]); toast('老師開始點名了！'); }
    firstRc = false; render();
  }, e => console.error(e)));
  unsub.push(onSnapshot(mineQ('checkins'), s => { MYCHK = {}; s.docs.forEach(d => MYCHK[d.data().rid] = d.data()); render(); }, e => console.error(e)));
  unsub.push(onSnapshot(c('assignments'), s => { HWS = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(a.due) || 0) - (toDate(b.due) || 0)); render(); }, e => console.error(e)));
  unsub.push(onSnapshot(mineQ('submissions'), s => { MYSUB = {}; s.docs.forEach(d => MYSUB[d.data().hid] = d.data()); render(); }, e => console.error(e)));
  unsub.push(onSnapshot(mineQ('feedback'), s => { MYFB = {}; s.docs.forEach(d => MYFB[d.data().hid] = d.data()); render(); }, e => console.error(e)));
  WALL = { walls: [], posts: [], likes: [], cmts: [] }; wallUI = { open: new Set(), form: null }; discTab = 'disc';
  const wallRedraw = () => { if (pane === 'disc' && discTab === 'wall') render(); };
  [['walls', 'walls'], ['wlikes', 'likes'], ['wcomments', 'cmts']].forEach(([n, k]) =>
    unsub.push(onSnapshot(c(n), s => { WALL[k] = s.docs.map(d => ({ id: d.id, ...d.data() })); if (k === 'walls') syncWall(); else wallRedraw(); }, e => console.error(e))));
  // 作品: only what I may see — my own, ⭐ featured, the teacher's, and columns that are open to the class right now
  const WP = { mine: [], star: [], tch: [], col: {} }, colSubs = {};
  const mergeWP = () => {
    const m = new Map(), add = a => a.forEach(p => m.set(p.id, p));
    add(WP.mine); add(WP.star); add(WP.tch);
    WALL.walls.forEach(w => { if (wallSeen(w) && WP.col[w.id]) add(WP.col[w.id]); });
    WALL.posts = [...m.values()]; wallRedraw();
  };
  const listen = (q, set) => onSnapshot(q, s => { set(s.docs.map(d => ({ id: d.id, ...d.data() }))); mergeWP(); }, e => { console.error(e); set([]); mergeWP(); });
  const syncWall = () => {
    const vis = new Set(WALL.walls.filter(w => wallSeen(w)).map(w => w.id));
    Object.keys(colSubs).forEach(id => { if (!vis.has(id)) { colSubs[id](); delete colSubs[id]; delete WP.col[id]; } });
    vis.forEach(id => { if (!colSubs[id]) colSubs[id] = listen(query(c('wposts'), where('wid', '==', id)), a => WP.col[id] = a); });
    mergeWP();
  };
  unsub.push(listen(mineQ('wposts'), a => WP.mine = a));
  unsub.push(listen(query(c('wposts'), where('featured', '==', true)), a => WP.star = a));
  unsub.push(listen(query(c('wposts'), where('teacher', '==', true)), a => WP.tch = a));
  const wallTick = setInterval(syncWall, 20000);
  unsub.push(() => { clearInterval(wallTick); Object.values(colSubs).forEach(f => f()); });
  unsub.push(onSnapshot(c('topics'), s => { TOPS = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now())); render(); }, e => console.error(e)));
  unsub.push(onSnapshot(c('posts'), s => { POSTS = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(a.at) || Date.now()) - (toDate(b.at) || Date.now())); if (pane === 'disc') render(); }, e => console.error(e)));
  unsub.push(onSnapshot(doc(db, 'courses', cid, 'pubstats', uid), d => { PUB = d.exists() ? d.data() : null; if (pane === 'ann') render(); }, () => {}));
  render();
}
$$('.bnav button').forEach(b => b.onclick = () => { pane = b.dataset.p; openQ = null; openTop = null; openHw = null; newTopic = false; histFolder = null; render(); window.scrollTo(0, 0); });

// ---------- what goes where ----------
const hwOpen = h => !h.closed && (h.allowLate || toDate(h.due) > new Date());
// 題目列表: only things still waiting for me
const todoQs = () => LIVE.filter(q => !MYANS[q.id]);
const todoHws = () => HWS.filter(h => hwOpen(h) && !MYSUB[h.id]);
// 歷史紀錄: everything I answered, plus everything that has closed
const histQs = () => QS.filter(q => MYANS[q.id] || q.status === 'closed');
const histHws = () => HWS.filter(h => MYSUB[h.id] || MYFB[h.id] || !hwOpen(h));

function render() {
  if (!courseId) return;
  $$('.bnav button').forEach(b => b.classList.toggle('on', b.dataset.p === pane));
  const unread = ANN.filter(a => !READ.has(a.id)).length;
  $('#unreadN').textContent = unread; $('#unreadN').classList.toggle('hidden', !unread);
  const todo = todoQs().length + todoHws().length;
  $('#todoN').textContent = todo; $('#todoN').classList.toggle('hidden', !todo);
  const rcTodo = RCS.filter(r => r.status === 'open' && !MYCHK[r.id]).length;
  $('#rcN').textContent = '!'; $('#rcN').classList.toggle('hidden', !rcTodo);
  $('#backBtn').dataset.mode = openQ ? 'q' : openHw ? 'hw' : (pane === 'disc' && (openTop || newTopic)) ? 'topic' : (pane === 'hist' && histFolder) ? 'folder' : 'course';
  if (openQ) return renderDetail();
  if (openHw) return renderHwDetail();
  if (pane === 'list') renderList();
  else if (pane === 'rc') renderRc();
  else if (pane === 'hist') renderHist();
  else if (pane === 'disc') renderDisc();
  else renderInfo();
}
$('#backBtn').onclick = () => {
  const m = $('#backBtn').dataset.mode;
  if (m === 'q') openQ = null;
  else if (m === 'hw') openHw = null;
  else if (m === 'topic') { openTop = null; newTopic = false; }
  else if (m === 'folder') histFolder = null;
  else return showHome();
  render(); window.scrollTo(0, 0);
};

function qCard(q) {
  const a = MYANS[q.id], live = q.status === 'live';
  const chip = a ? '<span class="chip done">已作答</span>' : `<span class="chip">${live ? '未作答' : '未作答（已結束）'}</span>`;
  const extra = q.showResult ? '<span class="chip res">已公布結果</span>' : '';
  return `<div class="qcard" data-q="${q.id}">
    <div class="row"><b>${TYPE_LABEL[q.type]}</b><div class="spacer"></div><span class="small muted">${live ? (q.lock ? (a ? '已交卷' : '交卷一次就不能改答案') : '此題開放修改答案') : '已結束'}</span></div>
    <div class="qc-title">${esc(q.title)}</div>
    <div class="qc-foot">${chip}${extra}</div></div>`;
}
function hwChip(h) {
  const sub = MYSUB[h.id], fbk = MYFB[h.id];
  if (fbk && fbk.score != null) return `<span class="chip done">${fbk.score} / ${fbk.max} 分</span>`;
  if (sub) return sub.late ? '<span class="chip late">遲交</span>' : '<span class="chip done">已繳交</span>';
  return hwOpen(h) ? '<span class="chip">未繳交</span>' : '<span class="chip abs">未繳交（已截止）</span>';
}
const hwCard = x => `<div class="qcard" data-hw="${x.id}"><div class="row"><b>作業</b><div class="spacer"></div><span class="small muted">截止 ${fmtTime(x.due)}</span></div><div class="qc-title">${esc(x.title)}</div><div class="qc-foot">${hwChip(x)}</div></div>`;
function bindCards() {
  $$('#pane .qcard[data-q]').forEach(el => el.onclick = () => { const q = QS.find(x => x.id === el.dataset.q); openQ = { ...q }; draftFor = null; render(); window.scrollTo(0, 0); });
  $$('#pane .qcard[data-hw]').forEach(el => el.onclick = () => { openHw = el.dataset.hw; hwDraft = null; render(); window.scrollTo(0, 0); });
}

// ----- a. 題目列表 -----
function renderList() {
  const qs = todoQs(), hws = todoHws();
  if (!qs.length && !hws.length) { $('#pane').innerHTML = emptyState('目前沒有播放任何題目', '老師說有題目播放中？按重整鍵試試'); return; }
  $('#pane').innerHTML = (hws.length ? '<h3 class="sec">作業</h3>' + hws.map(hwCard).join('') : '') +
    (qs.length ? '<h3 class="sec">作答中（無作答時間限制）</h3>' + qs.map(qCard).join('') : '');
  bindCards();
}

// ----- c. 歷史紀錄: 問答紀錄 (by folder) + 點名紀錄 -----
function subTabs(cur, a, b, dot) {
  return `<div class="stabs"><button data-st="${a[0]}" class="${cur === a[0] ? 'on' : ''}">${a[1]}</button><button data-st="${b[0]}" class="${cur === b[0] ? 'on' : ''}">${b[1]}${dot ? '<span class="dot"></span>' : ''}</button></div>`;
}
function renderHist() {
  let h = subTabs(histTab, ['q', '問答紀錄'], ['rc', '點名紀錄']);
  if (histTab === 'q') {
    const qs = histQs(), hws = histHws();
    const folders = {};
    qs.forEach(q => (folders[q.folder || '未分類題目'] = folders[q.folder || '未分類題目'] || []).push(q));
    if (!histFolder) {
      const names = Object.keys(folders).sort((a, b) => a === '未分類題目' ? 1 : b === '未分類題目' ? -1 : a.localeCompare(b, 'zh-Hant', { numeric: true }));
      h += (hws.length ? `<div class="folder-row" data-f="__hw"><span class="f-ic">📁</span><div><b>作業</b><div class="small muted">${hws.length} 份作業</div></div></div>` : '') +
        names.map(n => `<div class="folder-row" data-f="${esc(n)}"><span class="f-ic">📁</span><div><b>${esc(n)}</b><div class="small muted">${folders[n].length}道題目</div></div></div>`).join('');
      if (!names.length && !hws.length) h += emptyState('還沒有紀錄', '作答過或已結束的題目會出現在這裡', '🗂️');
      $('#pane').innerHTML = h;
      $$('#pane [data-f]').forEach(el => el.onclick = () => { histFolder = el.dataset.f; render(); window.scrollTo(0, 0); });
    } else if (histFolder === '__hw') {
      $('#pane').innerHTML = h + `<h3 class="sec">📁 作業</h3>` + hws.map(hwCard).join('');
    } else {
      const list = (folders[histFolder] || []).sort((a, b) => (toDate(b.openedAt) || 0) - (toDate(a.openedAt) || 0));
      $('#pane').innerHTML = h + `<h3 class="sec">📁 ${esc(histFolder)}</h3>` + list.map(qCard).join('');
    }
    bindCards();
  } else {
    const past = RCS.filter(r => r.status !== 'open');
    h += past.length ? '<div class="sem-list">' + past.map(r => {
      const s = myRcStatus(r);
      const ic = s === '準時' ? '<span class="rc-ok">✓</span>' : s === '遲到' ? '<span class="rc-late">遲</span>' : s === '請假' ? '<span class="rc-leave">假</span>' : '<span class="rc-no">✕</span>';
      const ck = MYCHK[r.id], ct = ck && toDate(ck.at);
      return `<div class="rc-row ${s === '未到' ? 'bad' : ''}">${ic}<div><div class="small rc-time">${ct ? ymdhm(ck.at) + ':' + pad2(ct.getSeconds()) : '-'}</div><div>${s} <span class="small">開放時間：${ymdhm(r.openedAt)}</span></div></div></div>`;
    }).join('') + '</div>' : emptyState('還沒有點名紀錄', '老師點過名之後，結果會出現在這裡', '📋');
    $('#pane').innerHTML = h;
  }
  $$('#pane [data-st]').forEach(b => b.onclick = () => { histTab = b.dataset.st; histFolder = null; render(); });
}
// my status in one roll call: teacher's published record first, then my own check-in
function myRcStatus(r) {
  const p = PUB && PUB.rc && PUB.rc[r.id];
  if (p) return p === '出席' ? '準時' : (p === '缺席' || p === '未簽到' || p === '未點') ? '未到' : p;
  const c = MYCHK[r.id];
  if (!c) return '未到';
  const late = r.lateAfter > 0 && toDate(r.openedAt) && toDate(c.at) && (toDate(c.at) - toDate(r.openedAt)) > r.lateAfter * 60000;
  return late ? '遲到' : '準時';
}
function renderHwDetail() {
  const h = HWS.find(x => x.id === openHw); if (!h) { openHw = null; return render(); }
  const sub = MYSUB[h.id], fbk = MYFB[h.id], open = hwOpen(h), k = h.kinds || { text: true, img: true, link: true };
  const past = toDate(h.due) < new Date();
  if (!hwDraft) {
    hwDraft = { text: sub ? sub.text || '' : '', link: sub ? sub.link || '' : '', images: [], loaded: !sub || !sub.nImg };
    if (sub && sub.nImg) getDoc(doc(db, 'courses', courseId, 'subimgs', h.id + '_' + uid)).then(d => { hwDraft.images = d.exists() ? d.data().images || [] : []; hwDraft.loaded = true; if (openHw === h.id) renderHwDetail(); }).catch(e => console.error(e));
  }
  let html = `<div class="card"><div class="row" style="gap:6px"><span class="pill">作業</span>${hwChip(h)}</div>
    <h2 style="font-size:20px;margin-top:8px">${esc(h.title)}</h2>
    <div class="small muted" style="margin:4px 0">截止 ${fmtTime(h.due)}${past ? (h.allowLate && !h.closed ? '（已截止，仍可遲交）' : '（已截止）') : ''} · 滿分 ${h.max}</div>
    ${h.body ? `<div style="white-space:pre-wrap;margin-top:8px">${esc(h.body)}</div>` : ''}</div>`;
  if (fbk) html += `<div class="card" style="background:#eef6fd"><div class="small muted">老師評分</div><div class="big-score">${fbk.score ?? '—'}<span style="font-size:20px;color:var(--muted)"> / ${fbk.max}</span></div>${fbk.comment ? `<div style="white-space:pre-wrap;margin-top:8px">💬 ${esc(fbk.comment)}</div>` : ''}</div>`;
  html += `<div class="card"><h3>${sub ? '我的繳交' : '繳交作業'}</h3>`;
  const dis = open ? '' : 'disabled';
  if (k.text) html += `<label>文字</label><textarea id="hwT" rows="5" ${dis} placeholder="輸入內容">${esc(hwDraft.text)}</textarea>`;
  if (k.link) html += `<label>連結（Google 雲端、YouTube…）</label><input id="hwL" ${dis} placeholder="https://" value="${esc(hwDraft.link)}">`;
  if (k.img) {
    html += `<label>照片（最多 3 張）</label>`;
    if (!hwDraft.loaded) html += '<p class="small muted">照片載入中…</p>';
    else html += `<div class="hw-imgs">${hwDraft.images.map((src, i) => `<div style="position:relative"><img src="${src}" data-lb>${open ? `<button class="ghost small" data-rmimg="${i}" style="position:absolute;top:0;right:0;background:#fff">✕</button>` : ''}</div>`).join('')}</div>
      ${open && hwDraft.images.length < 3 ? '<label class="choice" style="text-align:center;cursor:pointer">📷 拍照或選擇照片<input type="file" accept="image/*" id="hwI" class="hidden" multiple></label>' : ''}`;
  }
  if (open) html += `<button class="primary" id="hwSend" style="width:100%;padding:13px;margin-top:12px;font-size:16px" ${hwDraft.loaded ? '' : 'disabled'}>${sub ? '更新繳交' : past ? '遲交繳交' : '繳交'}</button>`;
  if (sub) html += `<p class="small muted" style="text-align:center;margin-top:8px">✓ 已於 ${fmtTime(sub.at) || '剛剛'} 繳交${sub.late ? '（遲交）' : ''}${open ? '，截止前都可以修改' : ''}</p>`;
  else if (!open) html += '<p class="small muted" style="text-align:center">已截止，不能繳交</p>';
  html += '</div>';
  $('#pane').innerHTML = html;
  const t = $('#hwT'); if (t) t.oninput = () => hwDraft.text = t.value;
  const l = $('#hwL'); if (l) l.oninput = () => hwDraft.link = l.value;
  $$('#pane img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  $$('#pane [data-rmimg]').forEach(b => b.onclick = () => { hwDraft.images.splice(Number(b.dataset.rmimg), 1); renderHwDetail(); });
  const fi = $('#hwI'); if (fi) fi.onchange = async () => {
    const files = [...fi.files].slice(0, 3 - hwDraft.images.length);
    try { for (const f of files) hwDraft.images.push(await resizeImage(f, 1000, 270000)); renderHwDetail(); } catch (e) { toast(e.message); }
  };
  const sb = $('#hwSend'); if (sb) sb.onclick = async () => {
    const text = (hwDraft.text || '').trim().slice(0, 5000), link = (hwDraft.link || '').trim().slice(0, 500);
    if (!text && !link && !hwDraft.images.length) return toast('請先填寫或上傳內容');
    const late = toDate(h.due) < new Date();
    if (late && !confirm('已超過截止時間，會標示為「遲交」。確定繳交？')) return;
    sb.disabled = true; sb.textContent = '繳交中…';
    try {
      const b = writeBatch(db);
      b.set(doc(db, 'courses', courseId, 'submissions', h.id + '_' + uid), { hid: h.id, uid, studentId: me.studentId, name: me.name, text, link, nImg: hwDraft.images.length, late, at: serverTimestamp(), edits: sub ? (sub.edits || 0) + 1 : 0 });
      b.set(doc(db, 'courses', courseId, 'subimgs', h.id + '_' + uid), { hid: h.id, uid, images: hwDraft.images });
      await b.commit();
      toast('繳交成功 ✓'); hwDraft = null; openHw = null; render();
    } catch (e) {
      console.error(e); toast(e.code === 'permission-denied' ? '已截止或老師已停止繳交' : '繳交失敗（照片可能太大），請再試一次');
      sb.disabled = false; sb.textContent = '繳交';
    }
  };
}
function renderDetail() {
  // keep the question fresh if it's still open
  const fresh = LIVE.find(x => x.id === openQ.id);
  const q = fresh ? { ...fresh, live: true } : { ...openQ, live: openQ.live && openQ.status === 'live' && !!fresh };
  const live = !!fresh;
  const mine = MYANS[q.id];
  const key = q.id + (mine ? '1' : '0');
  if (draftFor !== key) { draftFor = key; draft = initDraft(q, mine); }
  if (q.type === 'quiz' || q.type === 'survey') return renderQuiz(q, live, mine);
  if (q.type === 'peer') return renderPeer(q, live, mine);
  const can = live && !(q.lock && mine);
  let h = `<div class="card"><div class="row" style="gap:6px;margin-bottom:8px">${live ? '<span class="pill live">● 作答中</span>' : '<span class="pill closed">已結束</span>'}<span class="pill">${TYPE_LABEL[q.type]}</span>${q.anon ? '<span class="pill">🙈 匿名</span>' : ''}</div>
    <h2 style="white-space:pre-wrap;font-size:20px">${esc(q.title)}</h2>${q.image ? `<img class="qimg" src="${q.image}" data-lb>` : ''}`;
  if (q.type === 'single' || q.type === 'multi') {
    if (q.type === 'multi' && can) h += `<p class="small muted" style="margin:0 0 6px">${limitText(q) || '可以選多個'}</p>`;
    const K = q.options.length;
    h += optList(q).map((o, i) => {
      const on = draft.choice.includes(i);
      const ok = q.showResult && (q.correct || []).includes(i), img = (q.optImgs || [])[i];
      return `<button class="choice ${on ? 'on' : ''} ${ok ? 'correct' : ''}" data-i="${i}" ${can ? '' : 'disabled'}><b>${LETTERS[i]}.</b> ${esc(o)} ${ok ? '<span style="color:var(--ok);float:right">✓</span>' : ''}${img ? `<img class="opt-img" src="${img}">` : ''}</button>` +
        (i === K && on ? `<input id="otherText" maxlength="300" placeholder="請填寫「其他」的內容" value="${esc(draft.text)}" ${can ? '' : 'disabled'}>` : '');
    }).join('');
  } else if (q.type === 'text' && (q.photo || 'no') !== 'no') {
    // 問答題 with a photo: type and/or upload a picture
    const must = q.photo === 'must', prev = draft.image === false ? null : draft.image || (mine && mine.image);
    h += `<textarea id="ansText" rows="4" placeholder="${must ? '補充說明（選填）' : '輸入你的答案'}" ${can ? '' : 'disabled'}>${esc(draft.text)}</textarea>
      ${can ? `<label class="choice photo-btn">📷 ${prev ? '換一張圖片' : must ? '拍照或選擇圖片（必填）' : '加圖片（選填）'}<input type="file" accept="image/*" id="ansImg" class="hidden"></label>` : ''}
      ${prev ? `<img class="preview" src="${prev}" data-lb>${can && !must ? '<a href="#" class="small muted" id="ansImgDel">移除圖片</a>' : ''}` : ''}`;
  } else if (q.type === 'text') {
    h += `<textarea id="ansText" rows="5" placeholder="輸入你的答案" ${can ? '' : 'disabled'}>${esc(draft.text)}</textarea>`;
  } else if (q.type === 'image') {
    const prev = draft.image || (mine && mine.image);
    h += `${can ? `<label class="choice" style="text-align:center;cursor:pointer">📷 拍照或選擇圖片<input type="file" accept="image/*" id="ansImg" class="hidden"></label>` : ''}
      ${prev ? `<img class="preview" src="${prev}" data-lb>` : ''}
      ${can || draft.text ? `<textarea id="ansText" rows="2" placeholder="補充說明（選填）" ${can ? '' : 'disabled'}>${esc(draft.text)}</textarea>` : ''}`;
  }
  if (can) h += `<button class="primary" id="submitBtn" style="width:100%;padding:13px;margin-top:12px;font-size:16px">${mine ? '更新答案' : q.lock ? '交卷' : '送出'}</button>`;
  if (can && !mine && q.lock) h += '<p class="small" style="text-align:center;color:var(--warn);margin-top:6px">⚠️ 交卷一次就不能改答案</p>';
  if (mine) h += `<p class="small muted" style="text-align:center;margin-top:8px">✓ 已於 ${fmtTime(mine.at) || '剛剛'} ${q.lock ? '交卷（不能修改）' : '送出'}${can ? '，結束前都可以修改' : ''}</p>`;
  else if (!live) h += '<p class="small muted" style="text-align:center">你沒有作答這一題</p>';
  h += '</div>';
  if (q.showResult && q.stats && (q.options || []).length) {
    h += `<div class="card"><h3>全班結果（${q.stats.total} 人）</h3>${barsHTML(optList(q), q.stats.counts, q.stats.total, q.correct, true)}</div>`;
  }
  $('#pane').innerHTML = h;
  $$('#pane .choice[data-i]').forEach(b => b.onclick = () => {
    if (!can) return;
    const i = Number(b.dataset.i);
    if (q.type === 'single') draft.choice = [i];
    else if (draft.choice.includes(i)) draft.choice = draft.choice.filter(x => x !== i);
    else {
      const L = q.limit, cap = L && (L.m === 'max' || L.m === 'eq') ? L.n : 99;
      if (draft.choice.length >= cap) return toast(`最多選 ${cap} 項`);
      draft.choice = [...draft.choice, i].sort((a, b) => a - b);
    }
    renderDetail();
  });
  const ta = $('#ansText'); if (ta) ta.oninput = () => draft.text = ta.value;
  const ot = $('#otherText'); if (ot) { ot.oninput = () => draft.text = ot.value; ot.onclick = e => e.stopPropagation(); }
  const fi = $('#ansImg'); if (fi) fi.onchange = async () => {
    const f = fi.files[0]; if (!f) return;
    try { draft.image = await resizeImage(f); renderDetail(); } catch (e) { toast(e.message); }
  };
  const idel = $('#ansImgDel'); if (idel) idel.onclick = e => { e.preventDefault(); draft.image = false; renderDetail(); };
  $$('#pane img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  const sb = $('#submitBtn'); if (sb) sb.onclick = () => submit(q, sb);
}

function initDraft(q, mine) {
  if (q.type === 'quiz' || q.type === 'survey') return { items: (q.items || []).map((it, i) => { const m = (mine && mine.items && mine.items[i]) || {}; return { choice: [...(m.choice || [])], text: m.text || '' }; }) };
  if (q.type === 'peer') { const r = {}; ((mine && mine.items) || []).forEach(x => r[x.g] = { s: [...x.s], c: x.c || '' }); return { group: mine ? mine.group : null, r }; }
  return { choice: mine ? [...(mine.choice || [])] : [], text: mine ? mine.text || '' : '', image: null };
}
const sameSet = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
function headCard(q, live) {
  return `<div class="card"><div class="row" style="gap:6px;margin-bottom:8px">${live ? '<span class="pill live">● 作答中</span>' : '<span class="pill closed">已結束</span>'}<span class="pill">${TYPE_LABEL[q.type]}</span></div>
    <h2 style="white-space:pre-wrap;font-size:20px">${esc(q.title)}</h2>${q.image ? `<img class="qimg" src="${q.image}" data-lb>` : ''}`;
}
// seeded shuffle so each student always sees the same (random) order
function seeded(str) { let h = 2166136261; for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return () => { h += 0x6D2B79F5; let t = h; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function order(n, on, seed) { const a = [...Array(n).keys()]; if (!on) return a; const r = seeded(seed); for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function submitBar(live, mine, label, locked) {
  let h = '';
  if (live && !locked) h += `<button class="primary" id="submitBtn" style="width:100%;padding:13px;margin-top:14px;font-size:16px">${mine ? '更新' : label}</button>`;
  if (mine) h += `<p class="small muted" style="text-align:center;margin-top:8px">✓ 已於 ${fmtTime(mine.at) || '剛剛'} 送出${live ? (locked ? '（已交卷，不能修改）' : '，結束前都可以修改') : ''}</p>`;
  else if (!live) h += '<p class="small muted" style="text-align:center">你沒有作答這一題</p>';
  return h;
}

// ----- 計分考卷 -----
function renderQuiz(q, live, mine) {
  const survey = q.type === 'survey';
  const items = q.items || [];
  const locked = !!(q.lock && mine);
  const edit = live && !locked;
  const max = items.reduce((t, it) => t + (Number(it.points) || 0), 0);
  const ic = !survey && q.showResult && q.itemsCorrect ? q.itemsCorrect.map(x => (x && x.c) || []) : null;
  const sc = survey && q.showResult && q.stats && q.stats.items ? q.stats.items.map(x => (x && x.c) || []) : null;
  let auto = 0, autoMax = 0;
  const hint = live ? (q.lock ? '。⚠️ 交卷一次就不能改答案，請檢查後再送出。' : `。全部寫完再按「${survey ? '送出' : '送出考卷'}」，結束前都可以修改。`) : '';
  let h = headCard(q, live) + `<p class="small muted">共 ${items.length} 題${survey ? (q.anon ? '，匿名填答' : '') : `，滿分 ${max} 分`}${hint}</p>`;
  const qOrder = order(items.length, q.shuffleQ, uid + q.id);
  qOrder.forEach((i, pos) => {
    const it = items[i];
    const my = draft.items[i] || { choice: [], text: '' };
    let mark = '';
    if (ic && it.type !== 'text') {
      autoMax += Number(it.points) || 0;
      const right = (mine && sameSet(((mine.items || [])[i] || {}).choice, ic[i]));
      if (right) auto += Number(it.points) || 0;
      mark = right ? `<span class="ok-tag">✓ +${it.points}</span>` : '<span class="bad-tag">✗ 0</span>';
    } else if (ic) mark = '<span class="muted">老師評分</span>';
    h += `<div class="qz-q"><div class="row small" style="gap:6px"><b>第 ${pos + 1} 題</b><span class="pill">${TYPE_LABEL[it.type]}</span>${survey ? '' : `<span class="muted">${it.points} 分</span>`}<div class="spacer"></div>${mark}</div>
      <div style="white-space:pre-wrap;margin:6px 0 4px;font-size:17px">${esc(it.title)}</div>`;
    if (it.type === 'text') h += `<textarea data-qt="${i}" rows="3" placeholder="輸入答案" ${edit ? '' : 'disabled'}>${esc(my.text)}</textarea>`;
    else {
      const oOrder = order(it.options.length, q.shuffleO, uid + q.id + ':' + i);
      h += oOrder.map((j, k) => {
        const o = it.options[j], on = my.choice.includes(j), ok = ic && ic[i].includes(j);
        return `<button class="choice ${on ? 'on' : ''} ${ok ? 'correct' : ''}" data-qi="${i}" data-j="${j}" ${edit ? '' : 'disabled'}><b>${LETTERS[k]}.</b> ${esc(o)} ${ok ? '<span style="color:var(--ok);float:right">✓</span>' : ''}</button>`;
      }).join('');
      if (it.type === 'multi' && edit) h += '<p class="small muted">可複選</p>';
      if (sc && sc[i]) { const tot = q.stats.total; h += `<div class="small muted" style="margin-top:6px">全班結果（${tot} 人）</div>` + barsHTML(it.options, sc[i], tot, [], false); }
    }
    h += '</div>';
  });
  h += submitBar(live, mine, survey ? '送出' : '送出考卷', locked) + '</div>';
  if (ic && !survey) {
    h += `<div class="card" style="text-align:center"><div class="small muted">選擇題得分</div><div class="big-score">${mine ? auto : 0}<span style="font-size:20px;color:var(--muted)"> / ${autoMax}</span></div>
      ${items.some(it => it.type === 'text') ? '<p class="small muted">問答題由老師評分，總成績以老師公布為準。</p>' : ''}
      ${q.stats ? `<p class="small muted">全班 ${q.stats.total} 人作答 · 平均 ${q.stats.avg} · 最高 ${q.stats.max}</p>` : ''}</div>`;
  }
  $('#pane').innerHTML = h;
  $$('#pane img.qimg[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  $$('#pane .choice[data-qi]').forEach(b => b.onclick = () => {
    const i = Number(b.dataset.qi), j = Number(b.dataset.j), it = items[i], my = draft.items[i];
    my.choice = it.type === 'single' ? [j] : (my.choice.includes(j) ? my.choice.filter(x => x !== j) : [...my.choice, j].sort());
    renderQuiz(q, live, mine);
  });
  $$('#pane textarea[data-qt]').forEach(t => t.oninput = () => draft.items[Number(t.dataset.qt)].text = t.value);
  const sb = $('#submitBtn'); if (sb) sb.onclick = () => submit(q, sb);
}

// ----- 同儕互評 -----
function renderPeer(q, live, mine) {
  const G = q.groups || [], K = (q.criteria || []).length;
  const cmax = k => Number(((q.scales || [])[k] || {}).max) || q.max || 5;
  const locked = !!(q.lock && mine);
  live = live && !locked;
  let rosterFixed = false;
  if (q.roster && course && course.groups) {
    const cg = course.groups.find(g => (g.members || []).includes(me.studentId));
    const idx = cg ? G.indexOf(cg.name) : -1;
    if (idx >= 0) { rosterFixed = true; if (draft.group == null) draft.group = idx; }
  }
  let h = headCard(q, live || locked);
  if (q.showResult && q.stats && q.stats.groups) h += peerResultCard(q, mine);
  if (live && draft.group == null) {
    h += G.length === 1
      ? `<h3 style="margin:10px 0 6px">你是「${esc(G[0])}」的成員嗎？</h3><p class="small muted">自己的組不能評分。</p>
         <button class="choice" data-grp="0">是，我是${esc(G[0])}的成員</button><button class="choice" data-grp="-1">不是，我要幫${esc(G[0])}評分</button></div>`
      : `<h3 style="margin:10px 0 6px">你是哪一組？</h3><p class="small muted">你不能評自己的組。</p>` +
        G.map((g, i) => `<button class="choice" data-grp="${i}">${esc(g)}</button>`).join('') +
        `<button class="choice" data-grp="-1" style="color:var(--muted)">我沒有分組</button></div>`;
    $('#pane').innerHTML = h;
    $$('#pane [data-grp]').forEach(b => b.onclick = () => { draft.group = Number(b.dataset.grp); renderPeer(q, live, mine); });
    return;
  }
  if (draft.group != null) h += `<p class="small" style="margin:6px 0 4px">你的組別：<b>${draft.group >= 0 ? esc(G[draft.group]) : '沒有分組'}</b> ${live && !rosterFixed ? '<a href="#" id="chgGrp" class="muted">（更改）</a>' : rosterFixed ? '<span class="small muted">（依分組名單）</span>' : ''}</p>`;
  // one group per screen (一次評分一組)
  const targets = G.map((g, i) => i).filter(i => i !== draft.group);
  const isDone = gi => { const r = draft.r[gi]; return !!(r && r.s.length === K && r.s.every(v => v)); };
  const sentDone = gi => !!(mine && (mine.items || []).some(x => x.g === gi));
  if (draft.pg == null || !targets.includes(draft.pg)) draft.pg = targets.find(i => !sentDone(i)) ?? targets[0];
  const gi = draft.pg, pos = targets.indexOf(gi);
  if (targets.length > 1) h += `<div class="peer-steps">${targets.map(i => `<button data-pg="${i}" class="${i === gi ? 'on' : ''}">${esc(G[i])}${sentDone(i) ? ' ✓' : isDone(i) ? ' •' : ''}</button>`).join('')}</div>`;
  h += `<p class="small muted">一次評一組：每個項目點一個分數${q.comment ? '，可以寫評語（匿名給該組）' : ''}。${q.lock ? ' ⚠️ 交卷一次就不能改，最後一組按「交卷」一次送出。' : ' 每組按「送出這組」就會存好。'}</p>`;
  if (gi == null) {
    h += `<div class="empty" style="padding:30px 10px"><div class="empty-ic">🙅</div><h3>這是你自己的組，不能評分</h3><p class="small muted">等其他組報告時再評分。</p></div></div>`;
    $('#pane').innerHTML = h;
    const cg2 = $('#chgGrp'); if (cg2) cg2.onclick = e => { e.preventDefault(); draft.group = null; draft.pg = null; renderPeer(q, live, mine); };
    return;
  }
  const r = draft.r[gi] || { s: Array(K).fill(0), c: '' };
  h += `<div class="qz-q peer-one"><div class="row"><b style="font-size:20px">${esc(G[gi])}</b><div class="spacer"></div><span class="small muted">第 ${pos + 1} / ${targets.length} 組</span>${sentDone(gi) ? ' <span class="ok-tag small">✓ 已送出</span>' : ''}</div>` +
    q.criteria.map((c, k) => { const sc = (q.scales || [])[k] || {}; return `<div class="crit-row"><span>${esc(c)} <span class="muted small">(1–${cmax(k)})</span></span><div class="score-btns">${Array.from({ length: cmax(k) }, (_, v) => `<button data-g="${gi}" data-k="${k}" data-v="${v + 1}" class="${r.s[k] === v + 1 ? 'on' : ''}" ${live ? '' : 'disabled'}>${v + 1}</button>`).join('')}</div>${sc.lo || sc.hi ? `<div class="scale-lab" style="max-width:${cmax(k) * 43}px"><span>${esc(sc.lo || '')}</span><span>${esc(sc.hi || '')}</span></div>` : ''}</div>`; }).join('') +
    (q.comment ? `<textarea data-pc="${gi}" rows="2" placeholder="給${esc(G[gi])}的評語（選填）" ${live ? '' : 'disabled'}>${esc(r.c)}</textarea>` : '') + '</div>';
  const last = pos === targets.length - 1;
  if (live) {
    h += `<div class="row" style="margin-top:12px;gap:8px">${pos > 0 ? '<button id="pgPrev">← 上一組</button>' : ''}<div class="spacer"></div>` +
      (q.lock ? (last ? '<button class="primary" id="submitBtn" style="padding:12px 26px">交卷</button>' : '<button class="primary" id="pgNext" style="padding:12px 22px">下一組 →</button>')
        : `<button class="primary" id="pgSave" style="padding:12px 22px">送出這組${last ? '' : '，下一組 →'}</button>`) + '</div>';
  }
  if (mine) h += `<p class="small muted" style="text-align:center;margin-top:8px">✓ 已評 ${(mine.items || []).length} 組（${fmtTime(mine.at) || '剛剛'}）${live ? (locked ? '，已交卷' : '，結束前都可以修改') : ''}</p>`;
  else if (!live) h += '<p class="small muted" style="text-align:center">你沒有作答這一題</p>';
  h += '</div>';
  $('#pane').innerHTML = h;
  const ensure = g => (draft.r[g] = draft.r[g] || { s: Array(K).fill(0), c: '' });
  $$('#pane .score-btns button').forEach(b => b.onclick = () => { ensure(Number(b.dataset.g)).s[Number(b.dataset.k)] = Number(b.dataset.v); renderPeer(q, live, mine); });
  $$('#pane textarea[data-pc]').forEach(t => t.oninput = () => ensure(Number(t.dataset.pc)).c = t.value);
  $$('#pane [data-pg]').forEach(b => b.onclick = () => { draft.pg = Number(b.dataset.pg); renderPeer(q, live, mine); });
  const cg = $('#chgGrp'); if (cg) cg.onclick = e => { e.preventDefault(); draft.group = null; draft.pg = null; renderPeer(q, live, mine); };
  const go = d => { draft.pg = targets[pos + d]; renderPeer(q, live, mine); window.scrollTo(0, 0); };
  if ($('#pgPrev')) $('#pgPrev').onclick = () => go(-1);
  if ($('#pgNext')) $('#pgNext').onclick = () => { if (!isDone(gi)) return toast('這組每個項目都要給分'); go(1); };
  if ($('#pgSave')) $('#pgSave').onclick = async () => {
    if (!isDone(gi)) return toast('這組每個項目都要給分');
    const ok = await savePeer(q, $('#pgSave')); if (!ok) return;
    toast(`已送出 ${G[gi]} ✓`);
    const next = targets.slice(pos + 1).find(i => !isDone(i)) ?? targets.find(i => !isDone(i));
    if (next != null) { draft.pg = next; window.scrollTo(0, 0); }
    renderPeer(q, live, MYANS[q.id] || mine);
  };
  const sb = $('#submitBtn'); if (sb) sb.onclick = () => submit(q, sb);
}
// save peer ratings without leaving the page (used for 一次評一組)
async function savePeer(q, btn) {
  const prev = MYANS[q.id], K = q.criteria.length;
  const a = { questionId: q.id, uid, studentId: me.studentId, name: me.name, choice: [], text: '', image: null, at: serverTimestamp(), edits: prev ? (prev.edits || 0) + 1 : 0 };
  a.group = draft.group == null ? -1 : draft.group;
  a.items = Object.entries(draft.r).map(([g, v]) => ({ g: Number(g), s: v.s, c: (v.c || '').trim().slice(0, 500) }))
    .filter(x => x.g !== a.group && x.s.length === K && x.s.every(v => v));
  btn.disabled = true;
  try { await setDoc(doc(db, 'courses', courseId, 'answers', q.id + '_' + uid), a); return true; }
  catch (e) { console.error(e); toast(e.code === 'permission-denied' ? '這題已經關閉作答' : '送出失敗，請再試一次'); btn.disabled = false; return false; }
}
function peerResultCard(q, mine) {
  const st = q.stats.groups, K = q.criteria.length, g = mine ? mine.group : -1;
  if (g >= 0 && st[g]) {
    const x = st[g];
    return `<div class="card" style="background:#eef6fd"><h3>${esc(q.groups[g])} 的結果</h3>
      ${x.n ? `<div class="row" style="gap:24px;margin:8px 0"><div class="stat"><span class="small muted">平均總分</span><span class="big-score">${x.total}</span></div><div class="stat"><span class="small muted">名次</span><span class="big-score">${x.rank}</span></div><div class="stat"><span class="small muted">評分人數</span><span class="big-score" style="color:var(--muted)">${x.n}</span></div></div>
      ${q.criteria.map((c, k) => barsHTML([c + `（滿分 ${Number(((q.scales || [])[k] || {}).max) || q.max}）`], [x.avg[k]], Number(((q.scales || [])[k] || {}).max) || q.max, [], false)).join('').replace(/（\d+%）/g, '').replace(/<b>[A-J]\.<\/b> /g, '')}
      <p class="small muted">平均總分滿分 ${q.criteria.reduce((t, _, k) => t + (Number(((q.scales || [])[k] || {}).max) || q.max), 0)}。</p>
      ${(x.comments || []).length ? '<h3 style="margin-top:10px">同學評語（匿名）</h3>' + x.comments.map(c => `<div class="small" style="margin:4px 0">・${esc(c)}</div>`).join('') : ''}` : '<p class="muted">還沒有人評你的組。</p>'}</div>`;
  }
  const rows = q.groups.map((name, i) => ({ name, ...st[i] })).filter(x => x.n).sort((a, b) => a.rank - b.rank);
  return `<div class="card" style="background:#eef6fd"><h3>各組結果</h3><table class="rank-table"><tr><th>組別</th><th>平均總分</th><th>名次</th></tr>${rows.map(x => `<tr><td>${esc(x.name)}</td><td>${x.total}</td><td>${x.rank}</td></tr>`).join('')}</table></div>`;
}

async function submit(q, sb) {
  const prev = MYANS[q.id];
  const a = { questionId: q.id, uid, studentId: me.studentId, name: me.name, choice: [], text: '', image: null, at: serverTimestamp(), edits: prev ? (prev.edits || 0) + 1 : 0 };
  if (q.type === 'quiz' || q.type === 'survey') {
    a.items = draft.items.map((x, i) => (q.items[i].type === 'text' ? { choice: [], text: (x.text || '').trim().slice(0, 3000) } : { choice: x.choice, text: '' }));
    const empty = a.items.filter((x, i) => q.items[i].type === 'text' ? !x.text : !x.choice.length).length;
    if (empty === a.items.length) return toast('請先作答');
    if (empty && !q.lock && !confirm(`還有 ${empty} 題沒寫，確定要送出嗎？（結束前還可以修改）`)) return;
    if (q.lock && !confirm(`${empty ? `還有 ${empty} 題沒寫。` : ''}交卷後就不能修改，確定交卷？`)) return;
  } else if (q.type === 'peer') {
    const K = q.criteria.length;
    a.group = draft.group == null ? -1 : draft.group;
    a.items = Object.entries(draft.r).map(([g, v]) => ({ g: Number(g), s: v.s, c: (v.c || '').trim().slice(0, 500) }))
      .filter(x => x.g !== a.group && x.s.length === K && x.s.every(v => v));
    const partial = Object.entries(draft.r).filter(([g, v]) => Number(g) !== a.group && v.s.some(x => x) && !v.s.every(x => x)).length;
    if (!a.items.length) return toast('請至少完整評一組（每個項目都要給分）');
    if (partial && !confirm(`有 ${partial} 組還沒評完，未評完的組不會送出。確定送出？`)) return;
    if (q.lock && !confirm('交卷後就不能修改，確定送出？')) return;
  } else if (q.type === 'single' || q.type === 'multi') {
    const K = q.options.length;
    a.choice = draft.choice.filter(i => i >= 0 && (i < K || (q.other && i === K)));
    if (!a.choice.length) return toast('請選擇答案');
    const L = q.type === 'multi' && q.limit;
    if (L && L.m === 'min' && a.choice.length < L.n) return toast(`至少要選 ${L.n} 項`);
    if (L && L.m === 'eq' && a.choice.length !== L.n) return toast(`要剛好選 ${L.n} 項`);
    if (a.choice.includes(K)) { a.text = draft.text.trim().slice(0, 300); if (!a.text) return toast('請填寫「其他」的內容'); }
    if (q.lock && !confirm('交卷後就不能修改，確定交卷？')) return;
  } else if (q.type === 'text') {
    a.text = draft.text.trim().slice(0, 5000);
    if ((q.photo || 'no') !== 'no') {
      a.image = draft.image === false ? null : draft.image || (prev && prev.image) || null;
      if (q.photo === 'must' && !a.image) return toast('請上傳圖片');
      if (!a.text && !a.image) return toast('請輸入答案或上傳圖片');
    } else if (!a.text) return toast('請輸入答案');
    if (q.lock && !confirm('交卷後就不能修改，確定交卷？')) return;
  } else {
    a.text = draft.text.trim().slice(0, 2000);
    a.image = draft.image || (prev && prev.image) || null;
    if (!a.image) return toast('請上傳照片');
  }
  sb.disabled = true; sb.textContent = '送出中…';
  try {
    await setDoc(doc(db, 'courses', courseId, 'answers', q.id + '_' + uid), a);
    draft.image = null; toast('已送出 ✓');
    openQ = null; render();
  } catch (e) {
    console.error(e);
    toast(e.code === 'permission-denied' ? '這題已經關閉作答' : '送出失敗，請再試一次');
    sb.disabled = false; sb.textContent = '送出';
  }
}

// ----- b. 點名簽到 -----
function distM(a, b, c, d) { // meters between two lat/lng points
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(c - a), dLng = r(d - b);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(s)));
}
function renderRc() {
  const open = RCS.filter(r => r.status === 'open');
  if (!open.length) { $('#pane').innerHTML = emptyState('目前未開放簽到', '同學說有點名中嗎？按重整鍵試試', '🔒'); return; }
  $('#pane').innerHTML = open.map(r => {
    const mine = MYCHK[r.id], gps = r.mode === 'gps';
    return `<div class="card" style="text-align:center">
      <div class="row" style="justify-content:center;gap:6px"><span class="pill live">● 點名中</span><span class="small muted">${esc(r.title)}</span></div>
      ${mine ? `<div style="font-size:54px;color:var(--ok);margin:10px 0 0">✓</div><h2>已簽到</h2><p class="muted small">${fmtTime(mine.at) || '剛剛'}${mine.dist != null ? ` · 距離老師約 ${mine.dist} 公尺` : ''}</p>`
        : gps ? `<p style="margin:14px 0 8px">📍 <b>GPS 簽到</b>：請允許手機取得位置，需在老師 ${r.radius || 100} 公尺內</p>
           <button class="primary" data-gps="${r.id}" style="width:100%;margin-top:8px;padding:13px;font-size:17px">📍 取得位置並簽到</button>`
        : `<p style="margin:14px 0 8px">請輸入老師投影的 <b>4 位數簽到碼</b></p>
           <input class="rc-input" id="rcCode-${r.id}" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="····">
           <button class="primary" data-sign="${r.id}" style="width:100%;margin-top:12px;padding:13px;font-size:17px">簽到</button>`}
    </div>`;
  }).join('');
  const checkin = async (rid, extra, b, label) => {
    b.disabled = true; b.textContent = '簽到中…';
    try {
      await setDoc(doc(db, 'courses', courseId, 'checkins', rid + '_' + uid), { rid, uid, studentId: me.studentId, name: me.name, at: serverTimestamp(), ...extra });
      if (navigator.vibrate) navigator.vibrate(60); toast('簽到成功 ✓');
    } catch (e) {
      console.error(e); toast(e.code === 'permission-denied' ? (extra.code ? '簽到碼錯誤，或點名已結束' : '點名已結束') : '簽到失敗，請再試一次');
      b.disabled = false; b.textContent = label;
    }
  };
  $$('#pane [data-sign]').forEach(b => {
    const rid = b.dataset.sign, inp = $('#rcCode-' + rid);
    inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 4); };
    inp.onkeydown = e => { if (e.key === 'Enter') b.click(); };
    b.onclick = () => { const code = inp.value.trim(); if (code.length !== 4) return toast('請輸入 4 位數簽到碼'); checkin(rid, { code }, b, '簽到'); };
  });
  $$('#pane [data-gps]').forEach(b => b.onclick = () => {
    const r = RCS.find(x => x.id === b.dataset.gps);
    if (!navigator.geolocation) return toast('這支手機不支援定位');
    b.disabled = true; b.textContent = '取得位置中…';
    navigator.geolocation.getCurrentPosition(p => {
      const { latitude: lat, longitude: lng, accuracy } = p.coords;
      const dist = distM(r.lat, r.lng, lat, lng), radius = r.radius || 100;
      if (dist > radius + Math.min(accuracy || 0, 100)) { b.disabled = false; b.textContent = '📍 再試一次'; return toast(`你離老師約 ${dist} 公尺，超過 ${radius} 公尺範圍`); }
      checkin(r.id, { lat, lng, acc: Math.round(accuracy || 0), dist }, b, '📍 取得位置並簽到');
    }, err => { b.disabled = false; b.textContent = '📍 取得位置並簽到'; toast(err.code === 1 ? '請允許瀏覽器使用位置（設定 → 位置）' : '無法取得位置，請到窗邊或戶外再試'); },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}

// ----- d. 回饋討論 (students can start a topic with ＋) -----
let WALL = { walls: [], posts: [], likes: [], cmts: [] }, wallUI = { open: new Set(), form: null }, discTab = 'disc', wallTimer;
function renderDisc() {
  if (discTab === 'wall' && !newTopic && !openTop) {
    const a = document.activeElement; if (a && a.closest && a.closest('#pane') && /INPUT|TEXTAREA/.test(a.tagName)) { clearTimeout(wallTimer); wallTimer = setTimeout(render, 1500); return; }
    $('#pane').innerHTML = subTabs('wall', ['disc', '討論區'], ['wall', '作品牆']) + '<div id="wallS"></div>';
    renderWall($('#wallS'), { cid: courseId, me: { uid, studentId: me.studentId, name: me.name }, teacher: false, ...WALL, ui: wallUI, refresh: render });
    $$('#pane [data-st]').forEach(b => b.onclick = () => { discTab = b.dataset.st; render(); });
    return;
  }
  const on = course && course.discussOn !== false;
  if (newTopic) {
    $('#pane').innerHTML = `<div class="card"><h3>＋ 發起討論</h3>
      <label>標題</label><input id="ntTitle" maxlength="200" placeholder="想問什麼、想分享什麼？">
      <label>內容（選填）</label><textarea id="ntBody" rows="5"></textarea>
      <button class="primary" id="ntSend" style="width:100%;margin-top:12px;padding:12px">發布</button>
      <p class="small muted" style="margin-top:8px">全班和老師都看得到你的名字和內容。</p></div>`;
    $('#ntSend').onclick = async () => {
      const title = $('#ntTitle').value.trim(); if (!title) return toast('請輸入標題');
      $('#ntSend').disabled = true;
      try {
        await setDoc(doc(collection(db, 'courses', courseId, 'topics')), { title: title.slice(0, 200), body: $('#ntBody').value.slice(0, 5000), open: true, at: serverTimestamp(), uid, studentId: me.studentId, name: me.name });
        toast('已發布 ✓'); newTopic = false; render();
      } catch (e) { console.error(e); toast(e.code === 'permission-denied' ? '討論區目前關閉' : '發布失敗，請再試一次'); $('#ntSend').disabled = false; }
    };
    return;
  }
  if (!openTop) {
    $('#pane').innerHTML = subTabs('disc', ['disc', '討論區'], ['wall', '作品牆']) + (on ? '<button class="primary fab-plus" id="ntBtn" title="發起討論">＋</button>' : '') +
      (TOPS.length ? TOPS.map(t => {
        const n = POSTS.filter(p => p.tid === t.id).length, mine = POSTS.some(p => p.tid === t.id && p.uid === uid);
        return `<div class="topic-card" data-top="${t.id}"><div class="row small muted" style="gap:6px"><span>${esc(t.name || course.teacherName || '老師')}</span>· ${ymd(t.at)}<div class="spacer"></div>${mine ? '<span class="chip done">已回覆</span>' : ''}${n} 則回覆</div><div style="font-weight:600;font-size:16px;margin-top:4px">${esc(t.title)}</div></div>`;
      }).join('') : (on ? emptyState('目前沒有討論', '你可以在這與其他人進行討論，按右下角 ＋ 發起', '💬') : emptyState('回饋功能關閉中', '老師開啟後才能使用回饋功能', '🔒')).replace(/<button class="fab"[^>]*>↻<\/button>/, ''));
    const nb = $('#ntBtn'); if (nb) nb.onclick = () => { newTopic = true; render(); };
    $$('#pane [data-top]').forEach(el => el.onclick = () => { openTop = el.dataset.top; render(); window.scrollTo(0, 0); });
    $$('#pane [data-st]').forEach(b => b.onclick = () => { discTab = b.dataset.st; render(); });
    return;
  }
  const t = TOPS.find(x => x.id === openTop); if (!t) { openTop = null; return renderDisc(); }
  const ps = POSTS.filter(p => p.tid === t.id), canReply = on && t.open !== false;
  $('#pane').innerHTML = `<div class="card"><div class="row small muted"><span>${esc(t.name || course.teacherName || '老師')} · ${fmtTime(t.at)}</span><div class="spacer"></div>${t.uid === uid ? '<button class="ghost small muted" id="tDel">刪除主題</button>' : ''}</div>
      <h2 style="font-size:19px;margin-top:4px">${esc(t.title)}</h2>${t.body ? `<div style="white-space:pre-wrap;margin-top:8px">${esc(t.body)}</div>` : ''}</div>
    <div class="card"><div class="small muted">${ps.length} 則回覆</div>
    ${ps.map(p => `<div class="post ${p.teacher ? 'teacher' : ''}"><div class="row who"><span><b>${esc(p.name)}</b> · ${fmtTime(p.at) || '剛剛'}</span><div class="spacer"></div>${p.uid === uid ? `<button class="ghost small muted" data-pdel="${p.id}">刪除</button>` : ''}</div><div class="txt">${esc(p.text)}</div></div>`).join('') || '<p class="muted small" style="margin-top:8px">還沒有人回覆，搶頭香！</p>'}</div>
    ${canReply ? `<div class="card"><textarea id="pText" rows="3" placeholder="寫下你的想法…"></textarea><button class="primary" id="pSend" style="width:100%;margin-top:8px;padding:11px">送出回覆</button></div>` : '<p class="small muted" style="text-align:center">這個討論已關閉回覆</p>'}`;
  $$('#pane [data-pdel]').forEach(b => b.onclick = () => { if (confirm('刪除你的回覆？')) deleteDoc(doc(db, 'courses', courseId, 'posts', b.dataset.pdel)).catch(e => { console.error(e); toast('刪除失敗'); }); });
  const td = $('#tDel'); if (td) td.onclick = () => { if (confirm('刪除這個討論主題？')) deleteDoc(doc(db, 'courses', courseId, 'topics', t.id)).then(() => { openTop = null; render(); }).catch(e => { console.error(e); toast('刪除失敗'); }); };
  const send = $('#pSend'); if (send) send.onclick = async () => {
    const text = $('#pText').value.trim(); if (!text) return toast('請輸入內容');
    send.disabled = true;
    try {
      await setDoc(doc(collection(db, 'courses', courseId, 'posts')), { tid: t.id, uid, studentId: me.studentId, name: me.name, text: text.slice(0, 2000), at: serverTimestamp() });
      toast('已送出 ✓'); render();
    } catch (e) { console.error(e); toast(e.code === 'permission-denied' ? '討論區目前關閉回覆' : '送出失敗，請再試一次'); send.disabled = false; }
  };
}

// ----- e. 課堂資訊: 公告 + 課程相關 -----
function renderInfo() {
  const unread = ANN.some(a => !READ.has(a.id));
  let h = subTabs(infoTab, ['ann', '公告'], ['course', '課程相關'], false).replace('>公告<', `>公告${unread ? '<span class="dot"></span>' : ''}<`);
  if (infoTab === 'ann') {
    const teacher = esc(course.teacherName || '老師');
    h += ANN.length ? ANN.map(a => `<div class="card ann-card">
        <div class="row" style="gap:10px"><span class="avatar">👤</span><div><b>${teacher}</b><div class="small muted">${ymd(a.at)}</div></div><div class="spacer"></div>${READ.has(a.id) ? '' : '<span class="new-tag">NEW</span>'}</div>
        <div style="font-weight:600;margin-top:10px">${esc(a.title)}</div>
        <div class="ann-body">${linkify(a.body)}</div></div>`).join('') : emptyState('目前沒有公告', '老師發布公告後會出現在這裡', '📢').replace(/<button class="fab"[^>]*>↻<\/button>/, '');
    $('#pane').innerHTML = h;
    // opening the 公告 tab counts as reading them
    ANN.filter(a => !READ.has(a.id)).forEach(a => setDoc(doc(db, 'courses', courseId, 'reads', a.id + '_' + uid), { aid: a.id, uid, at: serverTimestamp() }).catch(e => console.error(e)));
  } else {
    const s = myStats(), grp = ((course.groups || []).find(g => (g.members || []).includes(me.studentId)) || {}).name;
    const rank = (r) => r ? `${r}/${PUB.n}` : '—';
    h += `<div class="card info-list">
        <div><span>課程名稱</span><b>${esc(course.name || '')}</b></div>
        <div><span>學期</span><b>${esc(course.semester || '—')}</b></div>
        <div><span>課程代碼</span><b style="letter-spacing:2px">${esc((myCourses.find(c => c.id === courseId) || {}).code || '')}</b></div>
        <div><span>教師</span><b>${esc(course.teacherName || '—')}</b></div>
        <div><span>助教</span><b>${esc(course.ta || '未設置')}</b></div>
        <div><span>修課人數</span><b>${course.studentCount ?? '—'}</b></div>
        ${grp ? `<div><span>我的組別</span><b>${esc(grp)}</b></div>` : ''}
      </div>
      <h3 class="sec">答題表現</h3>
      <div class="card stat-grid">
        <div><span>題目回答率</span><b>${s.opened ? Math.round(s.answered * 100 / s.opened) + '%' : '-%'}</b></div>
        <div><span>回答題數</span><b>${s.answered}/${s.opened}</b></div>
        <div><span>全班排名</span><b>${PUB ? rank(PUB.rankAnswer) : '—'}</b></div>
        <div><span>題目正確率</span><b>${s.graded ? Math.round(s.correct * 100 / s.graded) + '%' : '-%'}</b></div>
        <div><span>正確題數</span><b>${s.graded ? `${s.correct}/${s.graded}` : '-/-'}</b></div>
        <div><span>全班排名</span><b>${PUB && s.graded ? rank(PUB.rankCorrect) : '—'}</b></div>
      </div>
      <h3 class="sec">出席表現</h3>
      <div class="card stat-grid">
        <div><span>準時</span><b>${s.ontime}</b></div>
        <div><span>遲到</span><b>${s.late}</b></div>
        <div><span>出席率</span><b>${s.total ? Math.round((s.ontime + s.late) * 100 / s.total) + '%' : '-%'}</b></div>
        <div><span>未到</span><b>${s.absent}</b></div>
        <div><span>請假</span><b>${s.leave}</b></div>
        <div><span>全班排名</span><b>${PUB ? rank(PUB.rankAttend) : '—'}</b></div>
      </div>
      <p class="small muted" style="text-align:center">${PUB ? `全班排名更新於 ${fmtTime(PUB.at)}` : '全班排名會在老師更新統計後顯示'}</p>`;
    $('#pane').innerHTML = h;
  }
  $$('#pane [data-st]').forEach(b => b.onclick = () => { infoTab = b.dataset.st; render(); });
}
function linkify(t) {
  return esc(t || '').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}
// my own numbers (ranks come from the teacher's published stats)
function myStats() {
  const opened = QS.length, answered = QS.filter(q => MYANS[q.id]).length;
  const gradable = QS.filter(q => (q.type === 'single' || q.type === 'multi') && q.showResult && (q.correct || []).length);
  const correct = gradable.filter(q => MYANS[q.id] && sameSet(MYANS[q.id].choice, q.correct)).length;
  const past = RCS.filter(r => r.status !== 'open');
  const st = past.map(myRcStatus);
  return { opened, answered, graded: gradable.length, correct, total: past.length,
    ontime: st.filter(x => x === '準時').length, late: st.filter(x => x === '遲到').length, absent: st.filter(x => x === '未到').length, leave: st.filter(x => x === '請假').length };
}
