/* קוד משותף למסמכים (index.html) ולרכב (app/car.js). נטען לפני שניהם, ונשמר מראש ב-sw.js. */
(function () {
  'use strict';
  /* קריאה לשרת Apps Script: POST עם {fn, args} כ-text/plain (בלי בקשת CORS מקדימה), תשובה {ok, result} או {ok:false, error}.
     שגיאות רשת ותשובה שאינה JSON נזרקות כ-'OFFLINE' ו-'BAD_SERVER', וכל אפליקציה מתרגמת אותן להודעה שלה. */
  async function post(url, fn, args) {
    let r, j;
    try {
      r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn: fn, args: args || [] }), redirect: 'follow' });
    } catch (e) { throw new Error('OFFLINE'); }
    try { j = await r.json(); } catch (e) { throw new Error('BAD_SERVER'); }
    if (!j.ok) throw new Error(j.error || 'ERR');
    return j.result;
  }
  /* חיתוך קנבס לגבולות הדיו, עם שוליים. מחזיר PNG כ-data URL, או null אם הקנבס ריק. */
  function trimInk(c, pad) {
    const w = c.width, h = c.height, d = c.getContext('2d').getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 10) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0) return null;
    const p = pad == null ? 6 : pad, o = document.createElement('canvas');
    o.width = x1 - x0 + p * 2; o.height = y1 - y0 + p * 2;
    o.getContext('2d').drawImage(c, x0 - p, y0 - p, o.width, o.height, 0, 0, o.width, o.height);
    return o.toDataURL('image/png');
  }
  window.SignitShared = { post: post, trimInk: trimInk };
})();
