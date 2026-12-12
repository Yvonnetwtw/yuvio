// 作品牆 — Padlet-style board shared by the teacher page and the student page.
// Teacher makes columns (walls); students post cards (title, photo, link, text);
// everyone can react (❤️ 👏) and comment. The teacher can project a slideshow.
import { fb, db, $$, esc, toast, fmtTime, toDate, resizeImage, lightbox } from './common.js';
const { doc, collection, setDoc, updateDoc, deleteDoc, serverTimestamp, writeBatch } = fb;
const newId = () => doc(collection(db, '_')).id;
const ref = (W, name, id) => doc(db, 'courses', W.cid, name, id);
const safeUrl = u => (/^https?:\/\//i.test(u || '') ? u : '');
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const ytId = u => { const m = (u || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|embed\/))([\w-]{11})/); return m ? m[1] : ''; };
const byTime = (a, b) => (toDate(a.at) || Date.now()) - (toDate(b.at) || Date.now());
const avatar = name => esc(String(name || '?').slice(0, 1));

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
    return `<div class="wcard" data-pid="${p.id}">
      <div class="wc-head"><span class="wc-av ${p.teacher ? 't' : ''}">${avatar(p.name)}</span><div class="wc-ttl"><b>${esc(p.title || p.name)}</b><div class="small muted">${esc(p.name)}${p.teacher ? '（老師）' : ''} · ${fmtTime(p.at)}</div></div>
        ${canEdit ? `<div class="dd"><button class="ghost wc-more" data-wmore>⋮</button><div class="dd-menu right hidden">${mine ? '<button data-wact="edit">編輯</button>' : ''}<button data-wact="del">刪除</button></div></div>` : ''}</div>
      ${p.image ? `<img class="wc-img" src="${p.image}" loading="lazy" data-lb>` : ''}
      ${link ? `<a class="wc-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${yt ? `<img src="https://img.youtube.com/vi/${yt}/hqdefault.jpg" alt="" loading="lazy">` : ''}<span>🔗 ${esc(host(link))}</span></a>` : ''}
      ${p.text ? `<div class="wc-text">${esc(p.text)}</div>` : ''}
      <div class="wc-foot">
        <button class="wc-react ${myL && myL.e === 'heart' ? 'on' : ''}" data-like="heart">❤️ ${L.filter(l => l.e === 'heart').length || ''}</button>
        <button class="wc-react ${myL && myL.e === 'clap' ? 'on' : ''}" data-like="clap">👏 ${L.filter(l => l.e === 'clap').length || ''}</button>
        <div class="spacer"></div><button class="wc-react" data-cm>💬 ${C.length}</button></div>
      ${ui.open.has(p.id) ? `<div class="wc-cmts">${C.map(c => `<div class="wc-c"><b>${esc(c.name)}${c.teacher ? '（老師）' : ''}</b> <span class="small muted">${fmtTime(c.at)}</span>
          ${c.uid === W.me.uid || W.teacher ? `<a href="#" class="small muted" data-cdel="${c.id}">刪除</a>` : ''}<div>${esc(c.text)}</div></div>`).join('')}
        <div class="row" style="gap:6px;margin-top:6px"><input class="wc-cin" placeholder="新增留言…" maxlength="500"><button class="small primary" data-csend>送出</button></div></div>` : ''}
    </div>`;
  };
  el.innerHTML = (W.teacher ? '' : walls.length ? '' : '<div class="empty"><div class="empty-ic">🖼️</div><h3>還沒有作品牆</h3><p class="small muted">老師建立欄位後，就可以在這裡分享作品</p></div>') +
    `<div class="wall-board">${walls.map(w => {
      const posts = W.posts.filter(p => p.wid === w.id).sort(byTime), open = w.open !== false;
      const canPost = W.teacher || open;
      return `<div class="wcol" data-wid="${w.id}">
        <div class="wcol-head"><b>${esc(w.title)}</b>${open ? '' : ' <span class="small" title="已關閉張貼">🔒</span>'}<div class="spacer"></div>
          ${W.teacher ? `<div class="dd"><button class="ghost wc-more" data-cmore>⋮</button><div class="dd-menu right hidden"><button data-colact="rename">重新命名</button><button data-colact="toggle">${open ? '關閉張貼' : '開放張貼'}</button><button data-colact="left">← 往左移</button><button data-colact="right">往右移 →</button><button data-colact="del">刪除欄位</button></div></div>` : ''}</div>
        ${W.teacher && W.roster ? (() => {
          const done = new Set(posts.filter(p => !p.teacher).map(p => p.studentId)), n = W.roster.filter(r => done.has(r.studentId)).length;
          return `<button class="wcol-stat" data-stat>已張貼 <b>${n}</b> / ${W.roster.length} ${ui.stat === w.id ? '▴' : '▾'}</button>` +
            (ui.stat === w.id ? `<div class="wcol-roster"><div class="small muted"><i class="dot-a"></i> 已張貼　<i class="dot-n"></i> 未張貼</div>${W.roster.map(r => `<span class="${done.has(r.studentId) ? 'did' : ''}" title="${esc(r.studentId)}">${esc(r.name)}</span>`).join('') || '<span class="muted">還沒有學生</span>'}</div>` : '');
        })() : ''}
        ${canPost ? `<button class="wcol-add" data-add>＋</button>` : '<div class="small muted" style="text-align:center;padding:6px">已關閉張貼</div>'}
        ${ui.form && ui.form.wid === w.id && !ui.form.pid ? formHTML(W, w.id) : ''}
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
    col.querySelectorAll('[data-colact]').forEach(b => b.onclick = async e => {
      e.stopPropagation(); closeMenus(); const a = b.dataset.colact;
      try {
        if (a === 'rename') { const t = (prompt('欄位名稱', w.title) || '').trim(); if (t) await updateDoc(ref(W, 'walls', w.id), { title: t.slice(0, 80) }); }
        if (a === 'toggle') await updateDoc(ref(W, 'walls', w.id), { open: w.open === false });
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
      try { await setDoc(ref(W, 'wposts', ui.form.pid || newId()), data); ui.form = null; toast(old ? '已儲存' : '已張貼 ✓'); W.refresh(); }
      catch (err) { console.error(err); toast(err.code === 'permission-denied' ? '這個欄位已關閉張貼' : '張貼失敗，照片可能太大'); e.target.disabled = false; }
    };
  }
  // cards
  el.querySelectorAll('.wcard[data-pid]').forEach(c => {
    const p = W.posts.find(x => x.id === c.dataset.pid); if (!p) return;
    c.querySelectorAll('[data-wact]').forEach(b => b.onclick = async e => {
      e.stopPropagation(); closeMenus();
      if (b.dataset.wact === 'edit') { ui.form = { wid: p.wid, pid: p.id }; return W.refresh(); }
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
    c.querySelector('[data-cm]').onclick = () => { ui.open.has(p.id) ? ui.open.delete(p.id) : ui.open.add(p.id); W.refresh(); };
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
        <div class="ws-info"><h1>${esc(p.title || p.name)}</h1><div class="ws-name">${esc(p.name)}</div>${p.text ? `<p>${esc(p.text)}</p>` : ''}${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">🔗 ${esc(host(link))}</a>` : ''}
        <div class="ws-react">❤️ ${W.likes.filter(l => l.pid === p.id && l.e === 'heart').length} 👏 ${W.likes.filter(l => l.pid === p.id && l.e === 'clap').length} 💬 ${W.cmts.filter(c => c.pid === p.id).length}</div></div></div>
      <button class="ws-nav l" data-p>‹</button><button class="ws-nav r" data-n>›</button>`;
    o.querySelector('[data-x]').onclick = close; o.querySelector('[data-p]').onclick = () => { i = (i - 1 + list.length) % list.length; draw(); };
    o.querySelector('[data-n]').onclick = () => { i = (i + 1) % list.length; draw(); };
  };
  const key = e => { if (e.key === 'Escape') close(); if (e.key === 'ArrowRight' || e.key === ' ') { i = (i + 1) % list.length; draw(); } if (e.key === 'ArrowLeft') { i = (i - 1 + list.length) % list.length; draw(); } };
  const close = () => { o.remove(); document.removeEventListener('keydown', key); };
  document.addEventListener('keydown', key); document.body.appendChild(o); draw();
  document.documentElement.requestFullscreen?.().catch(() => {});
}
