import { loadFaces, faceOf, faceCount, callName, isPapa } from './faces.js?v=12051330';
// ลงเวลาทำงานที่น้องมีไฟด้วยการสแกนใบหน้า — บันทึกเข้าระบบลงเวลาเดิม (pea-checkin) ตัวเดียวกับใน LINE
// ใบหน้า: ประมวลผลในเครื่อง เก็บแค่ตัวเลขจดจำหน้า (ไม่เก็บรูป) ที่ "น้องไฟเรียนรู้" · ใช้เฉพาะลงเวลา · ลงทะเบียนเมื่อเจ้าตัวยินยอม
const CHECKIN_API = 'https://script.google.com/macros/s/AKfycbxY0vjjr3MAl6e_OSTTbubrK-cVTrsx3o38xQGLJkJMro8rS8H-LaWl2J3oeE_I31FR/exec';
const OFFICE = { lat: 8.364947335802357, lng: 98.74931073756771 }; // จุดเดียวกับระบบลงเวลาเดิม (น้องมีไฟตั้งอยู่ในสำนักงาน)
const FA = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/';
const MATCH = 0.55;         // ระยะห่างของหน้าที่ถือว่าเป็นคนเดียวกัน (ยิ่งน้อยยิ่งเข้ม) · ต้องห่างจากคนที่ใกล้รองลงมาอย่างน้อย GAP
const GAP = 0.04;
const SCAN_MS = 15000;

let X = null;               // ตัวช่วยจากแอป: cfg, speak, toast, pausePresence, resumePresence, learn
let fa = null, faLoading = null, stream = null, emps = [], faces = [], today = {}, run = 0;
const $ = (id) => document.getElementById(id);
const el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
const nm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const bkk = () => new Date(Date.now() + 7 * 3600e3);
const hhmm = () => bkk().toISOString().slice(11, 16);
const sayTime = (t) => { const m = String(t || '').match(/(\d{1,2})[:.](\d{2})/); return m ? +m[1] + ' นาฬิกา ' + +m[2] + ' นาที' : ''; };
const nick = (n) => nm(n).replace(/^(นาย|นางสาว|นาง|น\.ส\.|ว่าที่ ร\.ต\.)\s*/, '').split(' ')[0];
const isB1 = (e) => /B\s*1/i.test(String(e && e.pos || '').replace(/[ฺ]/g, ''));

export function initCheckin(ctx) {
  X = ctx;
  $('ckBack').onclick = closeCheckin;
  $('ckDlg').addEventListener('close', cleanup);
}
async function learnPost(body) {
  const L = X.learn();
  if (!L.url || !L.secret) throw new Error('ยังไม่ได้ตั้งค่าระบบเรียนรู้ (ลิงก์/รหัสลับ) ในหน้าตั้งค่า');
  const r = await fetch(L.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, secret: L.secret }) });
  const j = await r.json(); if (!j.ok) throw new Error(j.error || 'บันทึกไม่สำเร็จ'); return j;
}
// เรียกระบบลงเวลา · ตัดที่ 25 วินาที ไม่ให้ค้าง (เน็ตมือถือช้า/GAS ไม่ตอบ)
const ckGet = async (p, ms = 25000) => {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(CHECKIN_API + '?' + new URLSearchParams(p), { signal: ctl.signal, redirect: 'follow' }); const t = await r.text(); try { return JSON.parse(t); } catch { return { success: false, message: 'ระบบลงเวลาตอบกลับผิดรูปแบบ (' + r.status + ')' }; } }
  catch (e) { return { success: false, message: e.name === 'AbortError' ? 'ระบบลงเวลาไม่ตอบภายใน 25 วินาที' : 'เชื่อมต่อระบบลงเวลาไม่ได้ (' + (e.message || e) + ')' }; }
  finally { clearTimeout(to); }
};

async function loadFaceApi() {
  if (fa) return fa;
  if (!faLoading) faLoading = (async () => {
    const m = await import(FA + 'dist/face-api.esm.js');
    const f = m.nets ? m : m.default;
    try { await f.tf.setBackend('webgl'); } catch {}
    await f.tf.ready();
    await Promise.all([f.nets.tinyFaceDetector.loadFromUri(FA + 'model/'), f.nets.faceLandmark68Net.loadFromUri(FA + 'model/'), f.nets.faceRecognitionNet.loadFromUri(FA + 'model/')]);
    fa = f; return f;
  })();
  try { return await faLoading; } catch (e) { faLoading = null; throw e; }
}
async function openCam() {
  if (stream) return;
  X.pausePresence();
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  const v = $('ckVideo'); v.srcObject = stream; v.muted = true; v.playsInline = true;
  await v.play().catch(() => {});
  await new Promise((r) => (v.readyState >= 2 ? r() : (v.onloadeddata = r)));
}
function stopCam() { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } $('ckVideo').srcObject = null; }
function cleanup() { run++; stopCam(); X && X.resumePresence(); }
export function closeCheckin() { if ($('ckDlg').open) $('ckDlg').close(); }

async function loadData() {
  const [e, d, f] = await Promise.all([
    loadFaces().then(() => ckGet({ action: 'getEmployeeFull' })).catch(() => []),
    // getTodayDashboard มีแค่ลูกจ้าง · getAttendanceByDate มีครบทุกคน (พนักงาน+ลูกจ้าง) → ใช้ทั้งสองอย่าง
    Promise.all([ckGet({ action: 'getTodayDashboard' }), ckGet({ action: 'getAttendanceByDate', dateStr: bkk().toISOString().slice(0, 10) })])
      .then(([a, b]) => ({ records: [...(a && a.records || []), ...(Array.isArray(b) ? b : [])] })).catch(() => ({})),
    learnPost({ action: 'faces' }).then((j) => j.faces || []).catch((err) => { X.toast(String(err.message || err)); return []; }),
  ]);
  emps = (Array.isArray(e) ? e : []).map((x) => ({ id: String(x.id), name: nm(x.name), pos: x.position || '', dept: x.dept || '', pic: faceOf(x.name) || x.picUrl || '', dbPic: !!faceOf(x.name) }));
  today = {}; (d.records || []).forEach((r) => { const k = nm(r.name), o = today[k] || { in: '', out: '' }; today[k] = { in: o.in || r.checkIn || '', out: o.out || r.checkOut || '' }; });
  faces = f.map((x) => ({ id: String(x.id), name: x.name, d: x.d.map((v) => new Float32Array(v)) }));
}
const empOf = (id) => emps.find((e) => e.id === id);
const statusOf = (e) => today[e.name] || { in: '', out: '' };

// ---------- จอ ----------
function screen(title, ...nodes) {
  $('ckTitle').textContent = title;
  $('ckBody').replaceChildren(...nodes);
  $('ckCam').hidden = true;
}
function camScreen(title, msg) {
  $('ckTitle').textContent = title; $('ckBody').replaceChildren(btn('สแกนไม่ติด? เลือกชื่อเอง', 'ghost', () => { run++; pickName('เลือกชื่อเอง สแกนหน้าไม่ผ่าน'); })); $('ckCam').hidden = false; $('ckMsg').textContent = msg || ''; $('ckRing').className = 'ck-ring';
}
function btn(txt, cls, fn) { const b = el('button', 'ck-btn ' + (cls || ''), txt); b.type = 'button'; b.onclick = fn; return b; }

// ใช้ระบบจำหน้าสำหรับงานอื่น (เช่น เบิก/คืนรถ): สแกนหน้า → ได้คน → ส่งต่อให้ onPerson
let purpose = null;
export async function identify(title, onPerson) {
  if (!$('ckDlg').open) $('ckDlg').showModal();
  purpose = { title, onPerson };
  const my = ++run;
  screen(title, el('div', 'ck-wait', 'กำลังเตรียมระบบสแกนหน้า…'));
  try { await Promise.all([loadData(), loadFaceApi()]); } catch (e) { if (my === run) { screen(title, el('div', 'ck-err', 'เปิดระบบสแกนหน้าไม่ได้ เลือกชื่อเองได้ค่ะ')); setTimeout(() => pickName('เลือกชื่อเอง'), 1200); } return; }
  if (my !== run) return;
  if (faces.length) { X.speak('มองกล้องแล้วกะพริบตาเพื่อยืนยันตัวตนค่ะ'); scan(); } else pickName('เลือกชื่อเอง');
}
export { screen as ckScreen, btn as ckBtn, el as ckEl };
export const empList = () => emps;
const done = (e, selfie, how) => (purpose ? purpose.onPerson(e, /สแกน/.test(how) ? 'face' : 'manual') : confirmPerson(e, selfie, how));
export async function openCheckin() {
  purpose = null;
  if (!$('ckDlg').open) $('ckDlg').showModal();
  const my = ++run;
  screen('ลงเวลาทำงาน', el('div', 'ck-wait', 'กำลังเตรียมระบบสแกนหน้า…'));
  try { await Promise.all([loadData(), loadFaceApi()]); } catch (e) { if (my === run) screen('ลงเวลาทำงาน', el('div', 'ck-err', 'เปิดระบบสแกนหน้าไม่ได้: ' + String(e.message || e).slice(0, 120)), btn('เลือกชื่อเอง', '', () => pickName('ไม่ผ่านสแกนหน้า'))); return; }
  if (my !== run) return;
  home();
}
function home() {
  const n = emps.length, inN = emps.filter((e) => statusOf(e).in).length;
  const h = bkk().getUTCHours(), hi = h < 12 ? 'สวัสดีตอนเช้าค่ะ' : h < 17 ? 'สวัสดีตอนบ่ายค่ะ' : 'สวัสดีตอนเย็นค่ะ';
  screen('ลงเวลาทำงาน',
    el('div', 'ck-clock', hhmm() + ' น.'),
    el('div', 'ck-hi', hi),
    btn('สแกนหน้าลงเวลา', 'big', scan),
    el('div', 'ck-sub', 'มาแล้ว ' + inN + '/' + n + ' คน · ลงทะเบียนหน้าแล้ว ' + faces.length + ' คน · มีรูปในฐานข้อมูล ' + emps.filter((x) => x.dbPic).length + '/' + n + ' คน'),
    el('div', 'ck-row', ''));
  const row = $('ckBody').querySelector('.ck-row');
  row.append(btn('เลือกชื่อเอง', 'ghost', () => pickName('เลือกชื่อเอง ไม่ผ่านสแกนหน้า')), btn('ลงทะเบียนใบหน้า', 'ghost', enrollStart));
  X.speak(hi + ' มองกล้องเพื่อลงเวลาได้เลยค่ะ');
  if (faces.length) setTimeout(() => { if ($('ckDlg').open && $('ckTitle').textContent === 'ลงเวลาทำงาน' && $('ckBody').querySelector('.big')) scan(); }, 1200);
}

// ---------- ตรวจว่าเป็นคนจริง (กะพริบตาหรือขยับหน้า) + จดจำหน้า ----------
const dist = (a, b) => { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
const ear = (p) => (Math.hypot(p[1].x - p[5].x, p[1].y - p[5].y) + Math.hypot(p[2].x - p[4].x, p[2].y - p[4].y)) / (2 * Math.hypot(p[0].x - p[3].x, p[0].y - p[3].y));
function bestMatch(desc) {
  let best = null, second = 9;
  for (const f of faces) { const d = Math.min(...f.d.map((x) => dist(x, desc))); if (!best || d < best.d) { if (best) second = Math.min(second, best.d); best = { id: f.id, name: f.name, d }; } else second = Math.min(second, d); }
  return best && best.d < MATCH && second - best.d >= GAP ? { ...best, gap: second - best.d } : null;
}
let miss = 0;
async function detect() {
  const v = $('ckVideo');
  // หาไม่เจอติดกัน → ขยายภาพที่ใช้หา (หน้าไกล/แสงน้อยเจอง่ายขึ้น) แล้วสลับกลับ
  const big = miss >= 3;
  const r = await fa.detectSingleFace(v, new fa.TinyFaceDetectorOptions({ inputSize: big ? 512 : 320, scoreThreshold: big ? 0.3 : 0.4 })).withFaceLandmarks().withFaceDescriptor();
  miss = r ? 0 : miss + 1; if (miss > 6) miss = 0;
  return r;
}
async function scan() {
  if (!faces.length) { X.toast('ยังไม่มีใครลงทะเบียนใบหน้า — กด "ลงทะเบียนใบหน้า" ก่อนค่ะ', 5000); return; }
  const my = ++run;
  camScreen(purpose ? purpose.title : 'สแกนหน้าลงเวลา', 'มองกล้อง แล้วกะพริบตา 1 ครั้งค่ะ');
  try { await openCam(); } catch (e) { screen('ลงเวลาทำงาน', el('div', 'ck-err', 'เปิดกล้องไม่ได้: ' + (e.name || '') + ' ' + String(e.message || e).slice(0, 80)), btn('เลือกชื่อเอง', 'big', () => pickName('เลือกชื่อเอง ไม่มีกล้อง')), btn('กลับ', 'ghost', purpose ? closeCheckin : home)); return; }
  const t0 = Date.now(); let open = 0, blink = false, yawMin = 9, yawMax = -9, votes = {}, seen = 0, earMax = 0, cx0 = null, moved = 0, bestD = {};
  while (my === run && Date.now() - t0 < SCAN_MS) {
    const r = await detect().catch(() => null);
    if (my !== run) return;
    if (!r) { $('ckMsg').textContent = 'ยังไม่เห็นหน้า ขยับเข้ามาใกล้อีกนิดค่ะ'; $('ckRing').className = 'ck-ring'; await sleep(150); continue; }
    seen++;
    const lm = r.landmarks, e = (ear(lm.getLeftEye()) + ear(lm.getRightEye())) / 2;
    // กะพริบตา: เทียบกับตาตอนลืมของคนนั้นเอง (ตาเล็ก/ใส่แว่นก็จับได้)
    earMax = Math.max(earMax, e); if (e > earMax * 0.85) open++; if (open > 2 && e < earMax * 0.68) blink = true;
    const box = r.detection.box, nose = lm.positions[30], yaw = (nose.x - (box.x + box.width / 2)) / box.width;
    yawMin = Math.min(yawMin, yaw); yawMax = Math.max(yawMax, yaw);
    const cx = box.x + box.width / 2; if (cx0 == null) cx0 = cx; moved = Math.max(moved, Math.abs(cx - cx0) / box.width);
    const live = blink || yawMax - yawMin > 0.1 || moved > 0.12;
    const m = bestMatch(r.descriptor);
    if (m) { votes[m.id] = (votes[m.id] || 0) + 1; if (!bestD[m.id] || m.d < bestD[m.id].d) bestD[m.id] = { d: m.d, desc: Array.from(r.descriptor) }; }
    const top = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
    $('ckRing').className = 'ck-ring ' + (m ? 'ok' : 'seen');
    $('ckMsg').textContent = !m ? (seen > 12 ? 'ยังจำหน้าไม่ได้ ลองถอดหมวก/แว่นดำ หรือหันเข้าหาแสงค่ะ' : 'กำลังจดจำใบหน้า…') : live ? 'จำได้แล้วค่ะ' : 'กะพริบตา 1 ครั้ง หรือหันหน้าซ้าย-ขวานิดหนึ่งค่ะ';
    if (top && top[1] >= 3 && live) { const selfie = grab(); stopCam(); learnMore(top[0], bestD[top[0]]); return done(empOf(top[0]) || { id: top[0], name: faces.find((f) => f.id === top[0]).name, pos: '' }, selfie, 'สแกนหน้า'); }
    await sleep(60);
  }
  if (my !== run) return;
  stopCam();
  X.speak('น้องมีไฟจำหน้าไม่ได้ค่ะ เลือกชื่อเองได้นะคะ');
  pickName('เลือกชื่อเอง สแกนหน้าไม่ผ่าน');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// จำหน้าเพิ่มเอง: สแกนผ่านแต่ยังห่างพอสมควร (แสง/มุม/ทรงผมเปลี่ยน) → เก็บแบบหน้าเพิ่มให้คนนั้น (ตัวเลข 128 ค่า ไม่ใช่รูป · คนที่ยินยอมไว้แล้วเท่านั้น)
function learnMore(id, b) {
  const f = faces.find((x) => String(x.id) === String(id));
  if (!f || !b || b.d < 0.3) return;
  const keep = f.d.length >= 8 ? [...f.d.slice(0, 3), ...f.d.slice(-4)] : f.d.slice();
  f.d = [...keep, new Float32Array(b.desc)];
  learnPost({ action: 'face_save', empId: f.id, name: f.name, descriptors: f.d.map((v) => Array.from(v)), consent: true, device: 'น้องมีไฟ (จำเพิ่มอัตโนมัติ)' }).catch(() => {});
}
function grab(w = 360) {
  const v = $('ckVideo'); if (!v.videoWidth) return '';
  const h = Math.round(v.videoHeight * w / v.videoWidth), c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(v, 0, 0, w, h);
  return c.toDataURL('image/jpeg', w > 250 ? 0.72 : 0.6);
}

// รูปในฐานข้อมูล (ใหญ่) + รูปที่ถ่ายตอนนี้ (เล็ก) — ให้เห็นว่าเป็นคนเดียวกัน
function photos(e, live, done) {
  const w = el('div', 'ck-pics');
  const db = e.pic || faceOf(e.name);
  if (db) { const i = el('img', 'ck-photo db'); i.src = db; i.alt = ''; i.onerror = () => i.remove(); w.append(i); }
  else w.append(el('div', 'ck-photo none', nick(e.name).slice(0, 2)));
  if (live) { const f = el('figure', 'ck-live'); const i = el('img'); i.src = live; i.alt = ''; f.append(i, el('figcaption', null, 'ตอนนี้')); w.append(f); }
  if (done) w.append(el('span', 'ck-tick', '✓'));
  return w;
}
const shrink = (url, w) => new Promise((ok) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = w; c.height = Math.round(i.height * w / i.width); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); ok(c.toDataURL('image/jpeg', 0.6)); }; i.onerror = () => ok(''); i.src = url; });
// ถ่ายรูปหน้า (นับ 3-2-1) สำหรับคนที่เลือกชื่อเอง — ลงเวลาเข้างานต้องมีรูปทุกครั้ง
async function snapPhoto(e) {
  const my = run;
  camScreen('ถ่ายรูปยืนยัน · ' + nick(e.name), 'มองกล้องค่ะ');
  try { await openCam(); } catch { return ''; }
  for (const n of [3, 2, 1]) { if (my !== run) return ''; $('ckMsg').textContent = 'ถ่ายรูปใน ' + n + '…'; await sleep(700); }
  let r = null; try { r = await detect(); } catch {}
  $('ckRing').className = 'ck-ring ' + (r ? 'ok' : 'seen');
  const img = grab(); stopCam(); return img;
}

// ---------- ยืนยัน แล้วบันทึกเข้าระบบลงเวลาเดิม ----------
// กันกดผิด: สแกนซ้ำหลังลงเวลาเข้าไม่ถึง 2 ชม. / เลยเที่ยงแล้วยังไม่มีเวลาเข้า (ยกเว้นพนักงานกะ B1)
const RECENT_MIN = 120, NOON = 12;
const toMin = (t) => { const m = String(t || '').match(/(\d{1,2})[:.](\d{2})/); return m ? +m[1] * 60 + +m[2] : null; };
const nowMin = () => { const d = bkk(); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
function confirmPerson(e, selfie, how, force) {
  const st = statusOf(e), action = !st.in ? 'checkin' : !st.out ? 'checkout' : null;
  const head = el('div', 'ck-person');
  head.append(photos(e, selfie));
  head.append(el('div', 'ck-name', e.name), el('div', 'ck-sub', [e.pos, st.in ? 'เข้า ' + st.in : '', st.out ? 'ออก ' + st.out : ''].filter(Boolean).join(' · ')));
  if (!force && action === 'checkout' && !isB1(e)) {
    const since = nowMin() - toMin(st.in);
    if (toMin(st.in) != null && since >= 0 && since < RECENT_MIN) {
      const row = el('div', 'ck-row');
      row.append(btn('เสร็จ', '', closeCheckin), btn('ลงเวลาออกงานจริง', 'ghost', () => {
        const ok = btn('ยืนยันออกงาน ' + hhmm() + ' น.', 'big', () => submit(e, 'checkout', selfie, how, null));
        screen('ยืนยันออกงาน', head, el('div', 'ck-q', callName(e.name) + ' จะลงเวลาออกงานตอนนี้ใช่ไหมคะ'), el('div', 'ck-sub', 'เพิ่งลงเวลาเข้าเมื่อ ' + st.in + ' น.'), ok, btn('ยกเลิก', 'ghost', closeCheckin));
        X.speak('ยืนยันลงเวลาออกงานตอนนี้ใช่ไหมคะ');
      }));
      screen('ลงเวลาทำงาน', head, el('div', 'ck-done', 'ลงเวลาเข้าไปแล้วตอน ' + st.in + ' น. ค่ะ'), row);
      X.speak(callName(e.name) + ' ลงเวลาเข้าไปแล้วตอน ' + sayTime(st.in) + ' ค่ะ');
      return;
    }
  }
  if (!force && action === 'checkin' && !isB1(e) && bkk().getUTCHours() >= NOON) {
    const t = hhmm();
    screen('ลงเวลาทำงาน', head, el('div', 'ck-warn', '⚠️ วันนี้ยังไม่มีเวลาเข้างาน จะลงเวลาอะไรคะ'),
      btn('🚪 ลงเวลาออกงาน ' + t + ' น.', 'big', () => submit(e, 'checkout', selfie, how, null)),
      btn('✅ ลงเวลาเข้างาน ' + t + ' น.', 'big2', () => confirmPerson(e, selfie, how, true)),
      el('div', 'ck-sub', 'ถ้าลืมลงเวลาเข้าตอนเช้า ให้แจ้งแก้ในระบบลงเวลาตามขั้นตอนเดิม'),
      btn('ไม่ใช่ฉัน', 'ghost', () => pickName('เลือกชื่อเอง สแกนหน้าจำผิด')));
    X.speak(callName(e.name) + ' วันนี้ยังไม่มีเวลาเข้างาน จะลงเวลาออกงาน หรือเข้างานคะ');
    return;
  }
  if (!action) { screen('ลงเวลาทำงาน', head, el('div', 'ck-done', 'วันนี้ลงเวลาเข้าและออกครบแล้วค่ะ'), btn('เสร็จ', '', closeCheckin)); X.speak(callName(e.name) + ' วันนี้ลงเวลาครบแล้วค่ะ'); return; }
  const label = action === 'checkin' ? 'ลงเวลาเข้างาน' : 'ลงเวลาออกงาน';
  const nodes = [head, el('div', 'ck-q', callName(e.name) + ' ใช่ไหมคะ')];
  let shift = null;
  if (action === 'checkin' && isB1(e)) {
    const h = bkk().getUTCHours(); shift = h < 8 ? 1 : h < 16 ? 2 : 3;
    const row = el('div', 'ck-row');
    const set = (n) => { shift = n; row.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i + 1 === n)); };
    ['กะ 1 (00-08)', 'กะ 2 (08-16)', 'กะ 3 (16-24)'].forEach((t, i) => row.append(btn(t, 'ghost', () => set(i + 1))));
    nodes.push(el('div', 'ck-sub', 'เลือกกะ'), row); set(shift);
  }
  const go = btn(label + ' ' + hhmm() + ' น.', 'big', async () => { let img = selfie; if (!img && action === 'checkin') { img = await snapPhoto(e); if (!img) { X.toast('เปิดกล้องไม่ได้ จะลงเวลาโดยไม่มีรูปค่ะ'); } } submit(e, action, img, how, shift); });
  const row2 = el('div', 'ck-row'); row2.append(btn('ไม่ใช่ฉัน', 'ghost', () => pickName('เลือกชื่อเอง สแกนหน้าจำผิด')));
  if (action === 'checkout') row2.append(btn('ลงเวลาเข้างานแทน', 'ghost', () => submit(e, 'checkin', selfie, how, shift)));
  screen('ยืนยันตัวตน', ...nodes, go, row2);
  X.speak(callName(e.name) + ' ใช่ไหมคะ กดยืนยัน' + label + 'ได้เลยค่ะ');
}
async function savedTime(e, action) {
  const d = bkk().toISOString().slice(0, 10);
  for (let i = 0; i < 3; i++) {
    const a = await ckGet({ action: 'getAttendanceByDate', dateStr: d }, 20000);
    const r = Array.isArray(a) ? a.find((x) => String(x.empId) === String(e.id) || nm(x.name) === nm(e.name)) : null;
    const t = r && (action === 'checkin' ? r.checkIn : r.checkOut);
    if (t) return String(t);
    if (i < 2) await new Promise((ok) => setTimeout(ok, 4000));
  }
  return '';
}
async function submit(e, action, selfie, how, shift) {
  const my = ++run;
  screen('กำลังบันทึก', el('div', 'ck-wait', 'กำลังบันทึกเข้าระบบลงเวลา…'));
  const p = { action, empId: e.id, lat: OFFICE.lat, lng: OFFICE.lng, accuracy: 5, lineUID: '', note: 'ลงเวลาที่น้องมีไฟ · ' + how };
  if (action === 'checkin' && shift) p.selectedShift = shift;
  // ระบบลงเวลาเดิมไม่มีช่องเก็บรูป → ส่งแบบเดียวกับแอป LINE (ไม่แนบรูป) · รูปใช้แค่โชว์ยืนยันบนจอ
  let res = await ckGet(p, 45000);
  if (my !== run) return;
  // ระบบตอบช้า/หลุดแต่บันทึกไปแล้ว (งาน #33) → ตรวจในบันทึกวันนี้ก่อนบอกว่าไม่สำเร็จ
  if (!res || !res.success) {
    screen('กำลังตรวจสอบ', el('div', 'ck-wait', 'ระบบตอบช้า กำลังตรวจว่าบันทึกเข้าไปแล้วหรือยัง…'));
    const t = await savedTime(e, action);
    if (my !== run) return;
    if (t) res = { success: true, time: t };
  }
  if (!res || !res.success) {
    screen('บันทึกไม่สำเร็จ', el('div', 'ck-err', (res && res.message) || 'ระบบลงเวลาไม่ตอบ'), el('div', 'ck-sub', 'ลองใหม่อีกครั้ง หรือใช้ LINE ลงเวลาค่ะ'), btn('🔄 ลองใหม่', 'big', () => submit(e, action, selfie, how, shift)), btn('ปิด', 'ghost', closeCheckin));
    X.speak('บันทึกไม่สำเร็จค่ะ'); return;
  }
  const t = res.time || hhmm();
  today[e.name] = { ...statusOf(e), [action === 'checkin' ? 'in' : 'out']: t };
  const verb = action === 'checkin' ? 'ลงเวลาเข้างาน' : 'ลงเวลาออกงาน';
  const pic = photos(e, selfie, true);
  screen('เรียบร้อย', pic, el('div', 'ck-name', e.name), el('div', 'ck-done', verb + ' ' + t + ' น.' + (res.shift ? ' · ' + res.shift : '')), btn('เสร็จ', '', closeCheckin));
  if (X.express) X.express(isPapa(e.name) ? 'love' : 'happy', 3);
  X.speak(verb + ' ' + sayTime(t) + ' เรียบร้อยค่ะ ' + callName(e.name) + (action === 'checkin' ? ' ขอให้ทำงานปลอดภัยนะคะ' : ' เดินทางกลับปลอดภัยนะคะ'));
  X.done && X.done();
  setTimeout(() => { if (my === run) closeCheckin(); }, 7000);
}

// ---------- เลือกชื่อเอง (สำรองเมื่อสแกนไม่ผ่าน · หมายเหตุบอกไว้ในระบบ) ----------
// เลือกชื่อเอง: เลือกแผนก → รายชื่อเรียง พนักงาน · คนขับรถ · ลูกจ้าง (พิมพ์ค้นชื่อได้)
const GROUPS = ['พนักงาน', 'คนขับรถ', 'ลูกจ้าง'];
const groupOf = (e) => (/พขร|ขับรถ/.test(e.pos) ? 1 : /^EMP/i.test(e.id) || /ลูกจ้าง|แม่บ้าน/.test(e.pos) ? 2 : 0);
function empBtn(e, how) {
  const ck = !purpose && statusOf(e).in;
  const b = el('button', 'ck-emp' + (ck ? ' done' : '')); b.type = 'button';
  const av = el('div', 'ck-av'); if (e.pic) { const i = el('img'); i.src = e.pic; i.alt = ''; i.onerror = () => i.remove(); av.append(i); } else av.textContent = nick(e.name).slice(0, 2);
  b.append(av, el('span', null, nick(e.name))); b.onclick = () => done(e, '', how); return b;
}
function nameList(list, how) {
  const box = el('div');
  GROUPS.forEach((g, gi) => {
    const L = list.filter((e) => groupOf(e) === gi).sort((a, b) => a.name.localeCompare(b.name, 'th'));
    if (!L.length) return;
    box.append(el('div', 'ck-grp', g + ' · ' + L.length + ' คน'));
    const grid = el('div', 'ck-grid'); grid.append(...L.map((e) => empBtn(e, how))); box.append(grid);
  });
  return box;
}
function pickName(how) {
  stopCam();
  const title = purpose ? purpose.title + ' · เลือกชื่อ' : 'เลือกชื่อของคุณ';
  const q = el('input', 'ck-search'); q.placeholder = 'พิมพ์ชื่อค้นหา'; q.type = 'search';
  const body = el('div');
  const depts = [...new Set(emps.map((e) => e.dept || 'อื่นๆ'))].sort((a, b) => emps.filter((e) => (e.dept || 'อื่นๆ') === b).length - emps.filter((e) => (e.dept || 'อื่นๆ') === a).length);
  const showDepts = () => {
    const g = el('div', 'ck-depts');
    g.append(...depts.map((d) => { const n = emps.filter((e) => (e.dept || 'อื่นๆ') === d).length; const b = btn(d + ' (' + n + ')', 'dept', () => showDept(d)); return b; }));
    body.replaceChildren(el('div', 'ck-sub', 'เลือกแผนก'), g);
  };
  const showDept = (d) => body.replaceChildren(btn('‹ เลือกแผนกอื่น', 'ghost', showDepts), el('div', 'ck-dname', d), nameList(emps.filter((e) => (e.dept || 'อื่นๆ') === d), how));
  q.oninput = () => { const w = q.value.trim(); if (!w) return showDepts(); body.replaceChildren(nameList(emps.filter((e) => e.name.includes(w)), how)); };
  showDepts();
  screen(title, q, el('div', 'ck-sub', purpose ? 'ระบบจะบันทึกว่าเลือกชื่อเอง' : 'ขอบแดง = ยังไม่ลงเวลา · ระบบจะบันทึกว่าเลือกชื่อเอง'), body);
  X.speak('เลือกแผนก แล้วแตะชื่อของตัวเองได้เลยค่ะ');
}

// ---------- ลงทะเบียนใบหน้า (ต้องใช้ PIN เจ้าหน้าที่ + เจ้าตัวกดยินยอม) ----------
function enrollStart() {
  if (!X.cfg().staffPin) { X.toast('ตั้ง PIN เจ้าหน้าที่ในหน้าตั้งค่าก่อนค่ะ', 5000); return; }
  const pin = el('input', 'ck-search'); pin.type = 'password'; pin.inputMode = 'numeric'; pin.placeholder = 'PIN เจ้าหน้าที่';
  const msg = el('div', 'ck-err', '');
  screen('ลงทะเบียนใบหน้า', el('div', 'ck-sub', 'ใส่ PIN เจ้าหน้าที่ก่อน (กันคนลงทะเบียนหน้าแทนคนอื่น)'), pin, msg,
    btn('ต่อไป', 'big', () => { if (pin.value.trim() === String(X.cfg().staffPin)) enrollPick(); else { msg.textContent = 'PIN ไม่ถูกต้อง'; pin.value = ''; } }), btn('กลับ', 'ghost', home));
  setTimeout(() => pin.focus(), 100);
}
function enrollPick() {
  const has = new Set(faces.map((f) => f.id));
  const q = el('input', 'ck-search'); q.placeholder = 'พิมพ์ชื่อ'; q.type = 'search';
  const grid = el('div', 'ck-grid');
  const draw = () => { const w = q.value.trim(); grid.replaceChildren(...emps.filter((e) => !w || e.name.includes(w)).map((e) => { const b = el('button', 'ck-emp' + (has.has(e.id) ? ' done' : ' none')); b.type = 'button'; const av = el('div', 'ck-av'); if (e.pic) { const i = el('img'); i.src = e.pic; i.alt = ''; i.onerror = () => i.remove(); av.append(i); } else av.textContent = nick(e.name).slice(0, 2); b.append(av, el('span', null, nick(e.name) + (has.has(e.id) ? ' ✓' : ''))); b.onclick = () => enrollConsent(e, has.has(e.id)); return b; })); };
  q.oninput = draw; draw();
  screen('เลือกคนที่จะลงทะเบียน', q, el('div', 'ck-sub', '✓ = ลงทะเบียนแล้ว (กดเพื่อลงใหม่หรือลบ)'), grid, btn('กลับ', 'ghost', home));
}
function enrollConsent(e, had) {
  const cb = el('input'); cb.type = 'checkbox'; cb.id = 'ckAgree';
  const lab = el('label', 'ck-consent'); lab.htmlFor = 'ckAgree';
  lab.append(cb, el('span', null, 'ข้าพเจ้า ' + e.name + ' ยินยอมให้น้องมีไฟเก็บข้อมูลจดจำใบหน้า (เป็นตัวเลข ไม่เก็บรูป) เพื่อใช้ลงเวลาทำงานเท่านั้น และขอลบได้ทุกเมื่อ'));
  const nodes = [el('div', 'ck-name', e.name), lab, btn('เริ่มสแกนหน้า', 'big', () => { if (!cb.checked) { X.toast('ต้องกดยินยอมก่อนค่ะ'); return; } enrollCapture(e); })];
  if (had) nodes.push(btn('ลบข้อมูลใบหน้าของคนนี้', 'ghost danger', async () => { try { await learnPost({ action: 'face_del', empId: e.id }); faces = faces.filter((f) => f.id !== e.id); X.toast('ลบข้อมูลใบหน้าแล้วค่ะ'); enrollPick(); } catch (err) { X.toast(String(err.message || err)); } }));
  nodes.push(btn('กลับ', 'ghost', enrollPick));
  screen('ความยินยอม', ...nodes);
}
async function enrollCapture(e) {
  const my = ++run;
  camScreen('ลงทะเบียน: ' + nick(e.name), 'มองตรงที่กล้องค่ะ');
  try { await openCam(); } catch (err) { screen('ลงทะเบียนใบหน้า', el('div', 'ck-err', 'เปิดกล้องไม่ได้'), btn('กลับ', '', enrollPick)); return; }
  const steps = ['มองตรงที่กล้องค่ะ', 'มองตรงอีกครั้งค่ะ', 'หันซ้ายนิดหนึ่งค่ะ', 'หันขวานิดหนึ่งค่ะ', 'เงยหน้านิดหนึ่งค่ะ'];
  const got = []; let i = 0, t0 = Date.now();
  X.speak(steps[0]);
  while (my === run && got.length < steps.length && Date.now() - t0 < 40000) {
    const r = await detect().catch(() => null);
    if (my !== run) return;
    if (r && r.detection.score > 0.7 && r.detection.box.width > 110) {
      got.push(Array.from(r.descriptor, (x) => Math.round(x * 1e4) / 1e4)); i++;
      $('ckRing').className = 'ck-ring ok';
      if (i < steps.length) { $('ckMsg').textContent = '(' + i + '/' + steps.length + ') ' + steps[i]; X.speak(steps[i]); await sleep(1100); }
    } else { $('ckRing').className = 'ck-ring' + (r ? ' seen' : ''); $('ckMsg').textContent = (r ? 'ขยับเข้ามาใกล้อีกนิด · ' : '') + steps[i]; await sleep(150); }
  }
  stopCam();
  if (my !== run) return;
  if (got.length < 3) { screen('ลงทะเบียนไม่สำเร็จ', el('div', 'ck-err', 'เห็นหน้าไม่ชัดพอ ลองหันเข้าหาแสงแล้วลองใหม่ค่ะ'), btn('ลองใหม่', '', () => enrollCapture(e)), btn('กลับ', 'ghost', enrollPick)); return; }
  screen('กำลังบันทึก', el('div', 'ck-wait', 'กำลังบันทึกข้อมูลใบหน้า…'));
  try {
    await learnPost({ action: 'face_save', empId: e.id, name: e.name, descriptors: got, consent: true, device: 'น้องมีไฟ ' + (navigator.platform || '') });
    faces = faces.filter((f) => f.id !== e.id).concat([{ id: e.id, name: e.name, d: got.map((v) => new Float32Array(v)) }]);
    screen('ลงทะเบียนแล้ว', el('div', 'ck-okicon', '✓'), el('div', 'ck-name', e.name), el('div', 'ck-done', 'ต่อไปมองกล้องเพื่อลงเวลาได้เลยค่ะ'), btn('ลองสแกนลงเวลา', 'big', scan), btn('ลงทะเบียนคนต่อไป', 'ghost', enrollPick));
    X.speak('ลงทะเบียนใบหน้า' + callName(e.name) + ' เรียบร้อยค่ะ');
  } catch (err) { screen('บันทึกไม่สำเร็จ', el('div', 'ck-err', String(err.message || err)), btn('ลองใหม่', '', () => enrollCapture(e)), btn('กลับ', 'ghost', enrollPick)); }
}
