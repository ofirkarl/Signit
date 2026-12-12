/**
 * Signit מסמכים — שרת (Google Apps Script)
 * שומר מסמכים ב-Drive, מנהל קישורי חתימה, שולח מייל כשמסמך נחתם,
 * ומעביר בקשות לסוכן (Anthropic API) בלי לחשוף את המפתח.
 *
 * הפעלה ראשונה: להריץ את setup() מהעורך, לאשר הרשאות,
 * ואז Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 */

const PROPS = PropertiesService.getScriptProperties();
const ROOT_NAME = 'Signit - מסמכים';
const MODEL = 'claude-sonnet-5-5';

/* ---------- הגדרה ---------- */
function setup() {
  let k = PROPS.getProperty('OWNER_KEY');
  if (!k) { k = Utilities.getUuid().replace(/-/g, ''); PROPS.setProperty('OWNER_KEY', k); }
  folders_();
  Logger.log('מפתח הבעלים שלך (להדביק באפליקציה): ' + k);
  return k;
}

/* ---------- נקודות כניסה ---------- */
function doGet() {
  return json_({ ok: true, app: 'Signit Docs' });
}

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
  return json_(out);
}

const API = {
  ping: ping, getSettings: getSettings, saveSettings: saveSettings, setApiKey: setApiKey,
  createSend: createSend, getEditDoc: getEditDoc, updateSend: updateSend, resetSigned: resetSigned, dupSend: dupSend, renameDoc: renameDoc, getDoc: getDoc, submitSigned: submitSigned,
  saveSigned: saveSigned, listDocs: listDocs, getPdf: getPdf, ask: ask, cancelDocs: cancelDocs
};

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function checkKey_(k) {
  if (!k || k !== PROPS.getProperty('OWNER_KEY')) throw new Error('אין הרשאה');
}

/* ---------- תיקיות ונתונים ---------- */
let F_ = null;                                         // התיקיות, פעם אחת בכל בקשה
function folders_() {
  if (F_) return F_;
  let root;
  try { root = DriveApp.getFolderById(PROPS.getProperty('ROOT_ID')); } catch (err) { root = null; }
  if (!root) { root = DriveApp.createFolder(ROOT_NAME); PROPS.setProperty('ROOT_ID', root.getId()); }
  const sub = (prop, name) => {
    try { const id = PROPS.getProperty(prop); if (id) return DriveApp.getFolderById(id); } catch (err) {}
    const f = root.createFolder(name); PROPS.setProperty(prop, f.getId()); return f;
  };
  F_ = { root: root, data: sub('DATA_ID', 'נתוני מערכת (לא לגעת)'), docs: sub('DOCS_ID', 'מסמכים') };
  return F_;
}

/* ---------- קבצי המסמכים ואינדקס (שלב 16ב, כמו בשרת הרכב) ----------
   כל מסמך הוא d_<id>.json בתיקיית הנתונים. מזהה הקובץ נשמר ב-Script Property בשם D_<id>, כך שלא מחפשים לפי שם.
   docs.json מחזיק תקציר של כל המסמכים, כדי שהרשימה תיקרא מקובץ אחד. כל שינוי בו נעשה בתוך הנעילה.
   listDocs(k, true) בונה אותו מחדש מכל הקבצים. */
function recFile_(id) {
  const fid = PROPS.getProperty('D_' + id);
  if (fid) { try { const file = DriveApp.getFileById(fid); if (!file.isTrashed()) return file; } catch (err) {} }
  const it = folders_().data.getFilesByName('d_' + id + '.json');
  if (!it.hasNext()) return null;
  const file = it.next();
  PROPS.setProperty('D_' + id, file.getId());
  return file;
}
function writeRec_(x) { x.file.setContent(JSON.stringify(x.rec)); }
function createRec_(x) {
  x.file = x.f.data.createFile('d_' + x.rec.id + '.json', JSON.stringify(x.rec), 'application/json');
  PROPS.setProperty('D_' + x.rec.id, x.file.getId());
}
function summary_(r) {
  return { id: r.id, token: r.token, name: r.name, status: r.status, to: r.to || '', signer: r.signerName || '',
    createdAt: r.createdAt, signedAt: r.signedAt || '', updatedAt: r.updatedAt || '', folderId: r.folderId || '', editable: !!(r.origId && r.editFields) };
}
function indexFile_() {
  const fid = PROPS.getProperty('DIDX_ID');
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
  else PROPS.setProperty('DIDX_ID', folders_().data.createFile('docs.json', body, 'application/json').getId());
}
function rebuildIndex_() {
  const list = [], props = {}, it = folders_().data.getFiles();
  while (it.hasNext()) {
    const file = it.next(), m = file.getName().match(/^d_(.+)\.json$/);
    if (!m || file.isTrashed()) continue;
    try { list.push(summary_(JSON.parse(file.getBlob().getDataAsString('UTF-8')))); props['D_' + m[1]] = file.getId(); } catch (err) {}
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
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function readJson_(folder, name) {
  const it = folder.getFilesByName(name);
  return it.hasNext() ? JSON.parse(it.next().getBlob().getDataAsString('UTF-8')) : null;
}
function writeJson_(folder, name, obj) {
  const it = folder.getFilesByName(name), body = JSON.stringify(obj);
  if (it.hasNext()) it.next().setContent(body); else folder.createFile(name, body, 'application/json');
}
function safe_(v) { return String(v || 'מסמך').replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 80); }
function pdfBlob_(b64, name) { return Utilities.newBlob(Utilities.base64Decode(b64), 'application/pdf', safe_(name) + '.pdf'); }
function stamp_() { return Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'yyyy-MM-dd'); }
function loadRec_(id) {
  const file = recFile_(String(id || ''));
  if (!file) throw new Error('המסמך לא נמצא');
  return { f: folders_(), file: file, rec: JSON.parse(file.getBlob().getDataAsString('UTF-8')) };
}
function newRec_(name, status) {
  const f = folders_();
  const rec = {
    id: Utilities.getUuid().slice(0, 8), token: newToken_(),
    name: safe_(name), status: status, createdAt: new Date().toISOString()
  };
  rec.folderId = f.docs.createFolder(stamp_() + ' - ' + rec.name).getId();
  return { f: f, rec: rec };
}

/* ---------- בעלים ---------- */
function ping(k) {
  checkKey_(k);
  return { hasApiKey: !!PROPS.getProperty('ANTHROPIC_KEY'), email: Session.getEffectiveUser().getEmail() };
}
function getSettings(k) { checkKey_(k); return readJson_(folders_().data, 'settings.json') || {}; }
function saveSettings(k, s) {
  checkKey_(k);
  const f = folders_(), cur = readJson_(f.data, 'settings.json') || {};
  Object.keys(s || {}).forEach(key => { cur[key] = s[key]; });
  writeJson_(f.data, 'settings.json', cur);
  return true;
}
function setApiKey(k, key) {
  checkKey_(k);
  key = String(key || '').trim();
  if (key) PROPS.setProperty('ANTHROPIC_KEY', key); else PROPS.deleteProperty('ANTHROPIC_KEY');
  return !!key;
}

/** שליחה לחתימה: המסמך (עם השדות שלי כבר בפנים) + השדות של החותם */
function createSend(k, d) {
  checkKey_(k);
  const x = newRec_(d.name, 'pending');
  const folder = DriveApp.getFolderById(x.rec.folderId);
  x.rec.srcId = folder.createFile(pdfBlob_(d.pdf, 'לחתימה - ' + x.rec.name)).getId();
  x.rec.fields = d.fields || [];
  x.rec.note = String(d.note || '').slice(0, 500);
  x.rec.to = String(d.to || '').slice(0, 80);
  // חומר לעריכה מאוחרת (שלב 16ג): הקובץ המקורי בלי הערכים, וכל השדות שלך ושל החותם עם הערכים והמיקומים.
  // החתימה וראשי התיבות עצמם לא נשמרים כאן; בעריכה הם נלקחים מהפרופיל של הבעלים.
  if (d.orig) {
    x.rec.origId = folder.createFile(pdfBlob_(d.orig, 'מקור - ' + x.rec.name)).getId();
    const ef = JSON.stringify(d.edit || []);
    if (ef.length < 400000) x.rec.editFields = d.edit || [];
  }
  withLock_(() => { createRec_(x); indexPut_(x.rec); });
  // מה נשמר לעריכה, כדי שהאפליקציה תציג את זה (בדיקת 16ג)
  return { id: x.rec.id, token: x.rec.token, orig: !!x.rec.origId, edit: !!x.rec.editFields, gotOrig: d.orig ? String(d.orig).length : 0 };
}

/* עריכת מסמך שנשלח (שלב 16ד). getEditDoc מחזיר את הקובץ המקורי ואת כל השדות כמו לפני השליחה.
   updateSend שומר את ה-PDF החדש לחתימה, מעביר את הקודם לפח, ונותן קוד חדש לקישור. הקוד הישן נשמר ב-oldTokens,
   כדי שמי שפותח את הקישור הישן יראה "המסמך עודכן". */
/* copy: עריכה מחודשת של מסמך שנחתם או נשמר, כמסמך חדש (מותר בכל מצב) */
function getEditDoc(k, id, copy) {
  checkKey_(k);
  const rec = loadRec_(id).rec;
  if (!copy && rec.status !== 'pending') throw new Error('אפשר לערוך רק מסמך שממתין לחתימה');
  if (!rec.origId || !rec.editFields) throw new Error('המסמך נשלח לפני שהעריכה נוספה, ולכן אי אפשר לערוך אותו. אפשר לבטל אותו ולשלוח מחדש.');
  return { name: rec.name, note: rec.note || '', to: rec.to || '', fields: rec.editFields,
    orig: Utilities.base64Encode(DriveApp.getFileById(rec.origId).getBlob().getBytes()) };
}
function updateSend(k, id, d) {
  checkKey_(k);
  return withLock_(() => {
    const x = loadRec_(id), rec = x.rec;
    if (rec.status !== 'pending') throw new Error('המסמך כבר נחתם, ואי אפשר לערוך אותו');
    const folder = DriveApp.getFolderById(rec.folderId);
    const oldSrc = rec.srcId;
    rec.srcId = folder.createFile(pdfBlob_(d.pdf, 'לחתימה - ' + rec.name)).getId();
    try { DriveApp.getFileById(oldSrc).setTrashed(true); } catch (err) {}
    rec.fields = d.fields || [];
    rec.note = String(d.note || '').slice(0, 500);
    rec.to = String(d.to || '').slice(0, 80);
    if (JSON.stringify(d.edit || []).length < 400000) rec.editFields = d.edit || [];
    rec.oldTokens = (rec.oldTokens || []).concat([rec.token]).slice(-20);
    rec.token = newToken_();
    rec.updatedAt = new Date().toISOString();
    writeRec_(x); indexPut_(rec);
    return { id: rec.id, token: rec.token };
  });
}

/** מסמך שחתמתי עליו בעצמי, לשמירה ב-Drive */
/* שינוי שם של מסמך: ברשומה, ברשימה, ובשמות התיקייה והקבצים ב-Drive (מחליפים רק את חלק השם, הקידומת נשארת) */
function renameDoc(k, id, name) {
  checkKey_(k);
  name = safe_(name);
  return withLock_(() => {
    const x = loadRec_(id), rec = x.rec, old = rec.name;
    if (name === old) return { id: rec.id, name: name };
    const swap = n => n.indexOf(old) >= 0 ? n.split(old).join(name) : n;
    try { const fd = DriveApp.getFolderById(rec.folderId); fd.setName(swap(fd.getName())); } catch (err) {}
    ['srcId', 'origId', 'signedId'].forEach(key => { if (rec[key]) { try { const f = DriveApp.getFileById(rec[key]); f.setName(swap(f.getName())); } catch (err) {} } });
    rec.name = name; rec.updatedAt = new Date().toISOString();
    writeRec_(x); indexPut_(rec);
    return { id: rec.id, name: name };
  });
}
/* איפוס חתימה: מסמך שנחתם חוזר ל"ממתין לחתימה" עם אותו קישור. העותק החתום עובר לפח של Drive (אפשר לשחזר 30 יום). */
function resetSigned(k, id) {
  checkKey_(k);
  return withLock_(() => {
    const x = loadRec_(id), rec = x.rec;
    if (rec.status !== 'signed') throw new Error('המסמך לא מסומן כנחתם');
    try { DriveApp.getFileById(rec.srcId).getId(); } catch (err) { throw new Error('הקובץ לחתימה לא נמצא ב-Drive, ולכן אי אפשר לאפס. אפשר לשכפל או לערוך מחדש.'); }
    if (rec.signedId) { try { DriveApp.getFileById(rec.signedId).setTrashed(true); } catch (err) {} }
    delete rec.signedId; delete rec.signedAt; delete rec.signerName;
    rec.status = 'pending'; rec.updatedAt = new Date().toISOString();
    writeRec_(x); indexPut_(rec);
    return { id: rec.id, token: rec.token };
  });
}
/* שכפול: מסמך חדש שממתין לחתימה, עם אותו קובץ לחתימה, אותם שדות וקישור חדש. המקור לא משתנה. */
function dupSend(k, id) {
  checkKey_(k);
  const src = loadRec_(id).rec;
  if (!src.srcId) throw new Error('למסמך הזה אין קובץ לחתימה. אפשר לערוך אותו מחדש ולשלוח.');
  const x = newRec_(src.name, 'pending'), folder = DriveApp.getFolderById(x.rec.folderId);
  x.rec.srcId = DriveApp.getFileById(src.srcId).makeCopy('לחתימה - ' + x.rec.name, folder).getId();
  if (src.origId) { try { x.rec.origId = DriveApp.getFileById(src.origId).makeCopy('מקור - ' + x.rec.name, folder).getId(); } catch (err) {} }
  x.rec.fields = src.fields || []; x.rec.note = src.note || ''; x.rec.to = src.to || '';
  if (x.rec.origId && src.editFields) x.rec.editFields = src.editFields;
  withLock_(() => { createRec_(x); indexPut_(x.rec); });
  return { id: x.rec.id, token: x.rec.token, name: x.rec.name };
}

function saveSigned(k, d) {
  checkKey_(k);
  const x = newRec_(d.name, 'self');
  const folder = DriveApp.getFolderById(x.rec.folderId);
  x.rec.signedId = folder.createFile(pdfBlob_(d.pdf, 'חתום - ' + x.rec.name)).getId();
  x.rec.signedAt = x.rec.createdAt;
  if (d.summary) x.rec.summary = d.summary;
  // גם כאן נשמרים הקובץ המקורי וכל השדות, כדי ש"עריכה מחודשת" תפתח את השדות מחדש
  if (d.orig) {
    x.rec.origId = folder.createFile(pdfBlob_(d.orig, 'מקור - ' + x.rec.name)).getId();
    if (JSON.stringify(d.edit || []).length < 400000) x.rec.editFields = d.edit || [];
  }
  withLock_(() => { createRec_(x); indexPut_(x.rec); });
  return { id: x.rec.id, folderUrl: folder.getUrl() };
}

function listDocs(k, full) {
  checkKey_(k);
  const list = full ? withLock_(rebuildIndex_) : readIndex_();
  return listOut_(list);
}
function listOut_(list) {
  return list.map(r => ({ id: r.id, token: r.token, name: r.name, status: r.status, to: r.to, signer: r.signer,
    createdAt: r.createdAt, signedAt: r.signedAt, folderUrl: 'https://drive.google.com/drive/folders/' + r.folderId, editable: !!r.editable }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/* ביטול מסמך אחד או כמה (שלב 16ב). הרשומה והתיקייה של המסמך עוברות לפח של Drive (אפשר לשחזר 30 יום),
   והקישור לחתימה מפסיק לעבוד. רק תיקייה שנמצאת ישירות בתיקיית "מסמכים". */
function cancelDocs(k, ids) {
  checkKey_(k);
  ids = (Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean).slice(0, 200);
  return withLock_(() => {
    const all = readIndex_(), docsId = folders_().docs.getId();
    ids.forEach(id => {
      const file = recFile_(id);
      let folderId = '';
      if (file) { try { folderId = JSON.parse(file.getBlob().getDataAsString('UTF-8')).folderId || ''; } catch (err) {} file.setTrashed(true); }
      PROPS.deleteProperty('D_' + id);
      if (folderId) {
        try {
          const fd = DriveApp.getFolderById(folderId), ps = fd.getParents();
          let inDocs = false; while (ps.hasNext()) if (ps.next().getId() === docsId) inDocs = true;
          if (inDocs) fd.setTrashed(true);
        } catch (err) {}
      }
    });
    const list = all.filter(x => ids.indexOf(x.id) < 0);
    saveIndex_(list);
    return listOut_(list);
  });
}

function getPdf(k, id) {
  checkKey_(k);
  const rec = loadRec_(id).rec, fid = rec.signedId || rec.srcId;
  return { name: rec.name, signed: !!rec.signedId, pdf: Utilities.base64Encode(DriveApp.getFileById(fid).getBlob().getBytes()) };
}

/* ---------- החותם (גישה לפי קישור) ---------- */
const GONE_ = 'המסמך בוטל, או שהקישור לא תקין. בקשו מהשולח קישור חדש.';
/* קוד חדש לקישור חתימה: 16 תווים (64 ביט), כדי שהקישור יהיה קצר. קודים ישנים וארוכים ממשיכים לעבוד. */
function newToken_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 16); }
const UPDATED_ = 'המסמך עודכן. בקשו מהשולח את הקישור החדש.';
function checkToken_(rec, t) {
  if (t && t === rec.token) return;
  if (t && (rec.oldTokens || []).indexOf(t) >= 0) throw new Error(UPDATED_);
  throw new Error('הקישור לא תקין');
}
function getDoc(id, t) {
  let rec;
  try { rec = loadRec_(id).rec; } catch (err) { throw new Error(GONE_); }
  checkToken_(rec, t);
  if (rec.status === 'signed') {
    // the signer may come back later for their copy of the signed PDF
    let pdf = '';
    try { if (rec.signedId) pdf = Utilities.base64Encode(DriveApp.getFileById(rec.signedId).getBlob().getBytes()); } catch (err) {}
    return { name: rec.name, status: 'signed', signedAt: rec.signedAt, pdf: pdf };
  }
  return { name: rec.name, status: rec.status, note: rec.note || '', fields: rec.fields || [],
    pdf: Utilities.base64Encode(DriveApp.getFileById(rec.srcId).getBlob().getBytes()) };
}

function submitSigned(id, t, d) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    let x;
    try { x = loadRec_(id); } catch (err) { throw new Error(GONE_); }
    const rec = x.rec;
    checkToken_(rec, t);
    if (rec.status === 'signed') throw new Error('המסמך כבר נחתם');
    const folder = DriveApp.getFolderById(rec.folderId);
    const blob = pdfBlob_(d.pdf, 'חתום - ' + rec.name);
    rec.signedId = folder.createFile(blob).getId();
    rec.status = 'signed';
    rec.signedAt = new Date().toISOString();
    rec.signerName = String(d.signer || '').slice(0, 80);
    writeRec_(x); indexPut_(rec);
    try {
      MailApp.sendEmail({
        to: Session.getEffectiveUser().getEmail(),
        subject: 'נחתם: ' + rec.name + (rec.signerName ? ' (' + rec.signerName + ')' : ''),
        htmlBody: '<div dir="rtl">המסמך <b>' + rec.name + '</b> נחתם' + (rec.signerName ? ' על ידי ' + rec.signerName : '') +
          '.<br>העותק החתום מצורף, והוא שמור גם ב-Drive: <a href="' + folder.getUrl() + '">לתיקייה</a></div>',
        attachments: [blob]
      });
    } catch (err) {}
    return true;
  } finally { lock.releaseLock(); }
}

/* ---------- סוכן ---------- */
function ask(k, a) {
  checkKey_(k);
  const key = PROPS.getProperty('ANTHROPIC_KEY');
  if (!key) throw new Error('NO_API_KEY');
  const imgs = (a.images || []).slice(0, 10);
  const messages = (a.messages || []).map((m, i) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: i === 0 && imgs.length
      ? imgs.map(b => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b } })).concat([{ type: 'text', text: m.content }])
      : String(m.content)
  }));
  // החשיבה של המודל נספרת בתוך max_tokens, לכן משאירים מקום גם לחשיבה וגם לתשובה
  const out = Math.min(Number(a.max_tokens) || 4000, 8000);
  const body = { model: MODEL, max_tokens: out + 8000, messages: messages, output_config: { effort: 'low' } };
  let r = callClaude_(key, body);
  if (r.code === 400 && /output_config|effort/i.test(r.msg)) { delete body.output_config; r = callClaude_(key, body); }
  if (r.code !== 200) throw new Error(r.msg || ('API ' + r.code));
  const text = (r.j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  if (!text) throw new Error('הסוכן לא החזיר טקסט (stop_reason: ' + r.j.stop_reason + '). נסו שוב.');
  return text;
}

function callClaude_(key, body) {
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify(body)
  });
  let j = {};
  try { j = JSON.parse(res.getContentText()); } catch (err) {}
  return { code: res.getResponseCode(), j: j, msg: j.error && j.error.message };
}