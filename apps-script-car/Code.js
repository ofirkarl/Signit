/**
 * הסכמי רכב מצלמה – מערכת חתימה עצמאית
 * קובץ שרת (Google Apps Script). אין צורך לשנות כאן כלום.
 */

const ROOT_NAME = 'הסכמי רכב מצלמה';
const PROPS = PropertiesService.getScriptProperties();

/* ---------- כניסה ---------- */
/* הממשק כולו נמצא ב-Signit. כתובת ה-/exec מחזירה רק דפי מעבר קטנים:
   - קישור חתימה ישן (?id=&t=): מעבר לאותו הסכם ב-Signit.
   - כל כתובת אחרת (למשל הקישור הפרטי ?k=): "הסכמי הרכב עברו ל-Signit". המפתח לא מוצג בדף.
   התקנה ראשונה (אין עדיין OWNER_KEY): מריצים את setup() מעורך ה-Apps Script ומעתיקים את הקישור הפרטי מהיומן. */
function doGet(e) {
  const p = (e && e.parameter) || {};
  const ok = v => /^[\w-]{1,64}$/.test(String(v || ''));
  if (p.id && ok(p.id) && ok(p.t) && depId_()) {
    return movedPage_(SIGNIT_URL + '?c=' + depId_() + '&id=' + p.id + '&t=' + p.t,
      'הסכם השאלת רכב לחתימה', 'ההסכם נפתח באפליקציה Signit. לחצו על הכפתור כדי לצפות בו ולחתום.', 'פתיחת ההסכם');
  }
  return movedPage_(SIGNIT_URL + '#car', 'הסכמי הרכב עברו ל-Signit',
    'הניהול והחתימה על הסכמי הרכב נמצאים עכשיו באפליקציה Signit.', 'פתיחת Signit');
}
function movedPage_(url, title, text, btn) {
  const u = html_(url);
  const h = '<!doctype html><html lang="he" dir="rtl"><head><base target="_top"><meta charset="utf-8">' +
    '<style>body{font-family:Arial,sans-serif;background:#F4F5F7;color:#1B2430;margin:0;padding:40px 20px;text-align:center}' +
    '.c{max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:26px 20px;box-shadow:0 2px 10px rgba(0,0,0,.06)}' +
    'h1{font-size:21px;margin:0 0 10px}p{color:#5B6675;margin:0 0 20px;line-height:1.5}' +
    'a{display:block;background:#1B2430;color:#fff;text-decoration:none;padding:14px;border-radius:12px;font-weight:bold;font-size:17px}</style></head>' +
    '<body><div class="c"><h1>' + html_(title) + '</h1><p>' + html_(text) + '</p><a href="' + u + '">' + html_(btn) + '</a></div>' +
    '<script>try{window.top.location.replace(' + JSON.stringify(url) + ')}catch(e){}</script></body></html>';
  return HtmlService.createHtmlOutput(h).setTitle('Signit')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* התקנה ראשונה: יוצר מפתח בעלים ותיקיות, ורושם ביומן את הקישור הפרטי להדבקה בהגדרות של Signit */
function setup() {
  let key = PROPS.getProperty('OWNER_KEY');
  if (!key) { key = Utilities.getUuid().replace(/-/g, ''); PROPS.setProperty('OWNER_KEY', key); }
  folders_();
  Logger.log('הקישור הפרטי: ' + appUrl_() + '?k=' + key);
}

/* ---------- JSON (לממשק ב-Signit): POST עם {fn, args}, תשובה {ok, result} או {ok:false, error} ---------- */
function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    const fn = API[req.fn];
    if (!fn) throw new Error('פעולה לא מוכרת');
    out = { ok: true, result: fn.apply(null, req.args || []) };
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

const API = {
  ping: ping, ownerInit: ownerInit, saveSettings: saveSettings, createContract: createContract,
  uploadPhoto: uploadPhoto, uploadPhotos: uploadPhotos, sharePhotos: sharePhotos, uploadAsset: uploadAsset,
  listContracts: listContracts, deleteContract: deleteContract,
  getSign: getSign, listPhotos: listPhotos, getImage: getImage, submitSign: submitSign,
  listCustomers: listCustomers, deleteCustomer: deleteCustomer,
  getPdf: getPdf, markWaSent: markWaSent, diagEcho: diagEcho,
  photoUpload: photoUpload, photosDone: photosDone, driveCleanup: driveCleanup,
  getContract: getContract, updateContract: updateContract
};

/* ---------- שליחת ה-PDF בוואטסאפ מהטלפון של הבעלים ---------- */
function getPdf(k, id) {
  checkKey_(k);
  const rec = loadRec_(id).rec;
  if (!rec.pdfId) throw new Error('ההסכם עוד לא נחתם');
  const b = DriveApp.getFileById(rec.pdfId).getBlob();
  return { name: b.getName(), dataUrl: 'data:application/pdf;base64,' + Utilities.base64Encode(b.getBytes()) };
}
function markWaSent(k, id) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const x = loadRec_(id);
    x.rec.waSent = true;
    x.rec.waSentAt = new Date().toISOString();
    writeRec_(x); indexPut_(x.rec);
  } finally { lock.releaseLock(); }
  return listContracts(k);
}

/* ---------- מאגר לקוחות (חברות ההפקה) ----------
   customers.json בתיקיית נתוני המערכת. מזהה לקוח: ח.פ (ספרות בלבד), ואם אין ח.פ, השם. */
function custName_(v) { return String(v || '').trim().replace(/\s+/g, ' '); }
function custKey_(c) {
  const hp = String(c.hp || '').replace(/\D/g, '');
  return hp ? 'hp:' + hp : 'n:' + custName_(c.to).toLowerCase();
}
function customers_(f) {
  const list = readJson_((f || folders_()).data, 'customers.json') || [];
  return list.sort((a, b) => String(b.lastUsed || '').localeCompare(String(a.lastUsed || '')));
}
/* מוסיף או מעדכן לקוח. בלי נעילה: מי שקורא לה אחראי לנעילה. */
function upsertCustomer_(c) {
  const to = custName_(c.to), hp = String(c.hp || '').trim();
  if (!to && !hp.replace(/\D/g, '')) return null;
  const f = folders_(), list = customers_(f), key = custKey_({ to: to, hp: hp });
  let cur = list.find(x => x.key === key);
  if (!cur && key.indexOf('hp:') === 0) {           // לקוח שנשמר קודם בלי ח.פ
    const nk = 'n:' + to.toLowerCase();
    cur = list.find(x => x.key === nk);
    if (cur) cur.key = key;
  }
  if (!cur) { cur = { key: key }; list.push(cur); }
  if (to) cur.to = to;
  if (hp) cur.hp = hp;
  if (c.phone) cur.phone = String(c.phone).trim();
  if (c.signer) cur.signer = c.signer;
  cur.lastUsed = new Date().toISOString();
  writeJson_(f.data, 'customers.json', list);
  return customers_(f);
}
function listCustomers(k) { checkKey_(k); return customers_(); }
function deleteCustomer(k, key) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const f = folders_();
    writeJson_(f.data, 'customers.json', customers_(f).filter(x => x.key !== key));
    return customers_(f);
  } finally { lock.releaseLock(); }
}

function ping(k) {
  checkKey_(k);
  return { app: 'Signit Car', email: Session.getEffectiveUser().getEmail() };
}

let APPURL_ = null;
function appUrl_() { return APPURL_ || (APPURL_ = ScriptApp.getService().getUrl()); }

/* ---------- קישורים למסך החתימה ב-Signit ---------- */
const SIGNIT_URL = 'https://ofirkarl.github.io/Signit/';
function depId_(c) {                                  // מזהה הפריסה: מה-Signit של החותם (c), ואם אין, מכתובת השירות
  if (c && /^[\w-]+$/.test(String(c))) return String(c);
  const m = String(appUrl_() || '').match(/\/macros\/s\/([\w-]+)\/exec/);
  return m ? m[1] : '';
}
/* קישור החתימה של הסכם. אם אין מזהה פריסה (למשל בהרצה מ-/dev), נשאר הקישור הישן. */
function signUrl_(rec, c) {
  const d = depId_(c);
  return d ? SIGNIT_URL + '?c=' + d + '&id=' + rec.id + '&t=' + rec.token : appUrl_() + '?id=' + rec.id + '&t=' + rec.token;
}
function html_(v) { return String(v == null ? '' : v).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]); }

/* עד max תמונות רכב של ההסכם, במרווחים שווים מתוך הסדרה, בגודל כולל של עד maxBytes */
function emailPhotos_(rec, max, maxBytes) {
  try {
    if (!rec.folderId) return [];
    const it = DriveApp.getFolderById(rec.folderId).getFoldersByName('תמונות הרכב');
    if (!it.hasNext()) return [];
    const files = [];
    const fi = it.next().getFiles();
    while (fi.hasNext()) files.push(fi.next());
    files.sort((a, b) => a.getName() < b.getName() ? -1 : 1);
    const n = files.length, k = Math.min(max, n), pick = [];
    for (let i = 0; i < k; i++) {
      const idx = k === 1 ? 0 : Math.round(i * (n - 1) / (k - 1));
      if (pick.indexOf(idx) < 0) pick.push(idx);
    }
    const out = [];
    let total = 0;
    pick.forEach(idx => {
      const b = files[idx].getBlob(), size = b.getBytes().length;
      if (total + size <= maxBytes) { out.push(b); total += size; }
    });
    return out;
  } catch (err) { return []; }
}

function checkKey_(k) {
  if (!k || k !== PROPS.getProperty('OWNER_KEY')) throw new Error('אין הרשאה');
}

/* ---------- תיקיות ונתונים ---------- */
let F_ = null;                                         // התיקיות, פעם אחת בכל בקשה
function folders_() {
  if (F_) return F_;
  let rootId = PROPS.getProperty('ROOT_ID');
  let root;
  try { root = rootId && DriveApp.getFolderById(rootId); } catch (err) { root = null; }
  if (!root) {
    root = DriveApp.createFolder(ROOT_NAME);
    PROPS.setProperty('ROOT_ID', root.getId());
  }
  const sub = (prop, name) => {
    const id = PROPS.getProperty(prop);
    try { if (id) return DriveApp.getFolderById(id); } catch (err) {}
    const f = root.createFolder(name);
    PROPS.setProperty(prop, f.getId());
    return f;
  };
  F_ = { root: root, data: sub('DATA_ID', 'נתוני מערכת (לא לגעת)'), signed: sub('SIGNED_ID', 'הסכמים חתומים') };
  return F_;
}
/* תיקיית "ממתינים לחתימה" בתוך תיקיית נתוני המערכת: שם נמצאות התיקיות של הסכמים שעוד לא נחתמו.
   ב"הסכמים חתומים" יש רק הסכמים חתומים שנמצאים ברשימה (שלב 14). */
let PEND_ = null;
function pendingFolder_() {
  if (PEND_) return PEND_;
  const id = PROPS.getProperty('PENDING_ID');
  try { if (id) return (PEND_ = DriveApp.getFolderById(id)); } catch (err) {}
  PEND_ = folders_().data.createFolder('ממתינים לחתימה');
  PROPS.setProperty('PENDING_ID', PEND_.getId());
  return PEND_;
}
const parentIds_ = item => { const out = [], it = item.getParents(); while (it.hasNext()) out.push(it.next().getId()); return out; };

/* ---------- קבצי ההסכמים ואינדקס ההסכמים (מהירות) ----------
   כל הסכם הוא c_<id>.json בתיקיית הנתונים. מזהה הקובץ נשמר ב-Script Property בשם C_<id>,
   כך שלא מחפשים אותו לפי שם (חיפוש שהולך ונהיה איטי ככל שיש יותר הסכמים).
   contracts.json מחזיק תקציר של כל ההסכמים, כדי שרשימת ההסכמים תיקרא מקובץ אחד.
   כל שינוי בו נעשה בתוך הנעילה (LockService). "רענון" ברשימה בונה אותו מחדש מהקבצים. */
function recFile_(id) {
  const fid = PROPS.getProperty('C_' + id);
  if (fid) {
    try { const file = DriveApp.getFileById(fid); if (!file.isTrashed()) return file; } catch (err) {}
  }
  const it = folders_().data.getFilesByName('c_' + id + '.json');
  if (!it.hasNext()) return null;
  const file = it.next();
  PROPS.setProperty('C_' + id, file.getId());
  return file;
}
function writeRec_(x) { x.file.setContent(JSON.stringify(x.rec)); }
function summary_(r) {
  return {
    id: r.id, token: r.token, type: r.type, to: r.f.to, from: r.f.from, until: r.f.until, phone: r.f.phone,
    status: r.status, createdAt: r.createdAt, signedAt: r.signedAt || '', updatedAt: r.updatedAt || '',
    signer: r.signer ? r.signer.name : '', pdfUrl: r.pdfUrl || '', photoCount: r.photoCount || 0, folderId: r.folderId || '',
    deliver: r.signer ? (r.signer.deliver || '') : '', waPhone: r.signer ? (r.signer.waPhone || '') : '', waSent: !!r.waSent
  };
}
function indexFile_() {
  const fid = PROPS.getProperty('CIDX_ID');
  if (fid) { try { const file = DriveApp.getFileById(fid); if (!file.isTrashed()) return file; } catch (err) {} }
  return null;
}
function readIndex_() {
  const file = indexFile_();
  if (file) { try { return JSON.parse(file.getBlob().getDataAsString('UTF-8')); } catch (err) {} }
  return rebuildIndex_();
}
function saveIndex_(list) {
  const body = JSON.stringify(list), file = indexFile_();
  if (file) file.setContent(body);
  else PROPS.setProperty('CIDX_ID', folders_().data.createFile('contracts.json', body, 'application/json').getId());
}
/* בונה את האינדקס מחדש מכל קבצי ההסכמים (איטי, כמו הרשימה הישנה). רץ בפעם הראשונה וב"רענון". */
function rebuildIndex_() {
  const list = [], props = {}, it = folders_().data.getFiles();
  while (it.hasNext()) {
    const file = it.next(), m = file.getName().match(/^c_(.+)\.json$/);
    if (!m) continue;
    try { list.push(summary_(JSON.parse(file.getBlob().getDataAsString('UTF-8')))); props['C_' + m[1]] = file.getId(); } catch (err) {}
  }
  PROPS.setProperties(props);
  saveIndex_(list);
  return list;
}
function indexPut_(rec) {
  const list = readIndex_().filter(x => x.id !== rec.id);
  list.push(summary_(rec));
  saveIndex_(list);
}

function readJson_(folder, name) {
  const it = folder.getFilesByName(name);
  return it.hasNext() ? JSON.parse(it.next().getBlob().getDataAsString('UTF-8')) : null;
}
function writeJson_(folder, name, obj) {
  const it = folder.getFilesByName(name);
  const body = JSON.stringify(obj);
  if (it.hasNext()) it.next().setContent(body);
  else folder.createFile(name, body, 'application/json');
}

function dataUrlToBlob_(dataUrl, name) {
  const m = String(dataUrl).match(/^data:([^;]+);base64,(.*)$/);
  if (!m) throw new Error('קובץ לא תקין');
  return Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name);
}
function fileToDataUrl_(id) {
  const b = DriveApp.getFileById(id).getBlob();
  return 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes());
}

function settings_() {
  const f = folders_();
  return readJson_(f.data, 'settings.json') || {};
}

/* ---------- בעל הרכב ---------- */
function ownerInit(k) {
  checkKey_(k);
  const s = settings_();
  if (s.sigFileId) { try { s.sigDataUrl = fileToDataUrl_(s.sigFileId); } catch (err) {} }
  if (!s.email) s.email = Session.getEffectiveUser().getEmail();
  let customers = [];
  try { customers = customers_(); } catch (err) {}
  return { settings: s, contracts: listContracts(k), folderUrl: folders_().root.getUrl(), customers: customers };
}

function saveSettings(k, s) {
  checkKey_(k);
  const f = folders_();
  const old = readJson_(f.data, 'settings.json') || {};
  if (s.sigDataUrl && s.sigDataUrl.indexOf('data:') === 0) {
    if (old.sigFileId) { try { DriveApp.getFileById(old.sigFileId).setTrashed(true); } catch (err) {} }
    s.sigFileId = f.data.createFile(dataUrlToBlob_(s.sigDataUrl, 'owner_signature.png')).getId();
  } else {
    s.sigFileId = old.sigFileId;
  }
  delete s.sigDataUrl;
  writeJson_(f.data, 'settings.json', s);
  return true;
}

/* עריכת הסכם שנשלח ועוד לא נחתם (שלב 15) */
function getContract(k, id) {
  checkKey_(k);
  const r = loadRec_(id).rec;
  return { id: r.id, type: r.type, f: r.f, clauses: r.clauses, damages: r.damages || [], status: r.status, photoCount: r.photoCount || 0 };
}
/* שומר את השינויים ויוצר קוד חדש לקישור. הקוד הישן נשמר ב-oldTokens, כך שמי שפותח את הקישור הישן רואה "ההסכם עודכן".
   ההסכם נשאר אותו הסכם: אותו מזהה, אותה תיקייה ואותן תמונות. */
function updateContract(k, id, rec) {
  checkKey_(k);
  let customers = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const x = loadRec_(id), r = x.rec;
    if (r.status === 'signed') throw new Error('ההסכם כבר נחתם, ואי אפשר לערוך אותו. אפשר ליצור הסכם חדש.');
    ['type', 'f', 'clauses', 'damages', 'header', 'ownerName'].forEach(key => { if (rec && rec[key] !== undefined) r[key] = rec[key]; });
    r.oldTokens = (r.oldTokens || []).concat(r.token).slice(-20);
    r.token = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    r.updatedAt = new Date().toISOString();
    if (r.folderId) {                                 // שם התיקייה עוקב אחרי התאריך והלקוח
      const safe = v => String(v || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
      try { DriveApp.getFolderById(r.folderId).setName((r.f.from || '') + ' - ' + safe(r.f.to)); } catch (err) {}
    }
    writeRec_(x); indexPut_(r);
    try { customers = upsertCustomer_({ to: r.f.to, hp: r.f.hp, phone: r.f.phone }); } catch (err) {}
    return { id: r.id, url: signUrl_(r), customers: customers };
  } finally { lock.releaseLock(); }
}

function createContract(k, rec, photos) {
  checkKey_(k);
  const f = folders_();
  rec.id = Utilities.getUuid().slice(0, 8);
  rec.token = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  rec.status = 'pending';
  rec.createdAt = new Date().toISOString();
  rec.photoCount = 0;
  rec.folderId = contractFolder_(rec).getId();
  let customers = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const file = f.data.createFile('c_' + rec.id + '.json', JSON.stringify(rec), 'application/json');
    PROPS.setProperty('C_' + rec.id, file.getId());
    indexPut_(rec);
    try { customers = upsertCustomer_({ to: rec.f.to, hp: rec.f.hp, phone: rec.f.phone }); } catch (err) {} // תקלה במאגר הלקוחות לא מפילה את יצירת ההסכם
  } finally { lock.releaseLock(); }
  return { id: rec.id, url: signUrl_(rec), customers: customers };
}

/* תיקייה לכל השכרה: הסכם חתום, רישיון ותמונות הרכב */
function contractFolder_(rec) {
  if (rec.folderId) { try { return DriveApp.getFolderById(rec.folderId); } catch (err) {} }
  const safe = v => String(v || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
  const name = (rec.f.from || '') + ' - ' + safe(rec.f.to);
  const folder = (rec.status === 'signed' ? folders_().signed : pendingFolder_()).createFolder(name);
  rec.folderId = folder.getId();
  return folder;
}
/* תיקיית התמונות. המזהה נשמר ב-rec.photosFolderId (נכתב לקובץ בפעם הבאה שהקורא שומר את ההסכם). */
function photosFolder_(rec) {
  if (rec.photosFolderId) { try { return DriveApp.getFolderById(rec.photosFolderId); } catch (err) {} }
  const parent = contractFolder_(rec);
  const it = parent.getFoldersByName('תמונות הרכב');
  const folder = it.hasNext() ? it.next() : parent.createFolder('תמונות הרכב');
  rec.photosFolderId = folder.getId();
  return folder;
}
function loadRec_(id) {
  const file = recFile_(String(id || ''));
  if (!file) throw new Error('ההסכם לא נמצא. ייתכן שהוא בוטל');
  return { f: folders_(), file: file, rec: JSON.parse(file.getBlob().getDataAsString('UTF-8')) };
}

function uploadPhoto(k, id, dataUrl) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const x = loadRec_(id);
    const n = (x.rec.photoCount || 0) + 1;
    photosFolder_(x.rec).createFile(dataUrlToBlob_(dataUrl, 'רכב ' + String(n).padStart(2, '0') + '.jpg'));
    x.rec.photoCount = n;
    writeRec_(x); indexPut_(x.rec);
    return n;
  } finally { lock.releaseLock(); }
}

/* כמה תמונות בבקשה אחת. אם מנה נשלחה שוב אחרי ניתוק (והשרת כבר שמר חלק ממנה), מדלגים על מה שכבר נשמר, כך שאין כפילויות.
   from יכול להיות:
   - מחרוזת: מזהה קבוע של המנה (מתור ההעלאה ברקע). השרת זוכר ב-rec.batches כמה תמונות מכל מנה שמר (30 המנות האחרונות).
   - מספר: כמה תמונות הלקוח חושב שכבר שמורות בהסכם לפני המנה (העלאה ישירה, בלי תור). */
function uploadPhotos(k, id, from, list, diag) {
  // diag=true (מתור ההעלאה): מחזיר {n, ms} עם זמני כל חלק בשרת, במילישניות, לאבחון העלאה. בלי diag מחזיר רק את n.
  const T0 = Date.now(), ms = {}, mark = (name, t) => { ms[name] = Date.now() - t; return Date.now(); };
  checkKey_(k);
  let t = Date.now();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  t = mark('lock', t);
  const out = n => diag ? { n: n, ms: Object.assign(ms, { total: Date.now() - T0 }) } : n;
  try {
    const x = loadRec_(id);
    t = mark('load', t);
    let n = x.rec.photoCount || 0;
    const bid = typeof from === 'string' ? from.slice(0, 40) : '';
    const done = x.rec.batches || {};
    const skip = bid ? (done[bid] || 0) : Math.max(0, n - (Number(from) || 0));
    const todo = (list || []).slice(skip);
    if (!todo.length) return out(n);
    const folder = photosFolder_(x.rec);
    t = mark('folder', t);
    let saved = 0;
    try {
      ms.decode = 0; ms.files = 0;                    // סכום על כל התמונות במנה: פענוח הטקסט, ושמירה ב-Drive
      todo.forEach(d => {
        let a = Date.now();
        const b = dataUrlToBlob_(d, 'רכב ' + String(n + 1).padStart(2, '0') + '.jpg');
        ms.decode += Date.now() - a; a = Date.now();
        folder.createFile(b);
        ms.files += Date.now() - a;
        n++; saved++;
      });
      t = Date.now();
    } finally {
      x.rec.photoCount = n;
      if (bid) {
        delete done[bid]; done[bid] = skip + saved;
        const ks = Object.keys(done); while (ks.length > 30) delete done[ks.shift()];
        x.rec.batches = done;
      }
      writeRec_(x); indexPut_(x.rec);
      t = mark('save', t);
    }
    return out(n);
  } finally { lock.releaseLock(); }
}

/* העלאה ישירה ל-Drive מהטלפון (שלב 13ב חלק ב). התמונות לא עוברות ב-Apps Script.
   photoUpload: מחזיר את תיקיית התמונות של ההסכם, את מספר התמונות שבה, והרשאה זמנית (כשעה) של בעל השרת.
   ההרשאה ניתנת רק עם מפתח הבעלים, נשמרת רק בזיכרון של האפליקציה, ולא מגיעה ללקוחות. */
function photoUpload(k, id) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const x = loadRec_(id);
    const had = x.rec.photosFolderId;
    const folder = photosFolder_(x.rec);
    if (!had) writeRec_(x);                           // נשמר מזהה התיקייה, כדי לא לחפש אותה שוב
    return { folderId: folder.getId(), n: x.rec.photoCount || 0, token: ScriptApp.getOAuthToken(), exp: Date.now() + 50 * 60 * 1000 };
  } finally { lock.releaseLock(); }
}
/* photosDone: סופר את התמונות שבתיקייה ומעדכן את ההסכם ואת הרשימה. נקרא תוך כדי ההעלאה הישירה ובסופה. */
function photosDone(k, id) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const x = loadRec_(id);
    let n = 0;
    const it = photosFolder_(x.rec).getFiles();
    while (it.hasNext()) { if (!it.next().isTrashed()) n++; }
    x.rec.photoCount = n;
    writeRec_(x); indexPut_(x.rec);
    return n;
  } finally { lock.releaseLock(); }
}

/* ניקוי חד-פעמי של תיקיות Drive לפי רשימת ההסכמים (שלב 14).
   בלי approved: מחזיר מה ייעשה ({trash:[{id,name}], move:[{id,name,to}]}), בלי לשנות כלום.
   עם approved (מערך מזהים שהבעלים ראה ואישר): מעביר לפח רק את אלה, אם הם עדיין לא שייכים להסכם ברשימה, ומבצע את ההעברות.
   הכלל: ב"הסכמים חתומים" רק תיקיות (ו-PDF בודדים) של הסכמים חתומים מהרשימה; ב"ממתינים לחתימה" רק של הסכמים ממתינים. */
function driveCleanup(k, approved) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const list = readIndex_(), st = {}, pdfs = [];
    list.forEach(r => { if (r.folderId) st[r.folderId] = r.status; if (r.pdfUrl) pdfs.push(r.pdfUrl); });
    const signedF = folders_().signed, pend = pendingFolder_();
    const trash = [], move = [];
    const scan = (parent, where) => {
      const fi = parent.getFolders();
      while (fi.hasNext()) {
        const fd = fi.next(), s1 = st[fd.getId()], o = { id: fd.getId(), name: fd.getName(), item: fd };
        if (!s1) trash.push(o);
        else if (where === 'signed' && s1 !== 'signed') { o.to = 'pending'; move.push(o); }
        else if (where === 'pending' && s1 === 'signed') { o.to = 'signed'; move.push(o); }
      }
      const fl = parent.getFiles();
      while (fl.hasNext()) {
        const f = fl.next(), id = f.getId();
        if (!pdfs.some(u => u.indexOf(id) >= 0)) trash.push({ id: id, name: f.getName(), item: f });
      }
    };
    scan(signedF, 'signed');
    scan(pend, 'pending');
    const pub = a => a.map(o => ({ id: o.id, name: o.name, to: o.to }));
    if (!Array.isArray(approved)) return { trash: pub(trash), move: pub(move) };
    let trashed = 0, moved = 0;
    trash.forEach(o => { if (approved.indexOf(o.id) >= 0) { o.item.setTrashed(true); trashed++; } });
    move.forEach(o => { o.item.moveTo(o.to === 'signed' ? signedF : pend); moved++; });
    return { trashed: trashed, moved: moved };
  } finally { lock.releaseLock(); }
}

/* בדיקת מהירות מהטלפון (אבחון העלאה): מקבל טקסט בגודל נתון ומחזיר רק את אורכו, כדי למדוד את השליחה בלי Drive */
function diagEcho(k, s) { checkKey_(k); return String(s || '').length; }

function sharePhotos(k, id) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const x = loadRec_(id);
    const folder = photosFolder_(x.rec);
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    writeRec_(x);
    return folder.getUrl();
  } finally { lock.releaseLock(); }
}

/* קבצים קבועים: תמונות תקריב של נזקים, רישיון רכב וכו' */
function uploadAsset(k, dataUrl) {
  checkKey_(k);
  const f = folders_();
  const it = f.data.getFoldersByName('assets');
  const folder = it.hasNext() ? it.next() : f.data.createFolder('assets');
  return folder.createFile(dataUrlToBlob_(dataUrl, 'asset_' + Date.now() + '.jpg')).getId();
}

function listPhotos(id, t) {
  const x = loadForSign_(id, t);
  if (!x.rec.folderId) return [];
  let folder = null;
  if (x.rec.photosFolderId) { try { folder = DriveApp.getFolderById(x.rec.photosFolderId); } catch (err) {} }
  if (!folder) { const it = DriveApp.getFolderById(x.rec.folderId).getFoldersByName('תמונות הרכב'); if (!it.hasNext()) return []; folder = it.next(); }
  const files = [];
  const fi = folder.getFiles();
  while (fi.hasNext()) { const f = fi.next(); files.push({ id: f.getId(), name: f.getName() }); }
  files.sort((a, b) => a.name < b.name ? -1 : 1);
  return files.map(f => f.id);
}

function getImage(id, t, fileId, thumb) {
  const x = loadForSign_(id, t);
  const rec = x.rec;
  let ok = (rec.damages || []).some(d => d.photoId === fileId);
  if (!ok && rec.status === 'signed') ok = (settings_().infoItems || []).some(i => i.photoId === fileId);
  const file = DriveApp.getFileById(fileId);
  if (!ok && rec.folderId) {
    const ps = file.getParents();
    while (ps.hasNext()) {
      const p = ps.next();
      if (p.getName() === 'תמונות הרכב') { const gp = p.getParents(); while (gp.hasNext()) if (gp.next().getId() === rec.folderId) ok = true; }
    }
  }
  if (!ok) throw new Error('אין גישה לתמונה');
  let b = null;
  if (thumb) { try { b = file.getThumbnail(); } catch (err) {} }
  if (!b) b = file.getBlob();
  return 'data:' + (b.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(b.getBytes());
}

/* רשימת ההסכמים מהאינדקס (קובץ אחד). full=true ("רענון") בונה את האינדקס מחדש מכל הקבצים. */
function listContracts(k, full) {
  checkKey_(k);
  let list;
  if (full) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try { list = rebuildIndex_(); } finally { lock.releaseLock(); }
  } else list = readIndex_();
  return listOut_(list);
}
function listOut_(list) {
  return list.map(r => {
    const o = Object.assign({}, r);
    o.url = signUrl_(r);
    o.folderUrl = r.folderId ? 'https://drive.google.com/drive/folders/' + r.folderId : '';
    delete o.token; delete o.folderId;
    return o;
  }).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
}

/* ביטול הסכם אחד או כמה (מערך מזהים). קובץ הנתונים עובר לפח, ותיקיית ההסכם עם התמונות נשארת ב-Drive. */
function deleteContract(k, ids) {
  checkKey_(k);
  ids = (Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean).slice(0, 200);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const all = readIndex_(), safe = [folders_().signed.getId(), pendingFolder_().getId()];
    ids.forEach(id => {
      const file = recFile_(id);
      if (file) file.setTrashed(true);
      PROPS.deleteProperty('C_' + id);
      // גם תיקיית ההסכם (תמונות, PDF חתום, רישיון) עוברת לפח של Drive, שם אפשר לשחזר אותה 30 יום.
      // רק תיקייה שנמצאת ישירות ב"הסכמים חתומים" או ב"ממתינים לחתימה".
      const r = all.find(x => x.id === id);
      if (r && r.folderId) {
        try { const fd = DriveApp.getFolderById(r.folderId); if (parentIds_(fd).some(p => safe.indexOf(p) >= 0)) fd.setTrashed(true); } catch (err) {}
      }
    });
    const list = all.filter(x => ids.indexOf(x.id) < 0);
    saveIndex_(list);
    return listOut_(list);
  } finally { lock.releaseLock(); }
}

/* ---------- הלקוח ---------- */
function loadForSign_(id, t) {
  let x = null;
  try { x = loadRec_(id); } catch (err) {}
  if (x && t && x.rec.token !== t && (x.rec.oldTokens || []).indexOf(t) >= 0)
    throw new Error('ההסכם עודכן אחרי שהקישור הזה נשלח. בקשו מהשולח את הקישור החדש.');
  if (!x || !t || x.rec.token !== t) throw new Error('הקישור לא תקין או שההסכם בוטל');
  return x;
}

function getSign(id, t) {
  const x = loadForSign_(id, t);
  const rec = x.rec;
  const s = settings_();
  const out = JSON.parse(JSON.stringify(rec));
  delete out.token; delete out.batches; delete out.oldTokens;
  out.ownerSig = '';
  if (s.sigFileId) { try { out.ownerSig = fileToDataUrl_(s.sigFileId); } catch (err) {} }
  out.photoCount = rec.photoCount || 0;
  if (rec.status === 'signed') {
    out.info = (s.infoItems || []).map(i => ({ title: i.title, text: i.text, photo: i.photoId ? (function () { try { return fileToDataUrl_(i.photoId); } catch (err) { return ''; } })() : '' }));
  }
  out.photos = (rec.photoIds || []).map(pid => { try { return fileToDataUrl_(pid); } catch (err) { return ''; } }).filter(Boolean);
  return out;
}

function submitSign(id, t, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const x = loadForSign_(id, t);
    const rec = x.rec;
    if (rec.status === 'signed') return { ok: true, already: true };
    // בחירת מייל או וואטסאפ לקבלת ההסכם החתום היא חובה, באותם כללים כמו במסך החתימה
    payload = payload || {};
    if (payload.deliver === 'email') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(payload.email || '').trim())) throw new Error('כתובת המייל לא תקינה');
    } else if (payload.deliver === 'whatsapp') {
      const ph = String(payload.waPhone || '').trim();
      if (!/^\+?[\d\s-]{9,16}$/.test(ph) || ph.replace(/\D/g, '').length < 9) throw new Error('מספר הוואטסאפ לא תקין');
    } else {
      throw new Error('צריך לבחור איך לקבל את ההסכם החתום: מייל או וואטסאפ');
    }
    if (!String(payload.name || '').trim() || !String(payload.idnum || '').trim()) throw new Error('חסרים שם או ת.ז');
    const s = settings_();
    const safe = v => String(v || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
    const base = 'הסכם רכב - ' + safe(rec.f.to) + ' - ' + safe(rec.f.fromTxt || rec.f.from);
    const pdf = dataUrlToBlob_(payload.pdf, base + '.pdf').setContentType('application/pdf');
    const dest = contractFolder_(rec);
    try {                                             // הסכם שנחתם: התיקייה עוברת מ"ממתינים לחתימה" ל"הסכמים חתומים"
      const signedF = folders_().signed;
      if (parentIds_(dest).indexOf(signedF.getId()) < 0) dest.moveTo(signedF);
    } catch (err) {}
    const file = dest.createFile(pdf);
    (payload.license || []).forEach((d, i) => dest.createFile(dataUrlToBlob_(d, base + ' - רישיון ' + (i + 1) + '.jpg')));

    rec.status = 'signed';
    rec.signedAt = new Date().toISOString();
    // איך הלקוח ביקש לקבל את ההסכם החתום: 'email' או 'whatsapp' (נבדק למעלה)
    const deliver = payload.deliver;
    const waPhone = deliver === 'whatsapp' ? String(payload.waPhone || '').slice(0, 30) : '';
    rec.signer = { name: payload.name, idnum: payload.idnum, email: payload.email || '', ua: payload.ua || '', deliver: deliver, waPhone: waPhone };
    rec.pdfId = file.getId();
    rec.pdfUrl = file.getUrl();
    if (deliver === 'whatsapp') rec.waSent = false;
    writeRec_(x); indexPut_(rec);
    try {                                             // פרטי החותם נשמרים אצל הלקוח (כבר בתוך הנעילה)
      upsertCustomer_({ to: rec.f.to, hp: rec.f.hp, signer: { name: payload.name, idnum: payload.idnum, email: payload.email || '', waPhone: waPhone } });
    } catch (err) {}

    const link = signUrl_(rec, payload.c);            // אותו קישור מציג אחרי החתימה את ההסכם החתום ואת תמונות הרכב
    const hasPhotos = (rec.photoCount || 0) > 0;
    const photoLink = hasPhotos ? '<br><a href="' + html_(link) + '">צפייה בכל תמונות הרכב (' + rec.photoCount + ')</a>' : '';
    const howTxt = deliver === 'email' ? 'הלקוח ביקש לקבל את ההסכם במייל: ' + html_(payload.email) + ' (נשלח אליו אוטומטית).'
      : deliver === 'whatsapp' ? '<b>הלקוח ביקש לקבל את ההסכם בוואטסאפ: ' + html_(waPhone) + '.</b> שלח לו את ה-PDF מ-Signit: הסכמי רכב ← הסכמים ← "שליחת ה-PDF בוואטסאפ".'
      : (payload.email ? 'עותק נשלח ללקוח למייל ' + html_(payload.email) + '.' : 'הלקוח לא ביקש עותק.');

    const to = s.email || Session.getEffectiveUser().getEmail();
    const subj = (deliver === 'whatsapp' ? 'לשליחה בוואטסאפ: ' : '') + 'הסכם רכב חתום – ' + rec.f.to + ' – ' + (rec.f.fromTxt || '');
    MailApp.sendEmail({
      to: to,
      subject: subj,
      htmlBody: '<div dir="rtl">ההסכם נחתם על ידי <b>' + html_(payload.name) + '</b> (ת.ז ' + html_(payload.idnum) + ').<br>' +
        howTxt + '<br>' +
        'נשמר ב-Drive: <a href="' + file.getUrl() + '">' + html_(file.getName()) + '</a>' + photoLink + '</div>',
      attachments: [file.getBlob()]
    });
    if (payload.email) {
      // ללקוח: ה-PDF, עד 6 תמונות רכב (במרווחים שווים, עד כ-18MB יחד עם ה-PDF) וקישור לכל התמונות
      const pdfBlob = file.getBlob();
      const photos = hasPhotos ? emailPhotos_(rec, 6, 18 * 1024 * 1024 - pdfBlob.getBytes().length) : [];
      MailApp.sendEmail({
        to: payload.email,
        subject: 'עותק חתום – הסכם השאלת רכב מצלמה',
        htmlBody: '<div dir="rtl">שלום ' + html_(payload.name) + ',<br>מצורף עותק של ההסכם החתום' +
          (photos.length ? ', ו-' + photos.length + ' תמונות של מצב הרכב לפני ההשכרה' : '') + '.' + photoLink +
          '<br>תודה, ' + html_(s.ownerName || '') + '</div>',
        attachments: [pdfBlob].concat(photos)
      });
    }
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}
