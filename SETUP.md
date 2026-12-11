# YUVIO — Setup Guide (GitHub Pages + Firebase, free)

When you're done, YUVIO lives at `https://<your-github-name>.github.io/yuvio/`. It is always online, needs no server, and costs **US$0** (Firebase free "Spark" plan, no credit card).

- **Teacher page:** `https://<your-github-name>.github.io/yuvio/` (sign in with Google)
- **Student page:** students reach it by scanning the QR code. No account is needed.

Setup takes about 15 minutes, once. You need: a Google account and a GitHub account (free, at https://github.com/signup).

---

## Part 1 — Firebase (the database), about 8 minutes

1. Go to **https://console.firebase.google.com** and sign in with your Google account.
2. Click **Create a project** (建立專案). Name it `yuvio`. You can turn Google Analytics **off**, then click **Create**.
3. **Turn on sign-in:**
   - Left menu → **Build → Authentication** → **Get started**.
   - Under **Sign-in method**, enable **Google** (pick your email as support email) → Save.
   - Also enable **Anonymous** (匿名) → Save. Students use this; it's invisible to them.
4. **Create the database:**
   - Left menu → **Build → Firestore Database** → **Create database**.
   - Location: **asia-east1 (Taiwan)**. Start in **production mode** → Create.
5. **Paste the security rules:**
   - In Firestore, open the **Rules** tab.
   - Delete everything there, and paste the whole content of `firestore.rules` from the YUVIO folder.
   - On the line `function teacherEmails() { return ['your.name@gmail.com']; }`, replace the email with **your** Google email, in lower case. To add another teacher: `['a@gmail.com', 'b@cnu.edu.tw']`.
   - Click **Publish**.
6. **Get the settings for config.js:**
   - Click the ⚙️ gear (top left) → **Project settings** → scroll to **Your apps** → click the **`</>`** (Web) icon.
   - App nickname: `yuvio`. Do **not** tick Firebase Hosting → **Register app**.
   - Copy the values shown in `const firebaseConfig = { ... }`.
   - Open `config.js` in Notepad and paste each value (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`) in place of `PASTE_HERE`. Save.

> These Firebase settings are not secret. They're meant to be public in web pages. The security rules from step 5 are what protect the data.

## Part 2 — GitHub Pages (the website), about 5 minutes

1. Sign in at **https://github.com** → top right **+** → **New repository**.
   - Repository name: `yuvio`, set to **Public**, then **Create repository**.
2. On the new repo page click **uploading an existing file**.
   - Drag in **everything inside** the YUVIO folder: `index.html`, `s.html`, `config.js` (the edited one), `common.js`, `teacher.js`, `student.js`, `style.css`, `firestore.rules`, `SETUP.md`, `.nojekyll`, and the **`vendor` folder**.
   - Click **Commit changes**.
   - Tip: Windows hides `.nojekyll`. If you can't see it, skip it; YUVIO works without it.
3. Repo → **Settings** → **Pages** (left menu) → Source: **Deploy from a branch** → Branch: **main**, folder **/ (root)** → Save.
4. Wait 1–2 minutes. The page shows your address: `https://<your-github-name>.github.io/yuvio/`

## Part 3 — Allow Google sign-in on that address, 1 minute

1. Back in Firebase → **Authentication** → **Settings** tab → **Authorized domains** → **Add domain**.
2. Add `<your-github-name>.github.io` (just the domain, without `https://` or `/yuvio`) → Add.

## Part 4 — Try it

1. Open `https://<your-github-name>.github.io/yuvio/` → **使用 Google 帳號登入**.
2. **＋ 新增課程** → **＋ 新題目** → **▶ 開始作答** → **投影模式**.
3. Scan the QR with your phone, enter a test 學號/姓名, and answer. The result appears on the computer immediately.

Done. 🎉

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Page says **"YUVIO 尚未設定"** | `config.js` still has `PASTE_HERE`. Paste the Firebase values (Part 1, step 6) and upload `config.js` again. |
| Google sign-in error `auth/unauthorized-domain` | Do Part 3. |
| Signed in, but "無法讀取課程" / "沒有權限" | The email in `firestore.rules` doesn't match the Google account you signed in with. Fix it in Firestore → Rules → Publish. |
| Students get "無法連線" | Anonymous sign-in isn't enabled (Part 1, step 3). |
| Changed a file but the site didn't update | GitHub Pages takes 1–2 minutes. Then press Ctrl+F5 to refresh. |

## Updating YUVIO later
Upload the new files to the same GitHub repo (they replace the old ones). Keep **your** `config.js`; don't overwrite it with a blank one.

## Costs and limits (free Spark plan)
- Free each day: 50,000 reads and 20,000 writes. Free storage: 1 GB.
- A class of 50 students answering 20 questions uses only a few thousand.
- Photos are shrunk to about 1000 px (usually 100–250 KB each). 1 GB holds roughly 3,000–7,000 photos. When it fills up, download each old course's JSON, then delete the course.
- If a limit is ever reached, Firebase pauses until the daily reset (about 3–4 pm Taiwan time). **It never charges you**, because there's no card on the Spark plan.
- To check usage: Firebase console → Firestore → **Usage**.

## Backups
In each course: **匯出與設定 → 下載 JSON** gives a full backup (including photos). **下載 CSV** opens in Excel for grading. Do this at the end of each semester.

## Privacy note
- Student answers are stored in **your** Firebase project (Google Cloud, Taiwan region).
- Only teacher emails listed in the rules can see courses.
- Students can only see the current question and their own answers. Correct answers stay hidden until you press 公布結果.

## Files
```
index.html, teacher.js   teacher dashboard
s.html, student.js       student phone page (s.html?c=CODE)
common.js, style.css     shared code and styles
config.js                YOUR Firebase settings (edit once)
firestore.rules          security rules (paste into Firebase console)
vendor/                  Firebase SDK + QR code library (don't edit)
```
