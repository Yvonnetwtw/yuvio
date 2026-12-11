import { fb, auth, db, configured, $, $$, esc, toast, fmtTime, isoTime, toDate, resizeImage, lightbox, barsHTML, notConfiguredHTML, TYPE_LABEL, LETTERS } from './common.js';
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
let RC = [], RCK = {}, CHK = [], selRc = null, unsubChk = null, rcSummary = null; // 點名

if (!configured) { document.body.innerHTML = notConfiguredHTML(); throw new Error('not configured'); }

const col = name => collection(db, 'courses', C.id, name);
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
fb.onAuthStateChanged(auth, u => {
  user = u && !u.isAnonymous ? u : null;
  if (!user) { closeCourse(); show('vLogin'); $('#crumb').textContent = ''; return; }
  route();
});

// ---------- routing ----------
window.onhashchange = () => user && route();
function route() {
  const m = location.hash.match(/^#c\/(\w+)/);
  if (m) return openCourse(m[1]);
  closeCourse(); document.body.classList.remove('present'); loadCourses();
}

// ---------- courses ----------
async function loadCourses() {
  show('vCourses'); $('#crumb').textContent = user.email;
  $('#newCourseBtn').classList.remove('hidden');
  try {
    const snap = await getDocs(query(collection(db, 'courses'), where('owner', '==', user.uid)));
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.semester || '').localeCompare(a.semester || '') || a.name.localeCompare(b.name));
    $('#courseGrid').innerHTML = list.length ? list.map(c => `
      <div class="card course-card" data-id="${c.id}">
        <div class="row"><span class="pill brand">${esc(c.semester || '—')}</span><div class="spacer"></div><span class="code muted">${c.code}</span></div>
        <h3 style="margin:10px 0 6px">${esc(c.name)}</h3>
      </div>`).join('') : '<p class="muted">還沒有課程。按「＋ 新增課程」開始。</p>';
    $$('.course-card').forEach(el => el.onclick = () => location.hash = 'c/' + el.dataset.id);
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
    b.set(doc(db, 'courses', id), { name: name.slice(0, 100), semester: semester.slice(0, 20), code, owner: user.uid, currentQ: null, createdAt: serverTimestamp() });
    b.set(doc(db, 'codes', code), { courseId: id });
    await b.commit();
    location.hash = 'c/' + id;
  } catch (e) { fail(e); }
};
$('#backBtn').onclick = () => location.hash = '';

// ---------- open course (live listeners) ----------
function closeCourse() { unsub.forEach(f => f()); unsub = []; if (unsubAns) unsubAns(); unsubAns = null; if (unsubChk) unsubChk(); unsubChk = null; C = null; counts = null; RC = []; RCK = {}; CHK = []; selRc = null; rcSummary = null; }
async function openCourse(cid) {
  if (C && C.id === cid) return;
  closeCourse();
  const s = await getDoc(doc(db, 'courses', cid)).catch(fail);
  if (!s || !s.exists()) { toast('找不到課程'); location.hash = ''; return; }
  C = { id: s.id, ...s.data() };
  show('vCourse'); selQ = null; tab = 'q';
  $('#crumb').textContent = C.name;
  const url = joinUrl(C.code);
  const qr = await window.QRCode.toDataURL(url, { margin: 1, width: 440 });
  ['#qrImg0', '#qrImg1'].forEach(x => $(x).src = qr);
  ['#code0', '#code1'].forEach(x => $(x).textContent = C.code);
  ['#url0', '#url1'].forEach(x => $(x).textContent = url);
  renderHeader();
  unsub.push(onSnapshot(doc(db, 'courses', cid), d => { if (d.exists()) { C = { id: d.id, ...d.data() }; renderHeader(); } }, fail));
  unsub.push(onSnapshot(col('questions'), snap => {
    Q = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(a.createdAt) || 0) - (toDate(b.createdAt) || 0));
    if (!selQ) { const live = Q.find(q => q.status === 'live'); if (live) selectQ(live.id); }
    renderQList(); renderDetail();
  }, fail));
  unsub.push(onSnapshot(col('keys'), snap => { KEYS = {}; KEYX = {}; snap.docs.forEach(d => { KEYS[d.id] = d.data().correct || []; KEYX[d.id] = d.data(); }); renderDetail(); }, fail));
  unsub.push(onSnapshot(col('students'), snap => { STU = {}; snap.docs.forEach(d => STU[d.id] = d.data()); renderHeader(); renderDetail(); renderStudents(); renderAnns(); }, fail));
  unsub.push(onSnapshot(col('announcements'), snap => { ANN = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now())); renderAnns(); }, fail));
  unsub.push(onSnapshot(col('reads'), snap => { READS = snap.docs.map(d => d.data()); renderAnns(); }, fail));
  unsub.push(onSnapshot(col('rollcalls'), snap => {
    RC = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.openedAt) || Date.now()) - (toDate(a.openedAt) || Date.now()));
    if (!selRc) { const open = RC.find(r => r.status === 'open'); if (open) selectRc(open.id); }
    renderRc();
  }, fail));
  unsub.push(onSnapshot(col('rollkeys'), snap => { RCK = {}; snap.docs.forEach(d => RCK[d.id] = d.data()); renderRc(); }, fail));
  renderAll();
}
function renderHeader() {
  if (!C) return;
  $('#cName').textContent = C.name; $('#cSem').textContent = C.semester || '—'; $('#cCode').textContent = C.code;
  const n = studentList().length; $('#joinedN').textContent = n; $('#nJoined').textContent = n;
  $('#sName').value = C.name; $('#sSem').value = C.semester || '';
}
// Students keyed by student ID (one person may join from two phones)
function studentList() {
  const by = {};
  Object.entries(STU).forEach(([uid, s]) => { (by[s.studentId] = by[s.studentId] || { studentId: s.studentId, name: s.name, uids: [], lastSeen: s.lastSeen }).uids.push(uid); });
  return Object.values(by).sort((a, b) => a.studentId.localeCompare(b.studentId));
}

$$('.tabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; renderAll(); });
function renderAll() {
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  ['q', 'r', 'a', 's', 'x'].forEach(t => $('#tab-' + t).classList.toggle('hidden', t !== tab));
  renderQList(); renderDetail(); renderAnns(); renderStudents(); renderRc();
}

// ---------- question list ----------
$('#qSearch').oninput = renderQList;
function renderQList() {
  if (!C) return;
  const s = $('#qSearch').value.trim().toLowerCase();
  const groups = {};
  Q.filter(q => !s || (q.title + (q.folder || '')).toLowerCase().includes(s)).forEach(q => (groups[q.folder || '未分類'] = groups[q.folder || '未分類'] || []).push(q));
  $('#qList').innerHTML = Object.entries(groups).map(([f, list]) => `<div class="folder">${esc(f)}</div>` + list.map(q => {
    const st = q.status === 'live' ? '<span class="pill live">作答中</span>' : q.status === 'closed' ? '<span class="pill closed">已結束</span>' : '';
    const box = selMode ? `<input type="checkbox" class="selbox" ${selSet.has(q.id) ? 'checked' : ''}>` : '';
    return `<div class="qitem ${q.id === selQ && !selMode ? 'on' : ''}" data-id="${q.id}"><div class="row small muted" style="gap:6px">${box}${TYPE_LABEL[q.type]} ${st}</div><div class="t">${esc(q.title)}</div></div>`;
  }).join('')).join('') || '<p class="muted small">沒有題目</p>';
  $$('#qList .qitem').forEach(el => el.onclick = () => {
    if (!selMode) return selectQ(el.dataset.id);
    const id = el.dataset.id; selSet.has(id) ? selSet.delete(id) : selSet.add(id); renderQList();
  });
  $('#bulkBar').classList.toggle('hidden', !selMode);
  $('#selN').textContent = selSet.size;
  $('#selToggle').textContent = selMode ? '✕ 取消選取' : '☑ 選取題目';
  $('#folders').innerHTML = [...new Set(Q.map(q => q.folder).filter(Boolean))].map(f => `<option value="${esc(f)}">`).join('');
}
function selectQ(id) {
  selQ = id; ANS = [];
  if (unsubAns) unsubAns();
  unsubAns = id ? onSnapshot(query(col('answers'), where('questionId', '==', id)), snap => {
    ANS = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(a.at) || Date.now()) - (toDate(b.at) || Date.now()));
    renderDetail(); syncStats();
  }, fail) : null;
  renderQList(); renderDetail();
}
function countsFor(q, ans) { return (q.options || []).map((_, i) => ans.filter(a => (a.choice || []).includes(i)).length); }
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

// ---------- question detail ----------
function renderDetail() {
  if (!C) return;
  const q = Q.find(x => x.id === selQ);
  $('#qEmpty').classList.toggle('hidden', !!q);
  $('#qDetail').classList.toggle('hidden', !q);
  if (!q) return;
  const correct = KEYS[q.id] || [];
  $('#qStatus').innerHTML = q.status === 'live' ? '<span class="pill live">● 作答中</span>' : q.status === 'closed' ? '<span class="pill closed">已結束</span>' : '<span class="pill">未開始</span>';
  $('#qType').textContent = TYPE_LABEL[q.type];
  $('#qFolder').textContent = q.folder || '';
  $('#qtitle').textContent = q.title;
  $('#qImg').classList.toggle('hidden', !q.image); if (q.image) $('#qImg').src = q.image;
  $('#nAns').textContent = ANS.length;

  const btn = (label, act, cls = '') => `<button class="${cls}" data-act="${act}">${label}</button>`;
  $('#qControls').innerHTML =
    (q.status === 'live' ? btn('■ 結束作答', 'stop', 'live') : btn('▶ 開始作答', 'start', 'primary')) +
    (q.showResult ? btn('隱藏學生端結果', 'hide') : btn('公布結果給學生', 'reveal')) +
    btn('投影模式', 'present') + '<div class="spacer"></div>' +
    btn('編輯', 'edit') + btn('複製', 'dup') + btn('清除作答', 'reset', 'danger') + btn('刪除', 'del', 'danger');
  $$('#qControls button').forEach(b => b.onclick = () => qAction(q, b.dataset.act).catch(fail));

  let html = '';
  if (q.type === 'single' || q.type === 'multi') {
    html += barsHTML(q.options, countsFor(q, ANS), ANS.length, correct, q.showResult || q.status === 'closed');
    html += '<details class="noprez" style="margin-top:12px"><summary class="small muted">個別作答</summary><table style="margin-top:6px"><tr><th>學號</th><th>姓名</th><th>答案</th><th>時間</th></tr>' +
      ANS.map(a => `<tr><td>${esc(a.studentId)}</td><td>${esc(a.name)}</td><td>${(a.choice || []).map(i => LETTERS[i]).join(', ')}</td><td class="muted">${fmtTime(a.at)}</td></tr>`).join('') + '</table></details>';
  } else if (q.type === 'quiz') {
    html += quizResultsHTML(q);
  } else if (q.type === 'peer') {
    html += peerResultsHTML(q);
  } else if (q.type === 'survey') {
    html += surveyResultsHTML(q);
  } else {
    html += '<div class="answers">' + ANS.map(a => `<div class="ans">
      ${a.image ? `<img src="${a.image}" loading="lazy" data-lb>` : ''}
      ${a.text ? `<div class="txt">${esc(a.text)}</div>` : ''}
      <div class="who">${esc(a.name)} · ${esc(a.studentId)} · ${fmtTime(a.at)}</div></div>`).join('') + '</div>';
    if (!ANS.length) html += '<p class="muted">等待學生作答…</p>';
  }
  $('#results').innerHTML = html;
  $$('#results img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  $$('#results input.manual').forEach(inp => inp.onchange = () => {
    const v = inp.value === '' ? null : Math.max(0, Number(inp.value));
    updateDoc(dref('keys', q.id), { ['manual.' + inp.dataset.uid + '_' + inp.dataset.i]: v }).then(() => toast('已儲存分數')).catch(fail);
  });

  const done = new Set(ANS.map(a => a.studentId));
  const un = studentList().filter(s => !done.has(s.studentId));
  $('#nUn').textContent = un.length;
  $('#unans').innerHTML = un.map(s => `${esc(s.name)}（${esc(s.studentId)}）`).join('、') || '全部都作答了';
}

function quizResultsHTML(q) {
  const kx = KEYX[q.id] || {}, ki = keyItems(q), st = statsFor(q, ANS);
  const max = (q.items || []).reduce((s, it) => s + (Number(it.points) || 0), 0);
  let h = `<div class="row" style="gap:26px;margin:12px 0 4px">
    <div class="stat"><span class="small muted">平均</span><span class="bignum">${st.avg}</span></div>
    <div class="stat"><span class="small muted">最高</span><span class="bignum">${st.max}</span></div>
    <div class="stat"><span class="small muted">滿分</span><span class="bignum" style="color:var(--muted)">${max}</span></div></div>`;
  (q.items || []).forEach((it, i) => {
    h += `<div class="qz-q"><div class="row small" style="gap:8px"><b>第 ${i + 1} 題</b><span class="pill">${TYPE_LABEL[it.type]}</span><span class="muted">${it.points} 分</span></div>
      <div style="white-space:pre-wrap;margin:4px 0">${esc(it.title)}</div>`;
    if (it.type !== 'text') {
      const counts = it.options.map((_, j) => ANS.filter(a => (((a.items || [])[i] || {}).choice || []).includes(j)).length);
      h += barsHTML(it.options, counts, ANS.length, ki[i], true);
    } else {
      h += '<div class="answers">' + ANS.map(a => {
        const t = ((a.items || [])[i] || {}).text || '', m = (kx.manual || {})[a.uid + '_' + i];
        return `<div class="ans"><div class="txt">${t ? esc(t) : '<span class="muted">（未作答）</span>'}</div><div class="who">${esc(a.name)} · ${esc(a.studentId)}</div>
          <div class="row small noprez" style="margin-top:6px;gap:6px">得分 <input class="manual" type="number" min="0" max="${it.points}" data-uid="${a.uid}" data-i="${i}" value="${m ?? ''}"> / ${it.points}</div></div>`;
      }).join('') + '</div>';
      if (!ANS.length) h += '<p class="muted small">等待學生作答…</p>';
    }
    h += '</div>';
  });
  h += `<details class="noprez" open style="margin-top:16px"><summary class="small muted">成績表</summary><table style="margin-top:6px"><tr><th>學號</th><th>姓名</th><th>選擇題（自動）</th><th>問答題（老師）</th><th>總分</th><th>時間</th></tr>` +
    [...ANS].sort((a, b) => a.studentId.localeCompare(b.studentId)).map(a => { const s = quizScore(q, a); return `<tr><td>${esc(a.studentId)}</td><td>${esc(a.name)}</td><td>${s.auto}</td><td>${s.manual}</td><td><b>${s.total}</b> / ${s.max}</td><td class="muted">${fmtTime(a.at)}</td></tr>`; }).join('') + '</table></details>';
  return h;
}
function surveyResultsHTML(q) {
  const counts = itemCounts(q, ANS);
  let h = `<p class="small muted" style="margin-top:8px">${q.anon ? '匿名問卷：不顯示學生姓名。' : ''}共 ${ANS.length} 人填答</p>`;
  (q.items || []).forEach((it, i) => {
    h += `<div class="qz-q"><div class="row small" style="gap:8px"><b>第 ${i + 1} 題</b><span class="pill">${TYPE_LABEL[it.type]}</span></div><div style="white-space:pre-wrap;margin:4px 0">${esc(it.title)}</div>`;
    if (it.type !== 'text') h += barsHTML(it.options, counts[i].c, ANS.length, [], false);
    else h += '<div class="answers">' + ANS.map(a => { const t = ((a.items || [])[i] || {}).text || ''; return t ? `<div class="ans"><div class="txt">${esc(t)}</div><div class="who">${q.anon ? '匿名' : `${esc(a.name)} · ${esc(a.studentId)}`}</div></div>` : ''; }).join('') + '</div>';
    h += '</div>';
  });
  return h;
}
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
    b.update(qref, { status: 'live', showResult: false, correct: [], itemsCorrect: null, stats: null, openedAt: serverTimestamp() });
    b.update(doc(db, 'courses', C.id), { currentQ: q.id });
    return b.commit();
  }
  if (act === 'stop') return updateDoc(qref, { status: 'closed', closedAt: serverTimestamp() });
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
$('#newQBtn').onclick = () => $('#chooser').classList.remove('hidden');
$('#chClose').onclick = () => $('#chooser').classList.add('hidden');
$$('#chooser [data-new]').forEach(b => b.onclick = () => { $('#chooser').classList.add('hidden'); openEditor(null, b.dataset.new); });
function openEditor(q, preset) {
  editing = q; qmImage = undefined;
  quickStart = !q && preset === 'quick';
  if (quickStart) preset = 'single';
  $('#qmTitle').textContent = q ? '編輯' : quickStart ? '⚡ 快問快答（儲存後立即開始作答）' : '新增：' + TYPE_LABEL[preset || 'single'];
  $('#qmSave').textContent = quickStart ? '▶ 開始作答' : '儲存';
  $('#qmType').value = q ? q.type : (preset || 'single');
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
  $('#qmFolder').value = q ? (q.folder || '') : ($('#qmFolder').value || '');
  $('#qmText').value = q ? q.title : '';
  $('#qmImg').value = '';
  setImgPrev(q && q.image);
  $('#qmOpts').innerHTML = '';
  const key = q ? KEYS[q.id] || [] : [];
  (q && q.options && q.options.length ? q.options : ['', '', '', '']).forEach((o, i) => addOpt(o, key.includes(i)));
  syncType();
  $('#qModal').classList.remove('hidden');
  $('#qmText').focus();
}
function setImgPrev(src) { $('#qmImgPrev').classList.toggle('hidden', !src); $('#qmImgDel').classList.toggle('hidden', !src); if (src) $('#qmImgPrev').src = src; }
$('#qmImg').onchange = async e => { const f = e.target.files[0]; if (!f) return; qmImage = await resizeImage(f, 1200); setImgPrev(qmImage); };
$('#qmImgDel').onclick = () => { qmImage = null; $('#qmImg').value = ''; setImgPrev(null); };
function addOpt(v = '', ok = false) {
  const n = $('#qmOpts').children.length; if (n >= 10) return;
  const d = document.createElement('div'); d.className = 'opt-row';
  d.innerHTML = `<b style="width:18px">${LETTERS[n]}</b><input type="text" value="${esc(v)}"><input type="checkbox" ${ok ? 'checked' : ''} title="正確答案"><button class="ghost small">✕</button>`;
  d.querySelector('button').onclick = () => { d.remove(); [...$('#qmOpts').children].forEach((x, i) => x.querySelector('b').textContent = LETTERS[i]); };
  $('#qmOpts').appendChild(d);
}
$('#qmAddOpt').onclick = () => addOpt();
$('#qmType').onchange = syncType;
function syncType() {
  const t = $('#qmType').value;
  $('#qmOptsBox').classList.toggle('hidden', !['single', 'multi'].includes(t));
  $('#qzBox').classList.toggle('hidden', t !== 'quiz' && t !== 'survey');
  $('#qzBox').classList.toggle('survey-mode', t === 'survey');
  $('#qzLabel').textContent = t === 'survey' ? '題組題目（不計分）' : '考卷題目（單選／複選自動計分；問答題由老師評分）';
  $('#prBox').classList.toggle('hidden', t !== 'peer');
  $('#setBox').classList.toggle('hidden', !['quiz', 'survey', 'peer'].includes(t));
  $('#orderSet').classList.toggle('hidden', !['quiz', 'survey'].includes(t));
  $('#anonWrap').classList.toggle('hidden', t !== 'survey');
  $('#qmImgBox').classList.toggle('hidden', ['quiz', 'peer', 'survey'].includes(t));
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
$('#prGen').onclick = () => { const n = Math.min(30, Math.max(2, Number($('#prN').value) || 6)); $('#prGroups').value = Array.from({ length: n }, (_, i) => `第${i + 1}組`).join('\n'); };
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
  const rows = choice ? [...$('#qmOpts').children].map(d => ({ t: d.querySelector('input[type=text]').value.trim().slice(0, 300), ok: d.querySelector('input[type=checkbox]').checked })).filter(r => r.t) : [];
  const data = { type, folder: $('#qmFolder').value.trim().slice(0, 100), title: $('#qmText').value.trim().slice(0, 2000), options: rows.map(r => r.t) };
  const correct = rows.map((r, i) => r.ok ? i : -1).filter(i => i >= 0);
  if (qmImage !== undefined && type !== 'quiz' && type !== 'peer') data.image = qmImage;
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
    if (survey) data.anon = $('#setAnon').checked;
  }
  if (['quiz', 'survey', 'peer'].includes(type)) data.lock = ($$('input[name=lockRule]').find(r => r.checked) || {}).value === '1';
  if (type === 'peer') {
    const groups = lines($('#prGroups').value).map(x => x.slice(0, 40)).slice(0, 30);
    const rowsC = [...$('#prCritRows').children].map(d => ({ name: d.querySelector('.cr-name').value.trim().slice(0, 40), max: Number(d.querySelector('.cr-max').value) || 5, lo: d.querySelector('.cr-lo').value.trim().slice(0, 20), hi: d.querySelector('.cr-hi').value.trim().slice(0, 20) })).filter(c => c.name);
    if (groups.length < 2) return toast('至少要兩組');
    if (!rowsC.length) return toast('至少要一個互評項目');
    Object.assign(data, { groups, criteria: rowsC.map(c => c.name), scales: rowsC.map(c => ({ max: c.max, lo: c.lo, hi: c.hi })), max: Math.max(...rowsC.map(c => c.max)), comment: $('#prComment').checked });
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
    $('#qModal').classList.add('hidden'); selectQ(id);
  } catch (e) { fail(e); }
};

// ---------- 題庫 tools: select / move / copy between courses ----------
$('#selToggle').onclick = e => { e.preventDefault(); selMode = !selMode; selSet = new Set(); renderQList(); };
$('#bulkMove').onclick = async () => {
  if (!selSet.size) return toast('請先勾選題目');
  const existing = [...new Set(Q.map(q => q.folder).filter(Boolean))];
  const f = prompt(`移到哪個資料夾？（輸入新名稱會建立新資料夾；留空＝未分類）${existing.length ? '\n現有：' + existing.join('、') : ''}`, existing[0] || '');
  if (f === null) return;
  try {
    const b = writeBatch(db); selSet.forEach(id => b.update(dref('questions', id), { folder: f.trim().slice(0, 100) })); await b.commit();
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
$('#importBtn').onclick = e => { e.preventDefault(); openXfer('import'); };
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

// ---------- 點名 roll call ----------
const STATUS = ['出席', '遲到', '請假', '缺席'];
const newRcCode = () => String(Math.floor(1000 + Math.random() * 9000));
function weekdayLabel(d) { return d.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }); }
$('#rcStart').onclick = async () => {
  if (RC.some(r => r.status === 'open') && !confirm('還有一個點名沒有結束，要再開一個新的嗎？')) return;
  try {
    const id = newId(), late = Math.max(0, Number($('#rcLate').value) || 0);
    const b = writeBatch(db);
    b.set(dref('rollcalls', id), { title: weekdayLabel(new Date()), status: 'open', lateAfter: late, openedAt: serverTimestamp(), closedAt: null });
    b.set(dref('rollkeys', id), { code: newRcCode(), marks: {} });
    await b.commit(); selectRc(id);
  } catch (e) { fail(e); }
};
function selectRc(id) {
  selRc = id; CHK = []; rcSummary = null;
  if (unsubChk) unsubChk();
  unsubChk = id ? onSnapshot(query(col('checkins'), where('rid', '==', id)), snap => { CHK = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderRc(); }, fail) : null;
  renderRc();
}
// status of one student in one roll call: manual mark > check-in time > absent
function rcStatus(r, key, chk, sid) {
  const m = ((key || {}).marks || {})[sid];
  if (m) return { s: m, manual: true, at: chk && chk.at };
  if (chk) {
    const late = r.lateAfter > 0 && toDate(r.openedAt) && toDate(chk.at) && (toDate(chk.at) - toDate(r.openedAt)) > r.lateAfter * 60000;
    return { s: late ? '遲到' : '出席', at: chk.at };
  }
  return { s: r.status === 'open' ? '未簽到' : '缺席' };
}
const chipCls = s => s === '出席' ? 'done' : s === '遲到' ? 'late' : s === '請假' ? 'res' : s === '未簽到' ? '' : 'abs';
function renderRc() {
  if (!C) return;
  $('#rcList').innerHTML = RC.map(r => `<div class="qitem ${r.id === selRc ? 'on' : ''}" data-rc="${r.id}"><div class="row small muted" style="gap:6px">${r.status === 'open' ? '<span class="pill live">點名中</span>' : '<span class="pill closed">已結束</span>'}</div><div class="t">${esc(r.title)}</div></div>`).join('') || '<p class="muted small">還沒有點名紀錄</p>';
  $$('#rcList [data-rc]').forEach(el => el.onclick = () => selectRc(el.dataset.rc));
  if (rcSummary) return renderRcSummary();
  const r = RC.find(x => x.id === selRc);
  if (!r) { $('#rcMain').innerHTML = '<div class="card muted">左側按「＋ 開始點名」，或點選一次點名紀錄。</div>'; return; }
  const key = RCK[r.id] || {}, studs = studentList();
  const bySid = {}; CHK.forEach(c => { if (!bySid[c.studentId] || toDate(c.at) < toDate(bySid[c.studentId].at)) bySid[c.studentId] = c; });
  const rows = studs.map(st => ({ st, ...rcStatus(r, key, bySid[st.studentId], st.studentId) }));
  // students who checked in but aren't in the list (shouldn't happen, but just in case)
  const cnt = s => rows.filter(x => x.s === s).length;
  const live = r.status === 'open';
  let h = `<div class="card">
    <div class="row wrap noprez" style="gap:8px;margin-bottom:10px">
      ${live ? '<button class="live" data-rcact="close">■ 結束點名</button><button data-rcact="code">換一組簽到碼</button>' : '<button data-rcact="reopen">重新開放簽到</button>'}
      <button data-rcact="present">投影簽到碼</button><div class="spacer"></div><button class="danger" data-rcact="del">刪除這次點名</button>
    </div>
    <div class="row" style="align-items:flex-start;gap:24px;flex-wrap:wrap">
      <div style="flex:1;min-width:220px">
        <div class="small muted">${live ? '<span class="pill live">● 點名中</span>' : '<span class="pill closed">已結束</span>'} ${esc(r.title)}${r.lateAfter ? ` · 超過 ${r.lateAfter} 分鐘算遲到` : ''}</div>
        ${live ? `<div class="small muted" style="margin-top:14px">簽到碼</div><div class="rc-code">${esc(key.code || '----')}</div><div class="small muted">學生：手機 → 課程 → 點名簽到 → 輸入簽到碼</div>` : ''}
      </div>
      <div class="row" style="gap:20px">
        <div class="stat"><span class="small muted">出席</span><span class="bignum" style="color:var(--ok)">${cnt('出席')}</span></div>
        <div class="stat"><span class="small muted">遲到</span><span class="bignum" style="color:#b45309">${cnt('遲到')}</span></div>
        <div class="stat"><span class="small muted">請假</span><span class="bignum" style="color:var(--brand)">${cnt('請假')}</span></div>
        <div class="stat"><span class="small muted">${live ? '未簽到' : '缺席'}</span><span class="bignum" style="color:var(--warn)">${cnt(live ? '未簽到' : '缺席')}</span></div>
      </div>
    </div>
    <table class="noprez" style="margin-top:14px"><tr><th>學號</th><th>姓名</th><th>狀態</th><th>簽到時間</th><th>手動設定</th></tr>
    ${rows.map(x => `<tr><td>${esc(x.st.studentId)}</td><td>${esc(x.st.name)}</td><td><span class="chip ${chipCls(x.s)}">${x.s}</span>${x.manual ? ' <span class="small muted">（手動）</span>' : ''}</td><td class="muted">${x.at ? fmtTime(x.at) : ''}</td>
      <td><select class="rc-mark" data-sid="${esc(x.st.studentId)}" style="width:auto;padding:3px 6px"><option value="">自動</option>${STATUS.map(s => `<option ${((key.marks || {})[x.st.studentId] === s) ? 'selected' : ''}>${s}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td colspan="5" class="muted">還沒有學生加入這門課</td></tr>'}
    </table>
    <p class="small muted noprez">「自動」＝依簽到時間判斷。學生如果沒手機，可以直接在這裡設定。</p>
  </div>`;
  $('#rcMain').innerHTML = h;
  $$('#rcMain [data-rcact]').forEach(b => b.onclick = () => rcAction(r, b.dataset.rcact).catch(fail));
  $$('#rcMain .rc-mark').forEach(sel => sel.onchange = () => updateDoc(dref('rollkeys', r.id), { ['marks.' + sel.dataset.sid]: sel.value || null }).then(() => toast('已更新')).catch(fail));
}
async function rcAction(r, act) {
  const ref = dref('rollcalls', r.id);
  if (act === 'close') return updateDoc(ref, { status: 'closed', closedAt: serverTimestamp() });
  if (act === 'reopen') return updateDoc(ref, { status: 'open', closedAt: null });
  if (act === 'code') return updateDoc(dref('rollkeys', r.id), { code: newRcCode() });
  if (act === 'present') { document.body.classList.add('present', 'present-rc'); document.documentElement.requestFullscreen?.().catch(() => {}); toast('按 Esc 離開投影'); return; }
  if (act === 'del') {
    if (!confirm(`刪除「${r.title}」這次點名和所有簽到紀錄？`)) return;
    const snap = await getDocs(query(col('checkins'), where('rid', '==', r.id)));
    await commitDeletes(snap.docs.map(d => d.ref));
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
  try { rcSummary = attendanceMatrix(await loadAllCheckins()); selRc = null; if (unsubChk) unsubChk(); unsubChk = null; renderRc(); } catch (e) { fail(e); }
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
    const { rcs, rows } = attendanceMatrix(await loadAllCheckins());
    const head = ['學號', '姓名', ...rcs.map(r => r.title), '出席次數', '出席率'];
    const lines = [head, ...rows.map(x => [x.st.studentId, x.st.name, ...x.cells, x.present, x.rate + '%'])];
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
  const t0 = Date.now(), dur = 1600;
  await new Promise(done => {
    (function spin() {
      const el = Date.now() - t0;
      const sample = Array.from({ length: n }, () => pool[Math.floor(Math.random() * pool.length)]);
      stage.innerHTML = sample.map(st => `<div>${esc(st.name)}</div>`).join('');
      if (el < dur) setTimeout(spin, 40 + el / 18); else done();
    })();
  });
  stage.classList.remove('rolling');
  stage.innerHTML = chosen.map(st => `<div>${esc(st.name)} <span class="pick-sid">${esc(st.studentId)}</span></div>`).join('');
  chosen.forEach(st => pkPicked.push(st.studentId));
  $('#pkHist').innerHTML = '<b>已抽：</b>' + pkPicked.map(sid => { const st = studentList().find(x => x.studentId === sid); return esc(st ? st.name : sid); }).join('、');
  $('#pkGo').disabled = false;
  pkInfo((await pickPool()).length);
};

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
  const total = Q.filter(q => q.status !== 'draft').length;
  const rows = studentList().map(s => `<tr><td>${esc(s.studentId)}</td><td>${esc(s.name)}</td><td>${counts ? `${counts[s.studentId] || 0} / ${total}` : '—'}</td><td class="muted">${fmtTime(s.lastSeen)}</td></tr>`).join('');
  $('#sTable').innerHTML = `<table><tr><th>學號</th><th>姓名</th><th>作答題數</th><th>最後上線</th></tr>${rows || '<tr><td colspan="4" class="muted">還沒有學生加入</td></tr>'}</table>`;
}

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
$('#saveCourse').onclick = () => updateDoc(doc(db, 'courses', C.id), { name: $('#sName').value.trim().slice(0, 100) || C.name, semester: $('#sSem').value.trim().slice(0, 20) }).then(() => toast('已儲存')).catch(fail);
$('#delCourse').onclick = async () => {
  if (prompt(`輸入課程名稱「${C.name}」確認刪除（無法復原，建議先下載 JSON）`) !== C.name) return;
  try {
    const cid = C.id, code = C.code;
    closeCourse();
    const refs = [];
    for (const n of ['answers', 'reads', 'keys', 'questions', 'announcements', 'checkins', 'rollkeys', 'rollcalls', 'students'])
      (await getDocs(collection(db, 'courses', cid, n))).docs.forEach(d => refs.push(d.ref));
    await commitDeletes(refs);
    const b = writeBatch(db); b.delete(doc(db, 'codes', code)); b.delete(doc(db, 'courses', cid)); await b.commit();
    toast('已刪除'); location.hash = '';
  } catch (e) { fail(e); }
};
