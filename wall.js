// 作品牆 — Padlet-style board shared by the teacher page and the student page.
// Teacher makes columns (walls); students post cards (title, photo, link, text);
// everyone can react (❤️ 👏) and comment. The teacher can project a slideshow.
import { fb, db, $$, esc, toast, fmtTime, toDate, resizeImage, lightbox } from './common.js';
const { doc, collection, setDoc, updateDoc, deleteDoc, serverTimestamp, writeBatch, Timestamp } = fb;
const newId = () => doc(collection(db, '_')).id;
const ref = (W, name, id) => doc(db, 'courses', W.cid, name, id);
const safeUrl = u => (/^https?:\/\//i.test(u || '') ? u : '');
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const ytId = u => { const m = (u || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|embed\/))([\w-]{11})/); return m ? m[1] : ''; };
const byTime = (a, b) => (toDate(a.at) || Date.now()) - (toDate(b.at) || Date.now());
const avatar = name => esc(String(name || '?').slice(0, 1));
const ms = v => { const d = toDate(v); return d ? d.getTime() : null; };
const md = v => { const d = toDate(v); return d ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ''; };
const toLocal = v => { const d = toDate(v); if (!d) return ''; const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 16); };

// Column permissions. view: 'all' (everyone sees every work) | 'self' (students see only their own) | 'time' (everyone, between viewFrom and viewUntil)
// Posting: open !== false, and before postUntil if set. ⭐ featured works are always visible to the class.
export const wallShown = w => w.show !== false;          // 👁 students can see this column at all
export const wallReact = w => w.show !== false && w.react !== false;   // ❤️ students can like
export const wallCmt = w => w.show !== false && w.cmt !== false;       // 💬 students can write comments
export function wallSeen(w, now = Date.now()) {     // 👥 students can see classmates' works
  if (w.show === false) return false;
  const v = w.view || 'all';
  if (v === 'time') { const f = ms(w.viewFrom), u = ms(w.viewUntil); return (!f || now >= f) && (!u || now <= u); }
  return v === 'all';
}
export function wallPostOpen(w, now = Date.now()) { if (w.open === false || w.show === false) return false; const u = ms(w.postUntil); return !u || now <= u; }
// teacher: Padlet-style permission switches, each on/off by itself, one tap to change
const SWITCHES = [
  ['show', '👁', '學生看得到這個欄位', '學生看不到'],
  ['view', '👥', '看得到同學的作品', '只看到自己的'],
  ['open', '✏️', '學生可以張貼', '不能張貼'],
  ['react', '❤️', '學生可以按讚', '不能按讚'],
  ['cmt', '💬', '學生可以留言', '不能留言'],
];
const swOn = (w, k) => k === 'view' ? wallSeen({ ...w, show: true }) : w[k] !== false && !(k === 'open' && !wallPostOpen({ ...w, show: true }));
function permBar(w) {
  const shown = w.show !== false;
  return `<div class="wsw-bar">${SWITCHES.map(([k, ic, on, off]) => {
    const v = swOn(w, k), dim = k !== 'show' && !shown;
    return `<button class="wsw ${v ? 'on' : ''} ${dim ? 'dim' : ''}" data-sw="${k}" title="${on}（點一下切換）"><span class="wsw-k"></span>${ic} ${v ? on : off}</button>`;
  }).join('')}${w.pub ? `<span class="wchip share">🔗 公開連結${w.pubStar ? '（只有⭐）' : ''}</span>` : ''}</div>`;
}
async function flipSwitch(W, w, k) {
  const v = swOn(w, k);
  const d = k === 'view' ? { view: v ? 'self' : 'all', viewFrom: null, viewUntil: null }
    : k === 'open' ? { open: !v, postUntil: null } : { [k]: !v };
  const msg = { show: ['👁 學生看不到這個欄位了', '👁 學生看得到這個欄位了'], view: ['👥 學生只看到自己的作品', '👥 學生看得到同學的作品'], open: ['✏️ 已關閉張貼', '✏️ 已開放張貼'], react: ['❤️ 已關閉按讚', '❤️ 已開放按讚'], cmt: ['💬 已關閉留言', '💬 已開放留言'] }[k];
  try { await updateDoc(ref(W, 'walls', w.id), d); toast(msg[v ? 0 : 1]); } catch (err) { console.error(err); toast('儲存失敗'); }
}

// 🔗 公開分享連結: a page anyone can open without signing in (for a chairman, a conference demo…)
export const shareUrl = (cid, wid) => new URL(`wall.html?c=${encodeURIComponent(cid)}${wid ? '&w=' + encodeURIComponent(wid) : ''}`, location.href).href;
function shareDialog(W, w) {
  const o = document.createElement('div'); o.className = 'modal wperm';
  const url = shareUrl(W.cid, w.id);
  o.innerHTML = `<div class="card" style="max-width:520px">
    <h3>🔗 公開分享連結：${esc(w.title)}</h3>
    <p class="small muted" style="margin-top:0">開啟後，任何拿到連結的人都不用登入就能看（例如給主任、研討會展示）。只能看，不能張貼、按讚或留言。</p>
    <label class="wp-r"><input type="checkbox" id="shOn" ${w.pub ? 'checked' : ''}> <b>開啟公開連結</b></label>
    <div class="wp-h">要分享哪些作品</div>
    <label class="wp-r"><input type="radio" name="shS" value="all" ${!w.pubStar ? 'checked' : ''}> 這個欄位的全部作品</label>
    <label class="wp-r"><input type="radio" name="shS" value="star" ${w.pubStar ? 'checked' : ''}> 只有 ⭐ 精選作品</label>
    <label class="wp-r"><input type="checkbox" id="shNames" ${w.pubNames === false ? '' : 'checked'}> 顯示學生姓名</label>
    <div class="share-link"><input readonly value="${esc(url)}" id="shUrl"><button data-copy>複製</button><a class="btn" href="${esc(url)}" target="_blank" rel="noopener">開啟</a></div>
    <p class="small muted">整面牆的連結（所有有開啟的欄位）：<a href="${esc(shareUrl(W.cid))}" target="_blank" rel="noopener">${esc(shareUrl(W.cid))}</a></p>
    <p class="small muted">不顯示姓名時，標題裡的姓名和學號也會隱藏。隨時可以回來關掉，關掉後連結就看不到了。</p>
    <div class="row" style="gap:8px;margin-top:14px"><div class="spacer"></div><button data-x>取消</button><button class="primary" data-ok style="padding:9px 28px">儲存</button></div></div>`;
  document.body.appendChild(o);
  const close = () => o.remove();
  o.onclick = e => { if (e.target === o) close(); };
  o.querySelector('[data-x]').onclick = close;
  o.querySelector('[data-copy]').onclick = () => { navigator.clipboard?.writeText(url).then(() => toast('已複製連結'), () => { o.querySelector('#shUrl').select(); toast('請按 Ctrl+C 複製'); }); };
  o.querySelector('[data-ok]').onclick = async () => {
    const d = { pub: o.querySelector('#shOn').checked, pubStar: o.querySelector('input[name=shS]:checked').value === 'star', pubNames: o.querySelector('#shNames').checked, courseName: W.courseName || '' };
    try { await updateDoc(ref(W, 'walls', w.id), d); toast(d.pub ? '🔗 已開啟公開連結' : '已關閉公開連結'); close(); } catch (err) { console.error(err); toast('儲存失敗'); }
  };
}

// title on the public page: names and 學號 removed when the teacher hides names
export function pubTitle(p, w) {
  if (!w || w.pubNames !== false || p.teacher) return p.title || p.name;
  let t = p.title || ''; [p.name, p.studentId].filter(Boolean).forEach(x => t = t.split(x).join(''));
  return t.replace(/^[\s_\-—·]+|[\s_\-—·]+$/g, '') || '作品';
}
// The public page (wall.html): read-only board + 投影播放, no sign-in
export function renderPublic(el, P) {   // P = { walls, posts, courseName }
  const walls = [...P.walls].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || byTime(a, b));
  const clean = pubTitle;
  const card = (p, w) => { const link = safeUrl(p.link), yt = ytId(link);
    return `<div class="wcard ${p.featured ? 'star' : ''}"><div class="wc-head"><span class="wc-av ${p.teacher ? 't' : ''}">${w.pubNames === false && !p.teacher ? '★' : avatar(p.name)}</span><div class="wc-ttl">${p.featured ? '<span class="wc-star">⭐ 精選</span> ' : ''}<b>${esc(clean(p, w))}</b>${w.pubNames === false && !p.teacher ? '' : `<div class="small muted">${esc(p.name)}${p.teacher ? '（老師）' : ''}</div>`}</div></div>
      ${p.image ? `<img class="wc-img" src="${p.image}" loading="lazy" data-lb>` : ''}
      ${link ? `<a class="wc-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${yt ? `<img src="https://img.youtube.com/vi/${yt}/hqdefault.jpg" alt="" loading="lazy">` : ''}<span>🔗 ${esc(host(link))}</span></a>` : ''}
      ${p.text ? `<div class="wc-text">${esc(p.text)}</div>` : ''}</div>`; };
  el.innerHTML = walls.length ? `<div class="wall-board">${walls.map(w => {
    const ps = P.posts.filter(p => p.wid === w.id).sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || byTime(a, b));
    return `<div class="wcol"><div class="wcol-head"><b>${esc(w.title)}</b><div class="spacer"></div><span class="small muted">${ps.length} 件</span></div>${ps.map(p => card(p, w)).join('') || '<div class="wcol-note">還沒有作品</div>'}</div>`;
  }).join('')}</div>` : '<div class="empty"><div class="empty-ic">🔒</div><h3>這個作品牆沒有公開</h3><p class="small muted">請老師在作品牆欄位的 ⋮ →「🔗 公開分享連結」開啟。</p></div>';
  el.querySelectorAll('img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
}


// W = { cid, me: {uid, studentId, name}, teacher, walls, posts, likes, cmts, ui: {open:Set, form, menu}, refresh }
export function renderWall(el, W) {
  const walls = [...W.walls].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || byTime(a, b));
  const ui = W.ui;
  const likesOf = pid => W.likes.filter(l => l.pid === pid);
  const cmtsOf = pid => W.cmts.filter(c => c.pid === pid).sort(byTime);
  const card = p => {
    const mine = p.uid === W.me.uid, canEdit = mine || W.teacher;
    const L = likesOf(p.id), myL = L.find(l => l.uid === W.me.uid), C = cmtsOf(p.id), link = safeUrl(p.link), yt = ytId(link);
    const editing = ui.form && ui.form.pid === p.id;
    if (editing) return formHTML(W, p.wid, p);
    return `<div class="wcard ${p.featured ? 'star' : ''}" data-pid="${p.id}">
      <div class="wc-head"><span class="wc-av ${p.teacher ? 't' : ''}">${avatar(p.name)}</span><div class="wc-ttl">${p.featured ? '<span class="wc-star">⭐ 精選</span> ' : ''}<b>${esc(p.title || p.name)}</b><div class="small muted">${esc(p.name)}${p.teacher ? '（老師）' : ''} · ${fmtTime(p.at)}</div></div>
        ${canEdit ? `<div class="dd"><button class="ghost wc-more" data-wmore>⋮</button><div class="dd-menu right hidden">${mine ? '<button data-wact="edit">編輯</button>' : ''}${W.teacher && !p.teacher ? `<button data-wact="star">${p.featured ? '取消精選' : '⭐ 精選（全班都看得到）'}</button>` : ''}<button data-wact="del">刪除</button></div></div>` : ''}</div>
      ${p.image ? `<img class="wc-img" src="${p.image}" loading="lazy" data-lb>` : ''}
      ${link ? `<a class="wc-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${yt ? `<img src="https://img.youtube.com/vi/${yt}/hqdefault.jpg" alt="" loading="lazy">` : ''}<span>🔗 ${esc(host(link))}</span></a>` : ''}
      ${p.text ? `<div class="wc-text">${esc(p.text)}</div>` : ''}
      ${(() => { const wl = W.walls.find(x => x.id === p.wid) || {}, okL = W.teacher || wallReact(wl), okC = W.teacher || wallCmt(wl);
        return okL || okC ? `<div class="wc-foot">${okL ? `
        <button class="wc-react ${myL && myL.e === 'heart' ? 'on' : ''}" data-like="heart">❤️ ${L.filter(l => l.e === 'heart').length || ''}</button>
        <button class="wc-react ${myL && myL.e === 'clap' ? 'on' : ''}" data-like="clap">👏 ${L.filter(l => l.e === 'clap').length || ''}</button>` : ''}
        <div class="spacer"></div>${okC ? `<button class="wc-react" data-cm>💬 ${C.length}</button>` : ''}</div>` : ''; })()}
      ${ui.open.has(p.id) && (W.teacher || wallCmt(W.walls.find(x => x.id === p.wid) || {})) ? `<div class="wc-cmts">${C.map(c => `<div class="wc-c"><b>${esc(c.name)}${c.teacher ? '（老師）' : ''}</b> <span class="small muted">${fmtTime(c.at)}</span>
          ${c.uid === W.me.uid || W.teacher ? `<a href="#" class="small muted" data-cdel="${c.id}">刪除</a>` : ''}<div>${esc(c.text)}</div></div>`).join('')}
        <div class="row" style="gap:6px;margin-top:6px"><input class="wc-cin" placeholder="新增留言…" maxlength="500"><button class="small primary" data-csend>送出</button></div></div>` : ''}
    </div>`;
  };
  el.innerHTML = (W.teacher ? '' : walls.some(wallShown) ? '' : `<div class="empty"><div class="empty-ic">🖼️</div><h3>${walls.length ? '老師目前沒有開放作品牆' : '還沒有作品牆'}</h3><p class="small muted">${walls.length ? '老師開放後，就會出現在這裡' : '老師建立欄位後，就可以在這裡分享作品'}</p></div>`) +
    `<div class="wall-board">${walls.filter(w => W.teacher || wallShown(w)).map(w => {
      const posts = W.posts.filter(p => p.wid === w.id).sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || byTime(a, b)), open = wallPostOpen(w);
      const canPost = W.teacher || open, hidden = !W.teacher && !wallSeen(w);
      const off = W.teacher && w.show === false;
      return `<div class="wcol ${off ? 'wcol-off' : ''}" data-wid="${w.id}">
        <div class="wcol-head"><b>${esc(w.title)}</b><div class="spacer"></div>
          ${W.teacher ? `<div class="dd"><button class="ghost wc-more" data-cmore>⋮</button><div class="dd-menu right hidden"><button data-colact="share">🔗 公開分享連結</button><button data-colact="rename">重新命名</button><button data-colact="left">← 往左移</button><button data-colact="right">往右移 →</button><button data-colact="del">刪除欄位</button></div></div>` : ''}</div>
        ${W.teacher ? permBar(w) : ''}
        ${W.teacher && W.roster ? (() => {
          const done = new Set(posts.filter(p => !p.teacher).map(p => p.studentId)), n = W.roster.filter(r => done.has(r.studentId)).length;
          return `<button class="wcol-stat" data-stat>已張貼 <b>${n}</b> / ${W.roster.length} ${ui.stat === w.id ? '▴' : '▾'}</button>` +
            (ui.stat === w.id ? `<div class="wcol-roster"><div class="small muted"><i class="dot-a"></i> 已張貼　<i class="dot-n"></i> 未張貼</div>${W.roster.map(r => `<span class="${done.has(r.studentId) ? 'did' : ''}" title="${esc(r.studentId)}">${esc(r.name)}</span>`).join('') || '<span class="muted">還沒有學生</span>'}</div>` : '');
        })() : ''}
        ${canPost ? `<button class="wcol-add" data-add>＋</button>` : '<div class="wcol-note">✏️ 老師目前關閉張貼</div>'}
        ${ui.form && ui.form.wid === w.id && !ui.form.pid ? formHTML(W, w.id) : ''}
        ${hidden ? '<div class="wcol-note">👥 老師目前關閉「看同學的作品」<br>你只看得到自己的作品</div>' : ''}
        ${posts.map(card).join('')}
      </div>`;
    }).join('')}</div>`;
  bind(el, W, walls);
}

function formHTML(W, wid, p) {
  const f = W.ui.form || {};
  const img = f.image !== undefined ? f.image : (p && p.image) || null;
  return `<div class="wcard wform" data-form="${wid}">
    <input class="wf-title" maxlength="100" placeholder="標題" value="${esc(p ? p.title : `${W.me.name}_${W.me.studentId || ''}`.replace(/_$/, ''))}">
    <textarea class="wf-text" rows="3" maxlength="3000" placeholder="說明（選填）">${esc(p ? p.text : '')}</textarea>
    <input class="wf-link" maxlength="500" placeholder="連結（Google 雲端、YouTube、Canva…）" value="${esc(p ? p.link : '')}">
    <label class="wf-photo">📷 ${img ? '換一張照片' : '加照片（選填）'}<input type="file" accept="image/*" class="wf-file" hidden></label>
    ${img ? `<div class="wf-prev"><img src="${img}"><a href="#" class="small" data-noimg>移除照片</a></div>` : ''}
    <div class="row" style="gap:6px;margin-top:8px"><div class="spacer"></div><button class="small" data-fcancel>取消</button><button class="small primary" data-fsave>${p ? '儲存' : '張貼'}</button></div>
  </div>`;
}

function bind(el, W, walls) {
  const ui = W.ui, closeMenus = () => $$('.dd-menu').forEach(m => m.classList.add('hidden'));
  el.querySelectorAll('[data-wmore],[data-cmore]').forEach(b => b.onclick = e => { e.stopPropagation(); const m = b.nextElementSibling, was = !m.classList.contains('hidden'); closeMenus(); m.classList.toggle('hidden', was); });
  el.querySelectorAll('img[data-lb]').forEach(i => i.onclick = () => lightbox(i.src));
  // columns
  el.querySelectorAll('.wcol').forEach(col => {
    const w = walls.find(x => x.id === col.dataset.wid);
    const add = col.querySelector('[data-add]'); if (add) add.onclick = () => { ui.form = { wid: w.id }; W.refresh(); };
    const st = col.querySelector('[data-stat]'); if (st) st.onclick = () => { ui.stat = ui.stat === w.id ? null : w.id; W.refresh(); };
    col.querySelectorAll('[data-sw]').forEach(b => b.onclick = e => { e.stopPropagation(); b.disabled = true; flipSwitch(W, w, b.dataset.sw); });
    col.querySelectorAll('[data-colact]').forEach(b => b.onclick = async e => {
      e.stopPropagation(); closeMenus(); const a = b.dataset.colact;
      try {
        if (a === 'share') return shareDialog(W, w);
        if (a === 'rename') { const t = (prompt('欄位名稱', w.title) || '').trim(); if (t) await updateDoc(ref(W, 'walls', w.id), { title: t.slice(0, 80) }); }
        if (a === 'left' || a === 'right') {
          const i = walls.indexOf(w), j = a === 'left' ? i - 1 : i + 1; if (j < 0 || j >= walls.length) return;
          const order = walls.map(x => x.id); [order[i], order[j]] = [order[j], order[i]];
          const bt = writeBatch(db); order.forEach((id, k) => bt.update(ref(W, 'walls', id), { order: k })); await bt.commit();
        }
        if (a === 'del') {
          const n = W.posts.filter(p => p.wid === w.id).length;
          if (!confirm(`刪除欄位「${w.title}」${n ? `和裡面的 ${n} 件作品` : ''}？`)) return;
          const bt = writeBatch(db); bt.delete(ref(W, 'walls', w.id));
          W.posts.filter(p => p.wid === w.id).forEach(p => { bt.delete(ref(W, 'wposts', p.id)); W.cmts.filter(c => c.pid === p.id).forEach(c => bt.delete(ref(W, 'wcomments', c.id))); W.likes.filter(l => l.pid === p.id).forEach(l => bt.delete(ref(W, 'wlikes', l.id))); });
          await bt.commit(); toast('已刪除欄位');
        }
      } catch (err) { console.error(err); toast('操作失敗'); }
    });
  });
  // form
  const form = el.querySelector('[data-form]');
  if (form) {
    const keep = () => { ui.form.title = form.querySelector('.wf-title').value; ui.form.text = form.querySelector('.wf-text').value; ui.form.link = form.querySelector('.wf-link').value; };
    form.querySelector('.wf-file').onchange = async e => {
      const f = e.target.files[0]; if (!f) return; keep();
      try { ui.form.image = await resizeImage(f, 1200, 450000); W.refresh(); } catch { toast('照片讀取失敗'); }
    };
    const ni = form.querySelector('[data-noimg]'); if (ni) ni.onclick = e => { e.preventDefault(); keep(); ui.form.image = null; W.refresh(); };
    form.querySelector('[data-fcancel]').onclick = () => { ui.form = null; W.refresh(); };
    form.querySelector('[data-fsave]').onclick = async e => {
      const title = form.querySelector('.wf-title').value.trim(), text = form.querySelector('.wf-text').value.trim(), link = form.querySelector('.wf-link').value.trim();
      if (link && !safeUrl(link)) return toast('連結要以 http:// 或 https:// 開頭');
      const old = ui.form.pid ? W.posts.find(p => p.id === ui.form.pid) : null;
      const image = ui.form.image !== undefined ? ui.form.image : (old ? old.image || null : null);
      if (!title && !text && !link && !image) return toast('請至少填一項');
      e.target.disabled = true;
      const data = { wid: form.dataset.form, uid: W.me.uid, studentId: W.me.studentId || '', name: W.me.name, title: title.slice(0, 100), text: text.slice(0, 3000), link: link.slice(0, 500), image, at: old ? old.at : serverTimestamp() };
      if (W.teacher) data.teacher = true;
      if (old && old.featured) data.featured = true;
      try { await setDoc(ref(W, 'wposts', ui.form.pid || newId()), data); ui.form = null; toast(old ? '已儲存' : '已張貼 ✓'); W.refresh(); }
      catch (err) { console.error(err); toast(err.code === 'permission-denied' ? '這個欄位已關閉張貼（或已過截止時間）' : '張貼失敗，照片可能太大'); e.target.disabled = false; }
    };
  }
  // cards
  el.querySelectorAll('.wcard[data-pid]').forEach(c => {
    const p = W.posts.find(x => x.id === c.dataset.pid); if (!p) return;
    c.querySelectorAll('[data-wact]').forEach(b => b.onclick = async e => {
      e.stopPropagation(); closeMenus();
      if (b.dataset.wact === 'edit') { ui.form = { wid: p.wid, pid: p.id }; return W.refresh(); }
      if (b.dataset.wact === 'star') { try { await updateDoc(ref(W, 'wposts', p.id), { featured: !p.featured }); toast(p.featured ? '已取消精選' : '⭐ 已精選，全班都看得到'); } catch (err) { console.error(err); toast('操作失敗'); } return; }
      if (!confirm('刪除這件作品？')) return;
      try {
        const bt = writeBatch(db); bt.delete(ref(W, 'wposts', p.id));
        if (W.teacher) { W.cmts.filter(x => x.pid === p.id).forEach(x => bt.delete(ref(W, 'wcomments', x.id))); W.likes.filter(x => x.pid === p.id).forEach(x => bt.delete(ref(W, 'wlikes', x.id))); }
        await bt.commit(); toast('已刪除');
      } catch (err) { console.error(err); toast('刪除失敗'); }
    });
    c.querySelectorAll('[data-like]').forEach(b => b.onclick = async () => {
      const id = p.id + '_' + W.me.uid, mine = W.likes.find(l => l.id === id);
      try {
        if (mine && mine.e === b.dataset.like) await deleteDoc(ref(W, 'wlikes', id));
        else await setDoc(ref(W, 'wlikes', id), { pid: p.id, uid: W.me.uid, e: b.dataset.like });
      } catch (err) { console.error(err); toast('無法按讚'); }
    });
    const cmb = c.querySelector('[data-cm]'); if (cmb) cmb.onclick = () => { ui.open.has(p.id) ? ui.open.delete(p.id) : ui.open.add(p.id); W.refresh(); };
    const send = c.querySelector('[data-csend]');
    if (send) {
      const inp = c.querySelector('.wc-cin');
      const go = async () => {
        const t = inp.value.trim(); if (!t) return;
        send.disabled = true;
        const d = { pid: p.id, uid: W.me.uid, name: W.me.name, text: t.slice(0, 500), at: serverTimestamp() }; if (W.teacher) d.teacher = true;
        try { await setDoc(ref(W, 'wcomments', newId()), d); } catch (err) { console.error(err); toast('留言失敗'); send.disabled = false; }
      };
      send.onclick = go; inp.onkeydown = e => { if (e.key === 'Enter') go(); };
    }
    c.querySelectorAll('[data-cdel]').forEach(a => a.onclick = async e => { e.preventDefault(); if (confirm('刪除這則留言？')) await deleteDoc(ref(W, 'wcomments', a.dataset.cdel)).catch(err => { console.error(err); toast('刪除失敗'); }); });
  });
}

// ▶ 投影播放: one work at a time, big, for the projector (← → keys, Esc to close)
export function slideshow(W, wid) {
  const walls = [...W.walls].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const list = (wid ? W.posts.filter(p => p.wid === wid) : walls.flatMap(w => W.posts.filter(p => p.wid === w.id).sort(byTime)));
  if (!list.length) return toast('還沒有作品可以播放');
  let i = 0;
  const o = document.createElement('div'); o.className = 'wshow';
  const draw = () => {
    const p = list[i], link = safeUrl(p.link), yt = ytId(link), w = W.walls.find(x => x.id === p.wid);
    o.innerHTML = `<div class="ws-top"><span>${esc(w ? w.title : '')}</span><div class="spacer"></div><span>${i + 1} / ${list.length}</span><button data-x>✕</button></div>
      <div class="ws-body">${p.image ? `<img src="${p.image}">` : yt ? `<img src="https://img.youtube.com/vi/${yt}/maxresdefault.jpg" onerror="this.src='https://img.youtube.com/vi/${yt}/hqdefault.jpg'">` : ''}
        <div class="ws-info"><h1>${esc(W.titleOf ? W.titleOf(p) : p.title || p.name)}</h1>${W.public && w && w.pubNames === false && !p.teacher ? '' : `<div class="ws-name">${esc(p.name)}</div>`}${p.text ? `<p>${esc(p.text)}</p>` : ''}${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">🔗 ${esc(host(link))}</a>` : ''}
        ${W.public ? '' : `<div class="ws-react">❤️ ${W.likes.filter(l => l.pid === p.id && l.e === 'heart').length} 👏 ${W.likes.filter(l => l.pid === p.id && l.e === 'clap').length} 💬 ${W.cmts.filter(c => c.pid === p.id).length}</div>`}</div></div>
      <button class="ws-nav l" data-p>‹</button><button class="ws-nav r" data-n>›</button>`;
    o.querySelector('[data-x]').onclick = close; o.querySelector('[data-p]').onclick = () => { i = (i - 1 + list.length) % list.length; draw(); };
    o.querySelector('[data-n]').onclick = () => { i = (i + 1) % list.length; draw(); };
  };
  const key = e => { if (e.key === 'Escape') close(); if (e.key === 'ArrowRight' || e.key === ' ') { i = (i + 1) % list.length; draw(); } if (e.key === 'ArrowLeft') { i = (i - 1 + list.length) % list.length; draw(); } };
  const close = () => { o.remove(); document.removeEventListener('keydown', key); };
  document.addEventListener('keydown', key); document.body.appendChild(o); draw();
  document.documentElement.requestFullscreen?.().catch(() => {});
}
