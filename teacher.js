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
let selQ = null, tab = 'q', editing = null, qmImage;
let unsub = [], unsubAns = null, counts = null;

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
  try {
    const snap = await getDocs(query(collection(db, 'courses'), where('owner', '==', user.uid)));
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.semester || '').localeCompare(a.semester || '') || a.name.localeCompare(b.name));
    $('#courseGrid').innerHTML = list.length ? list.map(c => `
      <div class="card course-card" data-id="${c.id}">
        <div class="row"><span class="pill brand">${esc(c.semester || '—')}</span><div class="spacer"></div><span class="code muted">${c.code}</span></div>
        <h3 style="margin:10px 0 6px">${esc(c.name)}</h3>
      </div>`).join('') : '<p class="muted">還沒有課程。按「＋ 新增課程」開始。</p>';
    $$('.course-card').forEach(el => el.onclick = () => location.hash = 'c/' + el.dataset.id);
  } catch (e) { fail(e); $('#courseGrid').innerHTML = `<p style="color:var(--warn)">無法讀取課程。請確認 Firestore 規則裡的教師 Email 是 <b>${esc(user.email)}</b>。</p>`; }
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
function closeCourse() { unsub.forEach(f => f()); unsub = []; if (unsubAns) unsubAns(); unsubAns = null; C = null; counts = null; }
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
  unsub.push(onSnapshot(col('keys'), snap => { KEYS = {}; snap.docs.forEach(d => KEYS[d.id] = d.data().correct || []); renderDetail(); }, fail));
  unsub.push(onSnapshot(col('students'), snap => { STU = {}; snap.docs.forEach(d => STU[d.id] = d.data()); renderHeader(); renderDetail(); renderStudents(); renderAnns(); }, fail));
  unsub.push(onSnapshot(col('announcements'), snap => { ANN = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now())); renderAnns(); }, fail));
  unsub.push(onSnapshot(col('reads'), snap => { READS = snap.docs.map(d => d.data()); renderAnns(); }, fail));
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
  ['q', 'a', 's', 'x'].forEach(t => $('#tab-' + t).classList.toggle('hidden', t !== tab));
  renderQList(); renderDetail(); renderAnns(); renderStudents();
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
    return `<div class="qitem ${q.id === selQ ? 'on' : ''}" data-id="${q.id}"><div class="row small muted" style="gap:6px">${TYPE_LABEL[q.type]} ${st}</div><div class="t">${esc(q.title)}</div></div>`;
  }).join('')).join('') || '<p class="muted small">沒有題目</p>';
  $$('.qitem').forEach(el => el.onclick = () => selectQ(el.dataset.id));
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
function syncStats() {
  const q = Q.find(x => x.id === selQ);
  if (!q || !q.showResult || !(q.options || []).length) return;
  const stats = { total: ANS.length, counts: countsFor(q, ANS) };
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
  } else {
    html += '<div class="answers">' + ANS.map(a => `<div class="ans">
      ${a.image ? `<img src="${a.image}" loading="lazy" data-lb>` : ''}
      ${a.text ? `<div class="txt">${esc(a.text)}</div>` : ''}
      <div class="who">${esc(a.name)} · ${esc(a.studentId)} · ${fmtTime(a.at)}</div></div>`).join('') + '</div>';
    if (!ANS.length) html += '<p class="muted">等待學生作答…</p>';
  }
  $('#results').innerHTML = html;
  $$('#results img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));

  const done = new Set(ANS.map(a => a.studentId));
  const un = studentList().filter(s => !done.has(s.studentId));
  $('#nUn').textContent = un.length;
  $('#unans').innerHTML = un.map(s => `${esc(s.name)}（${esc(s.studentId)}）`).join('、') || '全部都作答了';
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
    b.set(dref('questions', id), { ...rest, title: q.title + '（複製）', status: 'draft', showResult: false, correct: [], stats: null, createdAt: serverTimestamp() });
    b.set(dref('keys', id), { correct: KEYS[q.id] || [] });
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
    Q.filter(x => x.status === 'live' && x.id !== q.id).forEach(x => b.update(dref('questions', x.id), { status: 'closed', closedAt: serverTimestamp() }));
    b.update(qref, { status: 'live', showResult: false, correct: [], stats: null, openedAt: serverTimestamp() });
    b.update(doc(db, 'courses', C.id), { currentQ: q.id });
    return b.commit();
  }
  if (act === 'stop') return updateDoc(qref, { status: 'closed', closedAt: serverTimestamp() });
  if (act === 'reveal') {
    const b = writeBatch(db);
    b.update(qref, { showResult: true, correct: KEYS[q.id] || [], stats: { total: ANS.length, counts: countsFor(q, ANS) } });
    b.update(doc(db, 'courses', C.id), { currentQ: q.id });
    return b.commit();
  }
  if (act === 'hide') return updateDoc(qref, { showResult: false, correct: [], stats: null });
  if (act === 'reset') {
    if (!confirm('清除這一題所有學生的作答？')) return;
    await deleteAnswersOf(q.id);
    return updateDoc(qref, { status: 'draft', showResult: false, correct: [], stats: null });
  }
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { document.body.classList.remove('present'); $('#lightbox').classList.add('hidden'); } });
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('present'); });

// ---------- question editor ----------
$('#newQBtn').onclick = () => openEditor(null);
function openEditor(q) {
  editing = q; qmImage = undefined;
  $('#qmTitle').textContent = q ? '編輯題目' : '新題目';
  $('#qmType').value = q ? q.type : 'single';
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
function syncType() { $('#qmOptsBox').classList.toggle('hidden', !['single', 'multi'].includes($('#qmType').value)); }
$('#qmCancel').onclick = () => $('#qModal').classList.add('hidden');
$('#qmSave').onclick = async () => {
  const type = $('#qmType').value;
  const choice = ['single', 'multi'].includes(type);
  const rows = choice ? [...$('#qmOpts').children].map(d => ({ t: d.querySelector('input[type=text]').value.trim().slice(0, 300), ok: d.querySelector('input[type=checkbox]').checked })).filter(r => r.t) : [];
  const data = { type, folder: $('#qmFolder').value.trim().slice(0, 100), title: $('#qmText').value.trim().slice(0, 2000), options: rows.map(r => r.t) };
  const correct = rows.map((r, i) => r.ok ? i : -1).filter(i => i >= 0);
  if (qmImage !== undefined) data.image = qmImage;
  if (!data.title) return toast('請輸入題目');
  if (choice && data.options.length < 2) return toast('至少兩個選項');
  try {
    const id = editing ? editing.id : newId();
    const b = writeBatch(db);
    if (editing) {
      if (editing.showResult) data.correct = correct;
      b.update(dref('questions', id), data);
    } else b.set(dref('questions', id), { ...data, image: data.image || null, status: 'draft', showResult: false, correct: [], stats: null, createdAt: serverTimestamp() });
    b.set(dref('keys', id), { correct });
    await b.commit();
    $('#qModal').classList.add('hidden'); selectQ(id);
  } catch (e) { fail(e); }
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
    const rows = [['題目資料夾', '題目', '題型', '學號', '姓名', '答案', '是否正確', '有照片', '作答時間']];
    for (const q of Q) {
      const key = KEYS[q.id] || [];
      for (const a of answers.filter(a => a.questionId === q.id)) {
        const ch = a.choice || [];
        const txt = q.type === 'single' || q.type === 'multi' ? ch.map(i => q.options[i]).join(' / ') : (a.text || '');
        const ok = key.length && ch.length ? (JSON.stringify([...ch].sort()) === JSON.stringify([...key].sort()) ? 'Y' : 'N') : '';
        rows.push([q.folder, q.title, TYPE_LABEL[q.type], a.studentId, a.name, txt, ok, a.image ? 'Y' : '', isoTime(a.at)]);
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
    for (const n of ['answers', 'reads', 'keys', 'questions', 'announcements', 'students'])
      (await getDocs(collection(db, 'courses', cid, n))).docs.forEach(d => refs.push(d.ref));
    await commitDeletes(refs);
    const b = writeBatch(db); b.delete(doc(db, 'codes', code)); b.delete(doc(db, 'courses', cid)); await b.commit();
    toast('已刪除'); location.hash = '';
  } catch (e) { fail(e); }
};
