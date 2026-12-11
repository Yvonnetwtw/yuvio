import { fb, auth, db, configured, $, $$, esc, toast, fmtTime, toDate, resizeImage, lightbox, barsHTML, notConfiguredHTML, TYPE_LABEL, LETTERS } from './common.js';
const { doc, collection, getDoc, setDoc, onSnapshot, query, where, serverTimestamp } = fb;

if (!configured) { document.body.innerHTML = notConfiguredHTML(); throw new Error('not configured'); }

const urlCode = (new URLSearchParams(location.search).get('c') || '').toUpperCase();
let me = JSON.parse(localStorage.getItem('yuvio_me') || '{}'); // {code, studentId, name}
if (urlCode && me.code !== urlCode) me = { ...me, code: urlCode };
let uid = null, courseId = null, course = null;
let Qn = null, myAnswer = null, ANN = [], READ = new Set();
let draft = { choice: [], text: '', image: null }, draftFor = null, pane = 'q';
let unsub = [], unsubQ = [];

function show(v) { $('#vJoin').classList.toggle('hidden', v !== 'join'); $('#vMain').classList.toggle('hidden', v !== 'main'); }
function stopAll() { [...unsub, ...unsubQ].forEach(f => f()); unsub = []; unsubQ = []; }

fb.onAuthStateChanged(auth, u => {
  if (!u) { fb.signInAnonymously(auth).catch(e => { $('#jErr').textContent = '無法連線：' + e.code; show('join'); }); return; }
  uid = u.uid; $('#dot').classList.add('on');
  if (me.code && me.studentId && me.name) join(); else showJoinForm();
});

function showJoinForm() {
  show('join');
  $('#jCode').value = me.code || ''; $('#jSid').value = me.studentId || ''; $('#jName').value = me.name || '';
  (me.code ? (me.studentId ? $('#jName') : $('#jSid')) : $('#jCode')).focus();
}
$('#jBtn').onclick = () => {
  me = { code: $('#jCode').value.trim().toUpperCase(), studentId: $('#jSid').value.trim().slice(0, 30), name: $('#jName').value.trim().slice(0, 40) };
  if (!me.code || !me.studentId || !me.name) { $('#jErr').textContent = '三個欄位都要填'; return; }
  join();
};
$('#switchBtn').onclick = e => { e.preventDefault(); stopAll(); localStorage.removeItem('yuvio_me'); me = { code: me.code }; showJoinForm(); };
$('#tQ').onclick = () => { pane = 'q'; renderPane(); };
$('#tA').onclick = () => { pane = 'a'; renderPane(); };

async function join() {
  $('#jErr').textContent = ''; $('#jBtn').disabled = true;
  try {
    const c = await getDoc(doc(db, 'codes', me.code));
    if (!c.exists()) throw new Error('找不到這個課程代碼');
    courseId = c.data().courseId;
    const sref = doc(db, 'courses', courseId, 'students', uid);
    const prev = await getDoc(sref);
    await setDoc(sref, { studentId: me.studentId, name: me.name, joinedAt: prev.exists() ? prev.data().joinedAt : serverTimestamp(), lastSeen: serverTimestamp() });
    localStorage.setItem('yuvio_me', JSON.stringify(me));
    $('#who').textContent = me.name;
    show('main'); listen();
  } catch (e) {
    show('join'); $('#jErr').textContent = e.code === 'permission-denied' ? '無法加入，請確認資料' : (e.message || e);
  } finally { $('#jBtn').disabled = false; }
}

function listen() {
  stopAll();
  const cdoc = doc(db, 'courses', courseId);
  unsub.push(onSnapshot(cdoc, d => {
    course = d.data() || {};
    $('#cTitle').textContent = course.name || '';
    watchQuestion(course.currentQ || null);
  }, e => console.error(e)));
  unsub.push(onSnapshot(collection(db, 'courses', courseId, 'announcements'), s => {
    ANN = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.at) || Date.now()) - (toDate(a.at) || Date.now()));
    renderPane();
  }, e => console.error(e)));
  unsub.push(onSnapshot(query(collection(db, 'courses', courseId, 'reads'), where('uid', '==', uid)), s => {
    READ = new Set(s.docs.map(d => d.data().aid)); renderPane();
  }, e => console.error(e)));
}
let watching;
function watchQuestion(qid) {
  if (qid === watching) return;
  watching = qid; unsubQ.forEach(f => f()); unsubQ = []; Qn = null; myAnswer = null;
  if (!qid) return renderPane();
  unsubQ.push(onSnapshot(doc(db, 'courses', courseId, 'questions', qid), d => {
    const prevStatus = Qn && Qn.status;
    Qn = d.exists() ? { id: d.id, ...d.data() } : null;
    if (Qn && Qn.status === 'live' && prevStatus !== 'live') { pane = 'q'; if (navigator.vibrate) navigator.vibrate(120); }
    resetDraft(); renderPane();
  }, e => console.error(e)));
  unsubQ.push(onSnapshot(doc(db, 'courses', courseId, 'answers', qid + '_' + uid), d => {
    myAnswer = d.exists() ? d.data() : null; resetDraft(); renderPane();
  }, e => console.error(e)));
}
function resetDraft() {
  if (!Qn || draftFor === Qn.id + (myAnswer ? '1' : '0')) return;
  draftFor = Qn.id + (myAnswer ? '1' : '0');
  draft = { choice: myAnswer ? [...(myAnswer.choice || [])] : [], text: myAnswer ? myAnswer.text || '' : '', image: null };
}

function renderPane() {
  $('#tQ').classList.toggle('primary', pane === 'q'); $('#tA').classList.toggle('primary', pane === 'a');
  $('#paneQ').classList.toggle('hidden', pane !== 'q'); $('#paneA').classList.toggle('hidden', pane !== 'a');
  const unread = ANN.filter(a => !READ.has(a.id)).length;
  $('#unreadN').textContent = unread; $('#unreadN').classList.toggle('hidden', !unread);
  renderQ(); renderA();
}

function renderQ() {
  const q = Qn;
  if (!q || (q.status !== 'live' && !q.showResult)) {
    $('#paneQ').innerHTML = '<div class="card waiting"><div class="pulse"></div><h3>等待老師出題…</h3><p class="muted small">題目出現時，這裡會自動更新。</p></div>'; return;
  }
  const live = q.status === 'live';
  const mine = myAnswer;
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
      <textarea id="ansText" rows="2" placeholder="補充說明（選填）" ${live ? '' : 'disabled'}>${esc(draft.text)}</textarea>`;
  }
  if (live) h += `<button class="primary" id="submitBtn" style="width:100%;padding:13px;margin-top:12px;font-size:16px">${mine ? '更新答案' : '送出'}</button>`;
  if (mine) h += `<p class="small muted" style="text-align:center;margin-top:8px">✓ 已於 ${fmtTime(mine.at) || '剛剛'} 送出${live ? '，結束前都可以修改' : ''}</p>`;
  else if (!live) h += '<p class="small muted" style="text-align:center">你沒有作答這一題</p>';
  h += '</div>';
  if (q.showResult && q.stats && (q.options || []).length) {
    h += `<div class="card"><h3>全班結果（${q.stats.total} 人）</h3>${barsHTML(q.options, q.stats.counts, q.stats.total, q.correct, true)}</div>`;
  }
  $('#paneQ').innerHTML = h;

  $$('#paneQ .choice[data-i]').forEach(b => b.onclick = () => {
    const i = Number(b.dataset.i);
    if (q.type === 'single') draft.choice = [i];
    else draft.choice = draft.choice.includes(i) ? draft.choice.filter(x => x !== i) : [...draft.choice, i].sort();
    renderQ();
  });
  const ta = $('#ansText'); if (ta) ta.oninput = () => draft.text = ta.value;
  const fi = $('#ansImg'); if (fi) fi.onchange = async () => {
    const f = fi.files[0]; if (!f) return;
    try { draft.image = await resizeImage(f); renderQ(); } catch (e) { toast(e.message); }
  };
  $$('#paneQ img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  const sb = $('#submitBtn'); if (sb) sb.onclick = () => submit(q, sb);
}

async function submit(q, sb) {
  const a = { questionId: q.id, uid, studentId: me.studentId, name: me.name, choice: [], text: '', image: null, at: serverTimestamp(), edits: myAnswer ? (myAnswer.edits || 0) + 1 : 0 };
  if (q.type === 'single' || q.type === 'multi') {
    a.choice = draft.choice.filter(i => i >= 0 && i < q.options.length);
    if (!a.choice.length) return toast('請選擇答案');
  } else if (q.type === 'text') {
    a.text = draft.text.trim().slice(0, 5000);
    if (!a.text) return toast('請輸入答案');
  } else {
    a.text = draft.text.trim().slice(0, 2000);
    a.image = draft.image || (myAnswer && myAnswer.image) || null;
    if (!a.image) return toast('請上傳照片');
  }
  sb.disabled = true; sb.textContent = '送出中…';
  try {
    await setDoc(doc(db, 'courses', courseId, 'answers', q.id + '_' + uid), a);
    draft.image = null; toast('已送出 ✓');
  } catch (e) {
    console.error(e);
    toast(e.code === 'permission-denied' ? '這題已經關閉作答' : '送出失敗，請再試一次');
    sb.disabled = false; sb.textContent = '送出';
  }
}

function renderA() {
  $('#paneA').innerHTML = ANN.map(a => {
    const read = READ.has(a.id);
    return `<div class="card ann" data-id="${a.id}">
      <div class="row"><h3>${esc(a.title)}</h3><div class="spacer"></div>${read ? '' : '<span class="pill live">新</span>'}</div>
      <div class="small muted">${fmtTime(a.at)}</div>
      <div class="body ${read ? '' : 'hidden'}" style="white-space:pre-wrap;margin-top:8px">${esc(a.body)}</div>
      ${read ? '' : '<button class="small" style="margin-top:8px">查看內容</button>'}
    </div>`;
  }).join('') || '<div class="card muted">目前沒有公告</div>';
  $$('#paneA .ann button').forEach(b => b.onclick = () => {
    const aid = b.closest('.ann').dataset.id;
    READ.add(aid); renderPane();
    setDoc(doc(db, 'courses', courseId, 'reads', aid + '_' + uid), { aid, uid, at: serverTimestamp() }).catch(e => console.error(e));
  });
}
