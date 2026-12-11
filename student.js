import { fb, auth, db, configured, $, $$, esc, toast, fmtTime, toDate, resizeImage, lightbox, barsHTML, notConfiguredHTML, TYPE_LABEL, LETTERS } from './common.js';
const { doc, collection, getDoc, getDocs, setDoc, onSnapshot, query, where, serverTimestamp } = fb;

if (!configured) { document.body.innerHTML = notConfiguredHTML(); throw new Error('not configured'); }

// ---------- local state (kept on this phone) ----------
const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
// migrate from the first version
const old = LS.get('yuvio_me', null);
let me = LS.get('yuvio_profile', old && old.studentId ? { studentId: old.studentId, name: old.name } : null); // {studentId, name}
let myCourses = LS.get('yuvio_courses', old && old.code ? [{ code: old.code }] : []);             // [{code, id, name, semester}]
const saveCourses = () => LS.set('yuvio_courses', myCourses);

const urlCode = (new URLSearchParams(location.search).get('c') || '').toUpperCase();
let uid = null, courseId = null, course = null;
let LIVE = [], MYANS = {}, ANN = [], READ = new Set(), HIST = null, openQ = null, pane = 'list';
let RCS = [], MYCHK = {};
let draft = { choice: [], text: '', image: null }, draftFor = null;
let unsub = [], unsubQ = [], unsubHome = [];

function show(v) {
  ['vProfile', 'vHome', 'vMain', 'vMe'].forEach(x => $('#' + x).classList.toggle('hidden', x !== v));
  $('#backBtn').classList.toggle('hidden', v !== 'vMain' && v !== 'vMe');
  if (v === 'vMe') $('#backBtn').dataset.mode = 'home';
  $('#bnav').classList.toggle('hidden', v !== 'vMain');
  if (v !== 'vMain') $('#cTitle').textContent = '';
}
function stopCourse() { [...unsub, ...Object.values(ansUnsub)].forEach(f => f()); unsub = []; ansUnsub = {}; courseId = null; }
let ansUnsub = {};
function stopHome() { unsubHome.forEach(f => f()); unsubHome = []; }

// ---------- start ----------
fb.onAuthStateChanged(auth, u => {
  if (!u) { fb.signInAnonymously(auth).catch(e => { show('vProfile'); $('#pErr').textContent = '無法連線：' + e.code; }); return; }
  uid = u.uid; $('#dot').classList.add('on');
  if (!me) return showProfile(true);
  $('#who').textContent = me.name;
  if (urlCode) { history.replaceState(null, '', location.pathname); joinCourse(urlCode); }
  else showHome();
});

// ---------- profile ----------
function showProfile(first) {
  stopCourse(); stopHome(); show('vProfile');
  $('#pTitle').textContent = first ? '歡迎使用 YUVIO' : '我的資料';
  $('#pHint').textContent = first ? '第一次使用請輸入學號與姓名（之後不用再輸入）。' : '修改後，下次進入課程時會更新。';
  $('#pSid').value = me ? me.studentId : ''; $('#pName').value = me ? me.name : '';
  $('#pCodeBox').classList.toggle('hidden', !first);
  $('#pCode').value = urlCode;
  $('#pCancel').classList.toggle('hidden', first);
  $('#pBtn').textContent = first ? '開始' : '儲存';
  $('#pErr').textContent = '';
  (me ? $('#pName') : $('#pSid')).focus();
}
$('#pBtn').onclick = () => {
  const studentId = $('#pSid').value.trim().slice(0, 30), name = $('#pName').value.trim().slice(0, 40);
  if (!studentId || !name) { $('#pErr').textContent = '請輸入學號與姓名'; return; }
  const first = !me;
  me = { studentId, name }; LS.set('yuvio_profile', me); $('#who').textContent = name;
  const code = first ? $('#pCode').value.trim().toUpperCase() : '';
  if (code) { history.replaceState(null, '', location.pathname); joinCourse(code); } else if (first) showHome(); else { toast('已更新，下次進入課程時生效'); showMe(); }
};
$('#pCancel').onclick = showMe;

// ---------- 我的 (profile + logout) ----------
function showMe() {
  stopCourse(); stopHome(); show('vMe');
  $('#meAv').textContent = (me.name || '?').slice(-2);
  $('#meName').textContent = me.name; $('#meName2').textContent = me.name;
  $('#meSid').textContent = '學號 ' + me.studentId; $('#meSid2').textContent = me.studentId;
  $('#meN').textContent = myCourses.length;
}
$('#meBtn').onclick = showMe;
$('#rowName').onclick = () => showProfile(false);
$('#rowSid').onclick = () => showProfile(false);
$('#rowCourses').onclick = showHome;
$('#logoutBtn').onclick = async () => {
  if (!confirm('確定要登出？這支手機會清除你的學號、姓名和課程列表。')) return;
  ['yuvio_profile', 'yuvio_courses', 'yuvio_me'].forEach(k => localStorage.removeItem(k));
  me = null; myCourses = [];
  $('#who').textContent = '';
  await fb.signOut(auth);   // a fresh guest identity is created automatically
};

// ---------- home: my courses ----------
const liveState = {}; // courseId -> { live:boolean }
function showHome() {
  stopCourse(); stopHome(); show('vHome');
  $('#hErr').textContent = '';
  $('#joinCard').classList.toggle('hidden', myCourses.length > 0);
  renderHome();
  for (const c of myCourses) {
    if (!c.id) continue;
    unsubHome.push(onSnapshot(doc(db, 'courses', c.id), d => {
      if (!d.exists()) { liveState[c.id] = { gone: true }; return renderHome(); }
      const data = d.data(); c.name = data.name; c.semester = data.semester; saveCourses(); renderHome();
    }, () => {}));
    unsubHome.push(onSnapshot(query(collection(db, 'courses', c.id, 'rollcalls'), where('status', '==', 'open')),
      q => { liveState[c.id] = { ...(liveState[c.id] || {}), rc: q.docs.length }; renderHome(); }, () => {}));
    unsubHome.push(onSnapshot(query(collection(db, 'courses', c.id, 'questions'), where('status', '==', 'live')),
      q => { liveState[c.id] = { ...(liveState[c.id] || {}), live: q.docs.length }; renderHome(); }, () => {}));
    unsubHome.push(onSnapshot(collection(db, 'courses', c.id, 'announcements'), s => { annIds[c.id] = s.docs.map(d => d.id); renderHome(); }, () => {}));
    unsubHome.push(onSnapshot(query(collection(db, 'courses', c.id, 'reads'), where('uid', '==', uid)), s => { readIds[c.id] = new Set(s.docs.map(d => d.data().aid)); renderHome(); }, () => {}));
  }
}
const annIds = {}, readIds = {};
function unreadOf(cid) { const r = readIds[cid] || new Set(); return (annIds[cid] || []).filter(a => !r.has(a)).length; }
function renderHome() {
  if (!myCourses.length) { $('#courseList').innerHTML = '<div class="card muted" style="text-align:center">還沒有課程，按右上角 ＋ 加入</div>'; return; }
  const groups = {};
  myCourses.forEach(c => (groups[c.semester || '其他'] = groups[c.semester || '其他'] || []).push(c));
  const sems = Object.keys(groups).sort((a, b) => b.localeCompare(a, 'zh-Hant', { numeric: true }));
  $('#courseList').innerHTML = sems.map(sem => `
    <div class="sem-head"><span>學期 ${esc(sem)}</span><span class="muted small">${groups[sem].length} 堂課程</span></div>
    <div class="sem-list">` + groups[sem].map(c => {
      const st = liveState[c.id] || {}, un = unreadOf(c.id);
      return `<div class="sc-item course-card" data-code="${esc(c.code)}">
        <div class="row"><b class="sc-name">${esc(c.name || c.code)}</b><div class="spacer"></div><button class="ghost small muted" data-rm="${esc(c.code)}" title="從列表移除">✕</button></div>
        <div class="row small" style="margin-top:4px"><span class="muted">${esc(sem)} · 代碼 ${esc(c.code)}</span><div class="spacer"></div>
          ${st.gone ? '<span class="muted">課程已關閉</span>' : ''}
          ${st.rc ? '<span class="sc-live">● 點名中</span>' : ''}
          ${st.live ? `<span class="sc-live">● ${st.live} 題作答中</span>` : ''}
          ${un ? `<span class="sc-notice">● ${un} 則通知</span>` : ''}</div>
      </div>`;
    }).join('') + '</div>').join('');
  $$('#courseList .course-card').forEach(el => el.onclick = e => {
    if (e.target.closest('[data-rm]')) return;
    joinCourse(el.dataset.code);
  });
  $$('#courseList [data-rm]').forEach(b => b.onclick = () => {
    const c = myCourses.find(x => x.code === b.dataset.rm);
    if (!confirm(`從列表移除「${c.name || c.code}」？（之後可再輸入代碼加入）`)) return;
    myCourses = myCourses.filter(x => x.code !== b.dataset.rm); saveCourses(); showHome();
  });
}
$('#plusBtn').onclick = () => { $('#joinCard').classList.remove('hidden'); $('#hCode').focus(); };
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
    if (!p || p.studentId !== me.studentId || p.name !== me.name || !p.lastSeen || Date.now() - toDate(p.lastSeen) > 6 * 3600e3) {
      await setDoc(sref, { studentId: me.studentId, name: me.name, joinedAt: p ? p.joinedAt : serverTimestamp(), lastSeen: serverTimestamp() });
    }
    const cs = await getDoc(doc(db, 'courses', cid));
    const data = cs.data() || {};
    const entry = { code, id: cid, name: data.name, semester: data.semester };
    myCourses = [entry, ...myCourses.filter(x => x.code !== code)]; saveCourses();
    openCourse(cid, data);
  } catch (e) {
    console.error(e);
    const msg = e.code === 'permission-denied' ? '無法加入，請再試一次' : (e.message || String(e));
    if (!$('#vHome').classList.contains('hidden') || !me) { $('#hErr').textContent = msg; }
    else { toast(msg); }
    if ($('#vHome').classList.contains('hidden')) { showHome(); $('#joinCard').classList.remove('hidden'); $('#hCode').value = code; $('#hErr').textContent = msg; }
  }
}
function openCourse(cid, data) {
  stopHome(); stopCourse();
  courseId = cid; course = data; pane = 'list'; openQ = null; LIVE = []; MYANS = {}; ANN = []; READ = new Set(); HIST = null; RCS = []; MYCHK = {};
  show('vMain');
  $('#cTitle').textContent = data.name || '';
  let firstLoad = true;
  unsub.push(onSnapshot(doc(db, 'courses', cid), d => { course = d.data() || {}; $('#cTitle').textContent = course.name || ''; }, e => console.error(e)));
  unsub.push(onSnapshot(query(collection(db, 'courses', cid, 'questions'), where('status', '==', 'live')), s => {
    const before = new Set(LIVE.map(q => q.id));
    LIVE = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.openedAt) || Date.now()) - (toDate(a.openedAt) || Date.now()));
    const fresh = LIVE.filter(q => !before.has(q.id));
    if (!firstLoad && fresh.length) { if (navigator.vibrate) navigator.vibrate(120); toast('老師出了新題目：' + fresh[0].title.slice(0, 20)); }
    firstLoad = false;
    // watch my answer for each open question
    const ids = new Set(LIVE.map(q => q.id));
    for (const qid of Object.keys(ansUnsub)) if (!ids.has(qid)) { ansUnsub[qid](); delete ansUnsub[qid]; }
    for (const q of LIVE) if (!ansUnsub[q.id]) {
      ansUnsub[q.id] = onSnapshot(doc(db, 'courses', cid, 'answers', q.id + '_' + uid), d => { MYANS[q.id] = d.exists() ? d.data() : null; render(); }, e => console.error(e));
    }
    if (openQ && !LIVE.find(q => q.id === openQ.id) && openQ.live) openQ = { ...openQ, status: 'closed' };
    HIST = null; render();
  }, e => console.error(e)));
  unsub.push(onSnapshot(collection(db, 'courses', cid, 'announcements'), s => {
    ANN = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now()));
    render();
  }, e => console.error(e)));
  unsub.push(onSnapshot(query(collection(db, 'courses', cid, 'reads'), where('uid', '==', uid)), s => {
    READ = new Set(s.docs.map(d => d.data().aid)); render();
  }, e => console.error(e)));
  let firstRc = true;
  unsub.push(onSnapshot(collection(db, 'courses', cid, 'rollcalls'), s => {
    const wasOpen = new Set(RCS.filter(r => r.status === 'open').map(r => r.id));
    RCS = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.openedAt) || Date.now()) - (toDate(a.openedAt) || Date.now()));
    const fresh = RCS.find(r => r.status === 'open' && !wasOpen.has(r.id));
    if (!firstRc && fresh && !MYCHK[fresh.id]) { if (navigator.vibrate) navigator.vibrate([100, 60, 100]); toast('老師開始點名了！'); }
    firstRc = false; render();
  }, e => console.error(e)));
  unsub.push(onSnapshot(query(collection(db, 'courses', cid, 'checkins'), where('uid', '==', uid)), s => {
    MYCHK = {}; s.docs.forEach(d => MYCHK[d.data().rid] = d.data()); render();
  }, e => console.error(e)));
  render();
}
$$('.bnav button').forEach(b => b.onclick = () => { pane = b.dataset.p; openQ = null; if (pane === 'hist') loadHistory(); render(); });

async function loadHistory() {
  try {
    const s = await getDocs(query(collection(db, 'courses', courseId, 'questions'), where('status', '==', 'closed')));
    const qs = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.closedAt || b.openedAt) || 0) - (toDate(a.closedAt || a.openedAt) || 0));
    const ans = await Promise.all(qs.map(q => getDoc(doc(db, 'courses', courseId, 'answers', q.id + '_' + uid)).then(d => d.exists() ? d.data() : null).catch(() => null)));
    qs.forEach((q, i) => MYANS[q.id] = ans[i]);
    HIST = qs; render();
  } catch (e) { console.error(e); HIST = []; render(); }
}

function render() {
  if (!courseId) return;
  $$('.bnav button').forEach(b => b.classList.toggle('on', b.dataset.p === pane));
  const unread = ANN.filter(a => !READ.has(a.id)).length;
  $('#unreadN').textContent = unread; $('#unreadN').classList.toggle('hidden', !unread);
  const liveN = LIVE.filter(q => !MYANS[q.id]).length;
  $('#todoN').textContent = liveN; $('#todoN').classList.toggle('hidden', !liveN);
  $('#backBtn').dataset.mode = openQ ? 'q' : 'course';
  const rcTodo = RCS.filter(r => r.status === 'open' && !MYCHK[r.id]).length;
  $('#rcN').textContent = '!'; $('#rcN').classList.toggle('hidden', !rcTodo);
  if (openQ) return renderDetail();
  if (pane === 'list') renderList();
  else if (pane === 'rc') renderRc();
  else if (pane === 'hist') renderHist();
  else renderA();
}
$('#backBtn').onclick = () => { const m = $('#backBtn').dataset.mode; if (m === 'q') { openQ = null; render(); } else showHome(); };

function qCard(q, live) {
  const a = MYANS[q.id];
  const chip = a ? '<span class="chip done">已作答</span>' : `<span class="chip">${live ? '未作答' : '未作答（已結束）'}</span>`;
  const extra = q.showResult ? '<span class="chip res">已公布結果</span>' : '';
  return `<div class="qcard" data-q="${q.id}">
    <div class="row"><b>${TYPE_LABEL[q.type]}</b><div class="spacer"></div><span class="small muted">${live ? '此題開放修改答案' : fmtTime(q.closedAt)}</span></div>
    <div class="qc-title">${esc(q.title)}</div>
    <div class="qc-foot">${chip}${extra}</div></div>`;
}
function bindCards(list, live) {
  $$('#pane .qcard').forEach(el => el.onclick = () => { const q = list.find(x => x.id === el.dataset.q); openQ = { ...q, live }; draftFor = null; render(); window.scrollTo(0, 0); });
}
function renderList() {
  $('#pane').innerHTML = LIVE.length
    ? `<h3 class="sec">作答中（無作答時間限制）</h3>` + LIVE.map(q => qCard(q, true)).join('')
    : '<div class="card waiting"><div class="pulse"></div><h3>目前沒有開放的題目</h3><p class="muted small">老師出題時，這裡會自動出現。</p></div>';
  bindCards(LIVE, true);
}
function renderHist() {
  if (!HIST) { $('#pane').innerHTML = '<p class="muted" style="text-align:center;margin-top:30px">載入中…</p>'; return; }
  $('#pane').innerHTML = HIST.length ? `<h3 class="sec">已結束的題目</h3>` + HIST.map(q => qCard(q, false)).join('') : '<div class="card muted">還沒有已結束的題目</div>';
  bindCards(HIST, false);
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
  let h = `<div class="card"><div class="row" style="gap:6px;margin-bottom:8px">${live ? '<span class="pill live">● 作答中</span>' : '<span class="pill closed">已結束</span>'}<span class="pill">${TYPE_LABEL[q.type]}</span></div>
    <h2 style="white-space:pre-wrap;font-size:20px">${esc(q.title)}</h2>${q.image ? `<img class="qimg" src="${q.image}" data-lb>` : ''}`;
  if (q.type === 'single' || q.type === 'multi') {
    h += q.options.map((o, i) => {
      const on = draft.choice.includes(i);
      const ok = q.showResult && (q.correct || []).includes(i);
      return `<button class="choice ${on ? 'on' : ''} ${ok ? 'correct' : ''}" data-i="${i}" ${live ? '' : 'disabled'}><b>${LETTERS[i]}.</b> ${esc(o)} ${ok ? '<span style="color:var(--ok);float:right">✓</span>' : ''}</button>`;
    }).join('');
    if (q.type === 'multi' && live) h += '<p class="small muted">可複選</p>';
  } else if (q.type === 'text') {
    h += `<textarea id="ansText" rows="5" placeholder="輸入你的答案" ${live ? '' : 'disabled'}>${esc(draft.text)}</textarea>`;
  } else if (q.type === 'image') {
    const prev = draft.image || (mine && mine.image);
    h += `${live ? `<label class="choice" style="text-align:center;cursor:pointer">📷 拍照或選擇圖片<input type="file" accept="image/*" id="ansImg" class="hidden"></label>` : ''}
      ${prev ? `<img class="preview" src="${prev}" data-lb>` : ''}
      ${live || draft.text ? `<textarea id="ansText" rows="2" placeholder="補充說明（選填）" ${live ? '' : 'disabled'}>${esc(draft.text)}</textarea>` : ''}`;
  }
  if (live) h += `<button class="primary" id="submitBtn" style="width:100%;padding:13px;margin-top:12px;font-size:16px">${mine ? '更新答案' : '送出'}</button>`;
  if (mine) h += `<p class="small muted" style="text-align:center;margin-top:8px">✓ 已於 ${fmtTime(mine.at) || '剛剛'} 送出${live ? '，結束前都可以修改' : ''}</p>`;
  else if (!live) h += '<p class="small muted" style="text-align:center">你沒有作答這一題</p>';
  h += '</div>';
  if (q.showResult && q.stats && (q.options || []).length) {
    h += `<div class="card"><h3>全班結果（${q.stats.total} 人）</h3>${barsHTML(q.options, q.stats.counts, q.stats.total, q.correct, true)}</div>`;
  }
  $('#pane').innerHTML = h;
  $$('#pane .choice[data-i]').forEach(b => b.onclick = () => {
    const i = Number(b.dataset.i);
    if (q.type === 'single') draft.choice = [i];
    else draft.choice = draft.choice.includes(i) ? draft.choice.filter(x => x !== i) : [...draft.choice, i].sort();
    renderDetail();
  });
  const ta = $('#ansText'); if (ta) ta.oninput = () => draft.text = ta.value;
  const fi = $('#ansImg'); if (fi) fi.onchange = async () => {
    const f = fi.files[0]; if (!f) return;
    try { draft.image = await resizeImage(f); renderDetail(); } catch (e) { toast(e.message); }
  };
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
    <h2 style="white-space:pre-wrap;font-size:20px">${esc(q.title)}</h2>`;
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
  let h = headCard(q, live || locked);
  if (q.showResult && q.stats && q.stats.groups) h += peerResultCard(q, mine);
  if (live && draft.group == null) {
    h += `<h3 style="margin:10px 0 6px">你是哪一組？</h3><p class="small muted">你不能評自己的組。</p>` +
      G.map((g, i) => `<button class="choice" data-grp="${i}">${esc(g)}</button>`).join('') +
      `<button class="choice" data-grp="-1" style="color:var(--muted)">我沒有分組</button></div>`;
    $('#pane').innerHTML = h;
    $$('#pane [data-grp]').forEach(b => b.onclick = () => { draft.group = Number(b.dataset.grp); renderPeer(q, live, mine); });
    return;
  }
  if (draft.group != null) h += `<p class="small" style="margin:6px 0 4px">你的組別：<b>${draft.group >= 0 ? esc(G[draft.group]) : '沒有分組'}</b> ${live ? '<a href="#" id="chgGrp" class="muted">（更改）</a>' : ''}</p>`;
  h += `<p class="small muted">每個項目點一個分數${q.comment ? '，可以寫評語（匿名給該組）' : ''}。${q.lock && !mine ? ' ⚠️ 交卷一次就不能改。' : ''}</p>`;
  G.forEach((g, gi) => {
    if (gi === draft.group) return;
    const r = draft.r[gi] || { s: Array(K).fill(0), c: '' };
    const done = r.s.length === K && r.s.every(v => v);
    h += `<div class="qz-q"><div class="row"><b style="font-size:17px">${esc(g)}</b><div class="spacer"></div>${done ? '<span class="ok-tag small">✓ 已評</span>' : ''}</div>` +
      q.criteria.map((c, k) => { const sc = (q.scales || [])[k] || {}; return `<div class="crit-row"><span class="small">${esc(c)} <span class="muted">(1–${cmax(k)})</span></span><div class="score-btns">${Array.from({ length: cmax(k) }, (_, v) => `<button data-g="${gi}" data-k="${k}" data-v="${v + 1}" class="${r.s[k] === v + 1 ? 'on' : ''}" ${live ? '' : 'disabled'}>${v + 1}</button>`).join('')}</div>${sc.lo || sc.hi ? `<div class="scale-lab" style="max-width:${cmax(k) * 43}px"><span>${esc(sc.lo || '')}</span><span>${esc(sc.hi || '')}</span></div>` : ''}</div>`; }).join('') +
      (q.comment ? `<textarea data-pc="${gi}" rows="2" placeholder="給${esc(g)}的評語（選填）" ${live ? '' : 'disabled'}>${esc(r.c)}</textarea>` : '') + '</div>';
  });
  h += submitBar(live, mine, '送出評分', locked) + '</div>';
  $('#pane').innerHTML = h;
  const ensure = gi => (draft.r[gi] = draft.r[gi] || { s: Array(K).fill(0), c: '' });
  $$('#pane .score-btns button').forEach(b => b.onclick = () => { ensure(Number(b.dataset.g)).s[Number(b.dataset.k)] = Number(b.dataset.v); renderPeer(q, live, mine); });
  $$('#pane textarea[data-pc]').forEach(t => t.oninput = () => ensure(Number(t.dataset.pc)).c = t.value);
  const cg = $('#chgGrp'); if (cg) cg.onclick = e => { e.preventDefault(); draft.group = null; renderPeer(q, live, mine); };
  const sb = $('#submitBtn'); if (sb) sb.onclick = () => submit(q, sb);
}
function peerResultCard(q, mine) {
  const st = q.stats.groups, K = q.criteria.length, g = mine ? mine.group : -1;
  if (g >= 0 && st[g]) {
    const x = st[g];
    return `<div class="card" style="background:#f4faf8"><h3>${esc(q.groups[g])} 的結果</h3>
      ${x.n ? `<div class="row" style="gap:24px;margin:8px 0"><div class="stat"><span class="small muted">平均總分</span><span class="big-score">${x.total}</span></div><div class="stat"><span class="small muted">名次</span><span class="big-score">${x.rank}</span></div><div class="stat"><span class="small muted">評分人數</span><span class="big-score" style="color:var(--muted)">${x.n}</span></div></div>
      ${q.criteria.map((c, k) => barsHTML([c + `（滿分 ${Number(((q.scales || [])[k] || {}).max) || q.max}）`], [x.avg[k]], Number(((q.scales || [])[k] || {}).max) || q.max, [], false)).join('').replace(/（\d+%）/g, '').replace(/<b>[A-J]\.<\/b> /g, '')}
      <p class="small muted">平均總分滿分 ${q.criteria.reduce((t, _, k) => t + (Number(((q.scales || [])[k] || {}).max) || q.max), 0)}。</p>
      ${(x.comments || []).length ? '<h3 style="margin-top:10px">同學評語（匿名）</h3>' + x.comments.map(c => `<div class="small" style="margin:4px 0">・${esc(c)}</div>`).join('') : ''}` : '<p class="muted">還沒有人評你的組。</p>'}</div>`;
  }
  const rows = q.groups.map((name, i) => ({ name, ...st[i] })).filter(x => x.n).sort((a, b) => a.rank - b.rank);
  return `<div class="card" style="background:#f4faf8"><h3>各組結果</h3><table class="rank-table"><tr><th>組別</th><th>平均總分</th><th>名次</th></tr>${rows.map(x => `<tr><td>${esc(x.name)}</td><td>${x.total}</td><td>${x.rank}</td></tr>`).join('')}</table></div>`;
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
    a.choice = draft.choice.filter(i => i >= 0 && i < q.options.length);
    if (!a.choice.length) return toast('請選擇答案');
  } else if (q.type === 'text') {
    a.text = draft.text.trim().slice(0, 5000);
    if (!a.text) return toast('請輸入答案');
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

// ----- 點名簽到 -----
function renderRc() {
  const open = RCS.filter(r => r.status === 'open');
  let h = '';
  open.forEach(r => {
    const mine = MYCHK[r.id];
    h += `<div class="card" style="text-align:center">
      <div class="row" style="justify-content:center;gap:6px"><span class="pill live">● 點名中</span><span class="small muted">${esc(r.title)}</span></div>
      ${mine ? `<div style="font-size:54px;color:var(--ok);margin:10px 0 0">✓</div><h2>已簽到</h2><p class="muted small">${fmtTime(mine.at) || '剛剛'}</p>`
        : `<p style="margin:14px 0 8px">請輸入老師投影的 <b>4 位數簽到碼</b></p>
           <input class="rc-input" id="rcCode-${r.id}" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="····">
           <button class="primary" data-sign="${r.id}" style="width:100%;margin-top:12px;padding:13px;font-size:17px">簽到</button>`}
    </div>`;
  });
  if (!open.length) h += '<div class="card waiting"><div class="pulse"></div><h3>目前沒有點名</h3><p class="muted small">老師開始點名時，這裡會出現簽到。</p></div>';
  const past = RCS.filter(r => r.status !== 'open');
  if (past.length) {
    const done = past.filter(r => MYCHK[r.id]).length;
    h += `<h3 class="sec" style="margin-top:16px">我的點名紀錄 <span class="small muted">（已簽到 ${done} / ${past.length}）</span></h3><div class="sem-list">` +
      past.map(r => `<div class="row" style="padding:12px 16px;border-bottom:1px solid var(--line)"><span>${esc(r.title)}</span><div class="spacer"></div>${MYCHK[r.id] ? `<span class="chip done">已簽到 ${fmtTime(MYCHK[r.id].at).split(' ').pop()}</span>` : '<span class="chip">未簽到</span>'}</div>`).join('') +
      '</div><p class="small muted">請假、遲到等最後結果以老師的紀錄為準。</p>';
  }
  $('#pane').innerHTML = h;
  $$('#pane [data-sign]').forEach(b => {
    const rid = b.dataset.sign, inp = $('#rcCode-' + rid);
    inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 4); };
    inp.onkeydown = e => { if (e.key === 'Enter') b.click(); };
    b.onclick = async () => {
      const code = inp.value.trim();
      if (code.length !== 4) return toast('請輸入 4 位數簽到碼');
      b.disabled = true; b.textContent = '簽到中…';
      try {
        await setDoc(doc(db, 'courses', courseId, 'checkins', rid + '_' + uid), { rid, uid, studentId: me.studentId, name: me.name, code, at: serverTimestamp() });
        if (navigator.vibrate) navigator.vibrate(60); toast('簽到成功 ✓');
      } catch (e) {
        console.error(e); toast(e.code === 'permission-denied' ? '簽到碼錯誤，或點名已結束' : '簽到失敗，請再試一次');
        b.disabled = false; b.textContent = '簽到'; inp.select();
      }
    };
  });
}

function renderA() {
  $('#pane').innerHTML = ANN.map(a => {
    const read = READ.has(a.id);
    return `<div class="card ann" data-id="${a.id}">
      <div class="row"><h3>${esc(a.title)}</h3><div class="spacer"></div>${read ? '' : '<span class="pill live">新</span>'}</div>
      <div class="small muted">${fmtTime(a.at)}</div>
      <div class="body ${read ? '' : 'hidden'}" style="white-space:pre-wrap;margin-top:8px">${esc(a.body)}</div>
      ${read ? '' : '<button class="small" style="margin-top:8px">查看內容</button>'}
    </div>`;
  }).join('') || '<div class="card muted">目前沒有公告</div>';
  $$('#pane .ann button').forEach(b => b.onclick = () => {
    const aid = b.closest('.ann').dataset.id;
    READ.add(aid); render();
    setDoc(doc(db, 'courses', courseId, 'reads', aid + '_' + uid), { aid, uid, at: serverTimestamp() }).catch(e => console.error(e));
  });
}
