import * as fb from './vendor/firebase.js';

const cfg = window.YUVIO_CONFIG || {};
export const configured = cfg.firebase && cfg.firebase.apiKey && !/PASTE/.test(cfg.firebase.apiKey);
export const app = fb.initializeApp(configured ? cfg.firebase : { apiKey: 'demo', projectId: 'demo-yuvio', authDomain: 'localhost' });
export const auth = fb.getAuth(app);
export const db = fb.getFirestore(app);
if (cfg.emulator) {
  fb.connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
  fb.connectFirestoreEmulator(db, 'localhost', 8080);
}
export { fb };

export const $ = s => document.querySelector(s);
export const $$ = s => [...document.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const TYPE_LABEL = { single: '單選題', multi: '複選題', text: '簡答題', image: '拍照上傳', quiz: '計分考卷', peer: '同儕互評', survey: '題組／問卷' };
export const LETTERS = 'ABCDEFGHIJ';

export function toast(msg, ms = 2400) {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}
export function toDate(v) {
  if (!v) return null;
  if (v.toDate) return v.toDate();
  return new Date(v);
}
export function fmtTime(v) {
  const d = toDate(v); if (!d) return '';
  return d.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}
export function isoTime(v) { const d = toDate(v); return d ? d.toISOString() : ''; }

// Shrink a photo before saving. Firestore documents must stay under 1 MB,
// so we aim for ≤ ~600 KB (usually 100–250 KB at 1000 px).
export function resizeImage(file, max = 1000, maxLen = 600000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let size = max, q = 0.72, out;
      for (let i = 0; i < 6; i++) {
        const scale = Math.min(1, size / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        out = c.toDataURL('image/jpeg', q);
        if (out.length < maxLen) return resolve(out);
        size = Math.round(size * 0.8); q = Math.max(0.5, q - 0.06);
      }
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('無法讀取圖片')); };
    img.src = url;
  });
}
export function lightbox(src) {
  const lb = $('#lightbox'); if (!lb) return;
  lb.querySelector('img').src = src; lb.classList.remove('hidden');
  lb.onclick = () => lb.classList.add('hidden');
}
export function barsHTML(options, counts, total, correct, showCorrect) {
  return '<div class="bars">' + options.map((o, i) => {
    const n = counts[i] || 0, pct = total ? Math.round(n * 100 / total) : 0;
    const ok = showCorrect && (correct || []).includes(i);
    return `<div class="bar ${ok ? 'correct' : ''}"><div class="lab"><b>${LETTERS[i]}.</b> ${esc(o)}</div><div class="track"><div class="fill" style="width:${pct}%"></div></div><div class="num">${n}（${pct}%）</div></div>`;
  }).join('') + '</div>';
}
export function notConfiguredHTML() {
  return `<div class="card" style="max-width:560px;margin:60px auto"><h2>YUVIO 尚未設定</h2>
  <p>請打開 <code>config.js</code>，貼上 Firebase 的設定（firebaseConfig），再重新上傳到 GitHub。</p>
  <p class="muted small">詳細步驟請看 SETUP.md。</p></div>`;
}
