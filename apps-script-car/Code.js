/**
 * הסכמי רכב מצלמה – מערכת חתימה עצמאית
 * קובץ שרת (Google Apps Script). אין צורך לשנות כאן כלום.
 */

const ROOT_NAME = 'הסכמי רכב מצלמה';
const PROPS = PropertiesService.getScriptProperties();

/* ---------- כניסה ---------- */
function doGet(e) {
  const p = (e && e.parameter) || {};
  let boot;
  if (p.id) {
    boot = { mode: 'sign', id: String(p.id), t: String(p.t || '') };
  } else {
    let key = PROPS.getProperty('OWNER_KEY');
    if (!key) {
      key = Utilities.getUuid().replace(/-/g, '');
      PROPS.setProperty('OWNER_KEY', key);
      folders_();
      boot = { mode: 'newkey', k: key, url: appUrl_() };
    } else if (p.k && p.k === key) {
      boot = { mode: 'owner', k: key, url: appUrl_() };
    } else {
      boot = { mode: 'denied' };
    }
  }
  const t = HtmlService.createTemplateFromFile('Index');
  t.boot = JSON.stringify(boot);
  return t.evaluate()
    .setTitle(boot.mode === 'sign' ? 'חתימה על הסכם השאלת רכב' : 'Signit')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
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
  uploadPhoto: uploadPhoto, sharePhotos: sharePhotos, uploadAsset: uploadAsset,
  listContracts: listContracts, deleteContract: deleteContract,
  getSign: getSign, listPhotos: listPhotos, getImage: getImage, submitSign: submitSign,
  listCustomers: listCustomers, deleteCustomer: deleteCustomer
};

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
  lock.waitLock(20000);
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

function appUrl_() { return ScriptApp.getService().getUrl(); }

function checkKey_(k) {
  if (!k || k !== PROPS.getProperty('OWNER_KEY')) throw new Error('אין הרשאה');
}

/* ---------- תיקיות ונתונים ---------- */
function folders_() {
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
  return { root: root, data: sub('DATA_ID', 'נתוני מערכת (לא לגעת)'), signed: sub('SIGNED_ID', 'הסכמים חתומים') };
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

function createContract(k, rec, photos) {
  checkKey_(k);
  const f = folders_();
  rec.id = Utilities.getUuid().slice(0, 8);
  rec.token = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  rec.status = 'pending';
  rec.createdAt = new Date().toISOString();
  rec.photoCount = 0;
  rec.folderId = contractFolder_(rec).getId();
  writeJson_(f.data, 'c_' + rec.id + '.json', rec);
  let customers = null;                               // מאגר הלקוחות: תקלה כאן לא מפילה את יצירת ההסכם
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    customers = upsertCustomer_({ to: rec.f.to, hp: rec.f.hp, phone: rec.f.phone });
  } catch (err) {
  } finally { try { lock.releaseLock(); } catch (err) {} }
  return { id: rec.id, url: appUrl_() + '?id=' + rec.id + '&t=' + rec.token, customers: customers };
}

/* תיקייה לכל השכרה: הסכם חתום, רישיון ותמונות הרכב */
function contractFolder_(rec) {
  if (rec.folderId) { try { return DriveApp.getFolderById(rec.folderId); } catch (err) {} }
  const safe = v => String(v || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
  const name = (rec.f.from || '') + ' - ' + safe(rec.f.to);
  const folder = folders_().signed.createFolder(name);
  rec.folderId = folder.getId();
  return folder;
}
function photosFolder_(rec) {
  const parent = contractFolder_(rec);
  const it = parent.getFoldersByName('תמונות הרכב');
  return it.hasNext() ? it.next() : parent.createFolder('תמונות הרכב');
}
function loadRec_(id) {
  const f = folders_();
  const rec = readJson_(f.data, 'c_' + id + '.json');
  if (!rec) throw new Error('ההסכם לא נמצא');
  return { f: f, rec: rec };
}

function uploadPhoto(k, id, dataUrl) {
  checkKey_(k);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const x = loadRec_(id);
    const n = (x.rec.photoCount || 0) + 1;
    photosFolder_(x.rec).createFile(dataUrlToBlob_(dataUrl, 'רכב ' + String(n).padStart(2, '0') + '.jpg'));
    x.rec.photoCount = n;
    writeJson_(x.f.data, 'c_' + id + '.json', x.rec);
    return n;
  } finally { lock.releaseLock(); }
}

function sharePhotos(k, id) {
  checkKey_(k);
  const x = loadRec_(id);
  const folder = photosFolder_(x.rec);
  folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  writeJson_(x.f.data, 'c_' + id + '.json', x.rec);
  return folder.getUrl();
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
  const it = DriveApp.getFolderById(x.rec.folderId).getFoldersByName('תמונות הרכב');
  if (!it.hasNext()) return [];
  const files = [];
  const fi = it.next().getFiles();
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

function listContracts(k) {
  checkKey_(k);
  const f = folders_();
  const out = [];
  const it = f.data.getFiles();
  while (it.hasNext()) {
    const file = it.next();
    if (!/^c_.*\.json$/.test(file.getName())) continue;
    try {
      const r = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
      out.push({
        id: r.id, type: r.type, to: r.f.to, from: r.f.from, until: r.f.until, phone: r.f.phone,
        status: r.status, createdAt: r.createdAt, signedAt: r.signedAt || '',
        signer: r.signer ? r.signer.name : '', pdfUrl: r.pdfUrl || '',
        photoCount: r.photoCount || 0, folderUrl: r.folderId ? 'https://drive.google.com/drive/folders/' + r.folderId : '',
        url: appUrl_() + '?id=' + r.id + '&t=' + r.token
      });
    } catch (err) {}
  }
  out.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
  return out;
}

function deleteContract(k, id) {
  checkKey_(k);
  const f = folders_();
  const it = f.data.getFilesByName('c_' + id + '.json');
  while (it.hasNext()) it.next().setTrashed(true);
  return listContracts(k);
}

/* ---------- הלקוח ---------- */
function loadForSign_(id, t) {
  const f = folders_();
  const rec = readJson_(f.data, 'c_' + id + '.json');
  if (!rec || rec.token !== t) throw new Error('הקישור לא תקין או שההסכם בוטל');
  return { f: f, rec: rec };
}

function getSign(id, t) {
  const x = loadForSign_(id, t);
  const rec = x.rec;
  const s = settings_();
  const out = JSON.parse(JSON.stringify(rec));
  delete out.token;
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
  lock.waitLock(20000);
  try {
    const x = loadForSign_(id, t);
    const rec = x.rec;
    if (rec.status === 'signed') return { ok: true, already: true };
    const s = settings_();
    const safe = v => String(v || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
    const base = 'הסכם רכב - ' + safe(rec.f.to) + ' - ' + safe(rec.f.fromTxt || rec.f.from);
    const pdf = dataUrlToBlob_(payload.pdf, base + '.pdf').setContentType('application/pdf');
    const dest = contractFolder_(rec);
    const file = dest.createFile(pdf);
    (payload.license || []).forEach((d, i) => dest.createFile(dataUrlToBlob_(d, base + ' - רישיון ' + (i + 1) + '.jpg')));

    rec.status = 'signed';
    rec.signedAt = new Date().toISOString();
    rec.signer = { name: payload.name, idnum: payload.idnum, email: payload.email || '', ua: payload.ua || '' };
    rec.pdfId = file.getId();
    rec.pdfUrl = file.getUrl();
    writeJson_(x.f.data, 'c_' + rec.id + '.json', rec);
    try {                                             // פרטי החותם נשמרים אצל הלקוח (כבר בתוך הנעילה)
      upsertCustomer_({ to: rec.f.to, hp: rec.f.hp, signer: { name: payload.name, idnum: payload.idnum, email: payload.email || '' } });
    } catch (err) {}

    const to = s.email || Session.getEffectiveUser().getEmail();
    const subj = 'הסכם רכב חתום – ' + rec.f.to + ' – ' + (rec.f.fromTxt || '');
    MailApp.sendEmail({
      to: to,
      subject: subj,
      htmlBody: '<div dir="rtl">ההסכם נחתם על ידי <b>' + payload.name + '</b> (ת.ז ' + payload.idnum + ').<br>' +
        'נשמר ב-Drive: <a href="' + file.getUrl() + '">' + file.getName() + '</a></div>',
      attachments: [file.getBlob()]
    });
    if (payload.email) {
      MailApp.sendEmail({
        to: payload.email,
        subject: 'עותק חתום – הסכם השאלת רכב מצלמה',
        htmlBody: '<div dir="rtl">שלום ' + payload.name + ',<br>מצורף עותק של ההסכם החתום.<br>תודה, ' + (s.ownerName || '') + '</div>',
        attachments: [file.getBlob()]
      });
    }
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}
