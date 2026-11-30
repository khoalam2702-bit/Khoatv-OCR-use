import { ENABLED_TYPES, DEFAULT_LIMITS } from './lib/config.js';
import { createGasClient, GasError } from './lib/gas.js';
import { getSettings, getAuth, setAuth, refreshRemoteConfig, getOcrLogin, saveOcrLogin, getOcrPassword, forgetOcrPassword, getDeviceId, getAnonMode, setAnonMode, getAnonDraft, setAnonDraft, getScanDraft, setScanDraft } from './lib/store.js';
import { prepareFile, shrinkBase64 } from './lib/image.js';
import { toFormValues, fromFormValues, missingRequired, sourceNote } from './lib/format.js';
import { DERIVED_LABELS } from './lib/dm.js';
import { normalizeJobs, jobFields } from './lib/jobs.js';
import { readCccdQr, mergeQr } from './lib/qr.js';
import { extractPhoto, PHOTO_FORMS } from './lib/photo.js';
import { fillActiveTab, fillCandidateJobs, loginFboActiveTab, inspectFormTab } from './lib/fbo.js';
import { formatInspect, countControls } from './lib/inspectfmt.js';
import { hasMapping } from './lib/mapping.js';
import { splitRetry, formatWait, dailyResetTime } from './lib/quota.js';
import { FORM_WAIT_MS, FillStopped } from './lib/formcheck.js';
import { pushDuration, expectedMs, estimatePercent, stageText } from './lib/scanprogress.js';
import { createSilentSaver } from './lib/silentsave.js';
import { scanCost, creditStatus, createCharger, chargeStorage, formatTime } from './lib/credit.js';

const $ = (id) => document.getElementById(id);
const call = createGasClient({ getUrl: async () => (await getSettings()).gasUrl });

const state = { auth: null, anon: false, config: null, type: null, files: [], scan: null, saved: null, photo: null, jobs: [], jobDone: [], credit: null, company: null };

/* ---------- Giao diện chung ---------- */
function show(view) {
  for (const v of ['login', 'scan', 'review']) $('view-' + v).hidden = v !== view;
  $('btn-logout').hidden = view === 'login';
  if (view === 'login') $('credit-bar').hidden = true;
  renderDocBar(view === 'review');
}
/** Thanh dưới cùng: cho biết kết quả đang xem là của loại tài liệu nào (và tệp nào). */
function renderDocBar(on) {
  const t = on && state.config && state.config.types.find((x) => x.code === state.type);
  $('doc-bar').hidden = !t;
  document.body.classList.toggle('has-doc-bar', !!t);
  if (!t) return;
  const names = (state.scan && state.scan.fileNames) || [];
  const file = names.length ? ' – ' + names[0] + (names.length > 1 ? ' (+' + (names.length - 1) + ' tệp)' : '') : '';
  $('doc-bar-type').textContent = t.label;
  $('doc-bar-file').textContent = file;
  $('doc-bar').title = t.label + file;
}
function msg(text, kind) {
  const el = $('msg');
  text = splitRetry(text).text; // không bao giờ hiện dấu hiệu chờ thô
  el.hidden = !text; el.textContent = text || ''; el.className = 'msg' + (kind === 'info' ? ' info' : '');
}
function busy(btn, on, label) {
  if (on) { btn.dataset.l = btn.textContent; btn.textContent = label || 'Đang xử lý...'; btn.disabled = true; }
  else { btn.textContent = btn.dataset.l || btn.textContent; btn.disabled = false; }
}

/** Đăng nhập lại bằng mật khẩu đã nhớ (nếu có). Trả true nếu thành công. */
async function tryAutoLogin() {
  const rec = await getOcrLogin();
  const pass = rec && rec.passEnc ? await getOcrPassword() : '';
  if (!rec || !pass) return false;
  try {
    const r = await call('login', [rec.username, pass]);
    state.auth = { token: r.token, me: r.me }; await setAuth(state.auth);
    return true;
  } catch { return false; }
}

/** Gọi API có token; hết phiên thì tự đăng nhập lại bằng mật khẩu đã nhớ rồi gọi lại một lần, không được thì về màn đăng nhập. */
async function api(action, args, retried, opts) {
  try { return await call(action, [state.auth.token, ...args], opts); }
  catch (e) {
    if (e instanceof GasError && e.code === 'SESSION_EXPIRED') {
      if (!retried && await tryAutoLogin()) return api(action, args, true, opts);
      await logout('Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.', true);
      throw new Error('Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.');
    }
    if (e instanceof GasError && e.code === 'MUST_CHANGE_PASSWORD') {
      throw new Error('Tài khoản phải đổi mật khẩu mặc định. Đăng nhập Web Admin để đổi mật khẩu, rồi đăng nhập lại ở đây.');
    }
    throw e;
  }
}

/** keepPassword: hết phiên thì giữ mật khẩu đã nhớ; người dùng bấm Đăng xuất thì xoá mật khẩu đã nhớ (giữ tên đăng nhập). */
async function logout(message, keepPassword) {
  try { if (state.auth) await call('logout', [state.auth.token]); } catch { /* bỏ qua */ }
  state.auth = null; state.credit = null; state.company = null; await setAuth(null);
  $('btn-inspect').hidden = true; $('inspect-box').hidden = true; $('inspect-run').hidden = true;
  if (!keepPassword) await forgetOcrPassword();
  $('who').textContent = ''; $('btn-fbo-login').hidden = true;
  await showLogin(message);
}

async function showLogin(message) {
  const rec = await getOcrLogin();
  if (rec && rec.username && !$('in-user').value) $('in-user').value = rec.username;
  $('in-remember').checked = true;
  show('login'); msg(message || '', message ? 'info' : undefined);
  await renderAnonOption();
}

/** Nút "Dùng không cần tài khoản": chỉ hiện khi máy chủ còn bật chế độ này (hạn mức > 0). */
async function renderAnonOption() {
  const btn = $('btn-anon'), hint = $('anon-hint');
  btn.hidden = true; hint.hidden = true;
  try { await loadConfig(); } catch { return; }
  const n = state.config.limits.anonPerDay;
  if (!(n > 0)) return;
  btn.hidden = false; hint.hidden = false;
  hint.textContent = 'Không cần tài khoản: dùng thử ' + n + ' lượt trên thiết bị này, hết lượt được tự động cấp lại sau ' + state.config.limits.anonResetHours + ' giờ. Chỉ dùng tài liệu mẫu, chỉ để điền form FBO.';
}

/** Vào chế độ không cần tài khoản: không có phiên đăng nhập. */
async function enterAnon(keepDraft) {
  state.anon = true; state.auth = null; state.credit = null; state.company = null; $('co-key').hidden = true; $('inspect-box').hidden = true; $('inspect-run').hidden = true;
  await setAnonMode(true);
  $('who').textContent = ''; $('who').title = '';
  $('btn-inspect').hidden = true; $('btn-fbo-login').hidden = false;
  $('btn-logout').textContent = 'Đăng nhập OCR';
  await loadConfig();
  checkFboPermission();
  resetScan(keepDraft);
  show('scan');
}
async function exitAnon() {
  state.anon = false; state.credit = null; await setAnonMode(false);
  $('btn-logout').textContent = 'Đăng xuất OCR'; $('who').textContent = ''; $('who').title = ''; $('btn-fbo-login').hidden = true;
  state.scan = null; state.saved = null;
  await showLogin('');
}

/* ---------- Đăng nhập ---------- */
async function doLogin() {
  msg('');
  const btn = $('btn-login');
  busy(btn, true, 'Đang đăng nhập...');
  try {
    const username = $('in-user').value.trim().toLowerCase(), password = $('in-pass').value;
    const r = await call('login', [username, password]);
    state.auth = { token: r.token, me: r.me };
    await setAuth(state.auth);
    // Nhớ tên đăng nhập; chỉ lưu mật khẩu khi người dùng tích ghi nhớ và tài khoản không phải đổi mật khẩu mặc định
    await saveOcrLogin(username, password, $('in-remember').checked && !r.me.must_change);
    $('in-pass').value = '';
    await enter();
  } catch (e) { msg(e.message); }
  finally { busy(btn, false); }
}

async function loadConfig() {
  if (state.config) return;
  const cfg = await call('getAppConfig', []);
  const byCode = new Map(cfg.types.map((t) => [t.code, t]));
  state.config = {
    types: ENABLED_TYPES.map((c) => byCode.get(c)).filter(Boolean),
    limits: { maxFileBytes: cfg.maxFileBytes || DEFAULT_LIMITS.maxFileBytes, maxTotalBytes: cfg.maxTotalBytes || DEFAULT_LIMITS.maxTotalBytes, maxFiles: cfg.maxFiles || DEFAULT_LIMITS.maxFiles, scanPer10Min: cfg.scanPer10Min || DEFAULT_LIMITS.scanPer10Min, anonPerDay: Number(cfg.anonPerDay) || 0, anonResetHours: Number(cfg.anonResetHours) || 48, blockTrial: !!cfg.blockTrial, sessionHours: cfg.sessionHours || DEFAULT_LIMITS.sessionHours }
  };
}

async function enter(keepDraft) {
  state.anon = false; state.credit = null; await setAnonMode(false); $('btn-logout').textContent = 'Đăng xuất OCR'; $('who').title = ''; state.company = null; $('co-key').hidden = true; $('co-key').open = false;
  $('who').textContent = state.auth.me.name + ' (' + state.auth.me.username + ')';
  $('btn-inspect').hidden = state.auth.me.role !== 'ADMIN'; // "Dò form" chỉ dành cho quản trị viên (người lập ánh xạ)
  $('btn-fbo-login').hidden = false;
  await loadConfig();
  checkFboPermission();
  resetScan(keepDraft);
  show('scan');
  // Máy đã đăng nhập tài khoản thì không còn lượt dùng thử (quản trị viên không bị áp dụng); lỗi thì bỏ qua
  if (state.auth.me.role !== 'ADMIN') getDeviceId().then((id) => api('bindDevice', [id])).catch(() => {});
}

/* ---------- Bước 1-2: chọn loại, thêm tệp ---------- */
function renderTypes() {
  const box = $('types'); box.textContent = '';
  for (const t of state.config.types) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = t.label; b.className = state.type === t.code ? 'on' : '';
    b.onclick = () => { state.type = t.code; renderTypes(); updateScanBtn(); if (state.anon && creditNow().short) refreshCredit(); };
    box.appendChild(b);
  }
}

function renderFiles() {
  const ul = $('files'); ul.textContent = '';
  state.files.forEach((f, i) => {
    const li = document.createElement('li');
    if (f.mimeType.startsWith('image/')) { const img = document.createElement('img'); img.src = 'data:' + f.mimeType + ';base64,' + f.base64; li.appendChild(img); }
    const n = document.createElement('span'); n.className = 'name'; n.textContent = f.name + ' (' + Math.round(f.bytes / 1024) + ' KB)';
    const x = document.createElement('button'); x.type = 'button'; x.className = 'link'; x.textContent = 'Xoá';
    x.onclick = () => { state.files.splice(i, 1); renderFiles(); updateScanBtn(); };
    li.append(n, x); ul.appendChild(li);
  });
}

/* ---------- Hết hạn mức Gemini: cảnh báo + đếm ngược, tự ẩn khi hết giờ chờ ---------- */
const QUOTA_KEY = 'ocrQuotaUntil2'; // đổi tên khoá nhớ: bỏ các bộ đếm cũ do backend một khoá tạo ra
const QUOTA_KEY_OLD = 'ocrQuotaUntil';
let quotaUntil = 0, quotaTimer = null;
function hhmm(ms) { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function renderQuota() {
  const bar = $('quota-bar');
  const left = Math.ceil((quotaUntil - Date.now()) / 1000);
  if (left <= 0) {
    clearInterval(quotaTimer); quotaTimer = null; quotaUntil = 0;
    try { localStorage.removeItem(QUOTA_KEY); } catch (e) { /* bỏ qua */ }
    bar.hidden = true; bar.textContent = ''; delete bar.dataset.built; updateScanBtn(); return; // hết giờ chờ: ẩn thông báo, mở lại nút Quét
  }
  // Dựng khung một lần; mỗi giây chỉ cập nhật số đếm để nút "Ẩn thông báo" không bị vẽ lại giữa lúc bấm.
  if (!bar.dataset.built) {
    bar.textContent = '';
    const t = document.createElement('div'); t.textContent = '⚠ Các khóa AI (Gemini) đang tạm hết hạn mức. Hệ thống tự dùng khóa dự phòng; bạn vẫn có thể bấm Quét để thử lại.';
    const c = document.createElement('div'); c.append('Nếu vẫn báo lỗi, dự kiến dùng lại được sau: ');
    const b = document.createElement('b'); b.id = 'quota-left';
    const when = document.createElement('span'); when.id = 'quota-when'; c.append(b, when);
    const x = document.createElement('button'); x.type = 'button'; x.className = 'link'; x.textContent = 'Ẩn thông báo';
    x.onclick = clearQuotaWait;
    bar.append(t, c, x); bar.dataset.built = '1';
  }
  $('quota-left').textContent = formatWait(left);
  $('quota-when').textContent = ' (khoảng ' + hhmm(quotaUntil) + ' ' + (new Date(quotaUntil).toDateString() === new Date().toDateString() ? 'hôm nay' : 'ngày mai') + ').';
  bar.hidden = false;
}
function startQuotaWait(seconds) {
  quotaUntil = Date.now() + Math.max(1, seconds) * 1000;
  try { localStorage.setItem(QUOTA_KEY, String(quotaUntil)); } catch (e) { /* bỏ qua */ }
  clearInterval(quotaTimer); quotaTimer = setInterval(renderQuota, 1000);
  renderQuota(); updateScanBtn();
}
/** Quét AI thành công: xoá thông báo hết hạn mức còn sót lại (kể cả bản nhớ từ lần trước). */
function clearQuotaWait() {
  clearInterval(quotaTimer); quotaTimer = null; quotaUntil = 0;
  try { localStorage.removeItem(QUOTA_KEY); } catch (e) { /* bỏ qua */ }
  const bar = $('quota-bar'); bar.hidden = true; bar.textContent = ''; delete bar.dataset.built;
}
function restoreQuotaWait() {
  try { localStorage.removeItem(QUOTA_KEY_OLD); } catch (e) { /* bỏ qua */ }
  let v = 0; try { v = Number(localStorage.getItem(QUOTA_KEY)) || 0; } catch (e) { v = 0; }
  if (v > Date.now()) { quotaUntil = v; clearInterval(quotaTimer); quotaTimer = setInterval(renderQuota, 1000); renderQuota(); }
}

function updateScanBtn() {
  // Bộ đếm hạn mức chỉ là thông báo: không khoá nút Quét, vì máy chủ tự thử lần lượt các khoá dự phòng và báo lại thời gian chờ chính xác.
  $('row-qronly').hidden = state.type !== 'CCCD';
  const credit = renderCredit();
  $('btn-scan').disabled = !(state.type && state.files.length) || credit.blocked || !!scanStop;
  $('row-relation').hidden = state.type !== 'KHAI_SINH';
}

async function addFiles(list) {
  msg('');
  const { maxFiles, maxFileBytes, maxTotalBytes } = state.config.limits;
  for (const file of Array.from(list)) {
    if (state.files.length >= maxFiles) { msg('Tối đa ' + maxFiles + ' tệp cho một tài liệu.'); break; }
    try {
      const p = await prepareFile(file);
      if (p.bytes > maxFileBytes) throw new Error('Tệp "' + file.name + '" quá lớn (tối đa ' + Math.round(maxFileBytes / 1048576) + ' MB).');
      const total = state.files.reduce((s, f) => s + f.bytes, 0) + p.bytes;
      if (total > maxTotalBytes) throw new Error('Tổng dung lượng quá lớn (tối đa ' + Math.round(maxTotalBytes / 1048576) + ' MB).');
      state.files.push(p);
    } catch (e) { msg(e.message); }
  }
  renderFiles(); updateScanBtn();
}

/* ---------- Lượt dùng thử (chỉ khi không đăng nhập): trừ khi điền được lên FBO ---------- */
const needNow = () => (state.type ? scanCost(state.type, state.type === 'CCCD' && $('in-qronly').checked) : 1);
const creditNow = () => creditStatus(state.anon ? state.credit : null, needNow());
function setCredit(owner, view) {
  if (owner !== 'anon' || !state.anon) return;
  state.credit = view;
  updateScanBtn();
}
function renderCredit() {
  const c = creditNow(), v = state.credit;
  const bar = $('credit-bar');
  bar.hidden = !c.line || !$('view-login').hidden;
  bar.className = 'credit' + (c.warn ? ' warn' : '');
  $('credit-line').textContent = c.line;
  const waiting = !!(state.anon && v && c.short && !v.blocked);
  const note = $('credit-note');
  note.hidden = !waiting;
  if (waiting) {
    note.textContent = (v.resetAt ? 'Lượt được tự động cấp lại lúc ' + formatTime(v.resetAt) + '. ' : v.enabled ? 'Lượt được tự động cấp lại sau ' + state.config.limits.anonResetHours + ' giờ. ' : 'Quét không đăng nhập đang tắt. ') +
      'Mã máy: ' + v.code + '.';
  }
  return c;
}
async function refreshCredit() {
  try {
    await charger.flush('anon');
    if (state.anon) setCredit('anon', await call('anonCredit', [await getDeviceId(), needNow()]));
  } catch (e) { /* mất mạng: không hiện số lượt, không chặn */ }
}
const charger = createCharger({
  ...chargeStorage,
  send: async (owner, ticket) => call('anonCharge', [await getDeviceId(), ticket]),
  onUpdate: setCredit
});
/** Đã điền được ít nhất một ô: trừ lượt dùng thử của lần quét này (mỗi lần quét một phiếu, điền lại không trừ thêm). */
function chargeNow() {
  const c = state.scan && state.scan.charge;
  if (!c || c.owner !== 'anon') return;
  state.scan.charge = null;
  persistDraft();
  charger.charge(c.owner, c.ticket);
}
$('in-qronly').onchange = () => updateScanBtn();
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('view-login').hidden) { refreshCredit(); loadCompany(); } });

/* ---------- Khoá Gemini của công ty: khai một lần, cả công ty dùng chung. Khoá không lưu trên máy này. ---------- */
const needsCompany = () => !!(state.auth && !state.anon && state.auth.me.role !== 'ADMIN');
function renderCompany() {
  const box = $('co-key'), c = state.company;
  box.hidden = !needsCompany() || !c;
  if (box.hidden) return;
  const co = c.company;
  const bad = !co || !co.mainKey || !!co.lastError;
  box.classList.toggle('warn', bad);
  $('co-key-form').hidden = !co;
  $('co-key-title').textContent = !co ? 'Tài khoản chưa được gán công ty' : !co.mainKey ? 'Chưa khai khoá API cho ' + co.name : 'Khoá API công ty: ' + co.mainKey + (co.lastError ? ' (đang lỗi)' : '');
  $('co-key-status').textContent = !co ? 'Liên hệ quản trị viên để được gán công ty trước khi quét.'
    : !co.mainKey ? 'Cần khai khoá thì mới quét được.'
      : co.name + ' · dự phòng: ' + (co.backupKey || 'không có') + (co.lastError ? ' · ' + co.lastError.message : '');
  if (!co || !co.mainKey) box.open = true;
}
async function loadCompany() {
  if (!needsCompany()) { state.company = null; renderCompany(); return; }
  try { state.company = await api('myCompany', []); renderCompany(); } catch (e) { /* mất mạng: lần quét sẽ báo lỗi */ }
}
function openCompanyKey() { const box = $('co-key'); if (box.hidden) return; box.open = true; box.scrollIntoView({ block: 'nearest' }); $('co-key-main').focus(); }
async function saveCompanyKey(ev) {
  ev.preventDefault();
  const btn = $('co-key-save'), err = $('co-key-error');
  err.textContent = '';
  const apiKey = $('co-key-main').value.trim(), backupKey = $('co-key-backup').value.trim();
  if (!apiKey && !backupKey) { err.textContent = 'Chưa nhập khoá.'; return; }
  if (!$('co-key-billing').checked) { err.textContent = 'Hãy xác nhận khoá thuộc dự án Google đã bật thanh toán.'; return; }
  busy(btn, true, 'Đang kiểm tra khoá...');
  try {
    const r = await api('setCompanyKey', [{ apiKey, backupKey, billingConfirmed: true }]);
    state.company = { company: r.company };
    $('co-key-main').value = ''; $('co-key-backup').value = ''; $('co-key-billing').checked = false;
    $('co-key').open = false;
    showOwnQuota(''); renderCompany(); msg(r.message, 'info');
  } catch (e) { err.textContent = splitRetry(e.message).text; }
  finally { busy(btn, false); }
}
$('co-key-form').onsubmit = saveCompanyKey;
$('btn-own-key').onclick = openCompanyKey;

const LIMIT_OPEN_KEY = 'ocrLimitOpen';
/** Ghi chú giới hạn dưới khu chọn tệp: tệp, dung lượng, số lần quét, thời gian, hạn mức AI. */
function renderLimits() {
  const L = state.config.limits, mb = (b) => Math.round(b / 1048576);
  const items = [
    'Tối đa ' + L.maxFiles + ' tệp mỗi tài liệu (ví dụ CCCD 2 mặt = 2 ảnh).',
    'Dung lượng: mỗi tệp tối đa ' + mb(L.maxFileBytes) + ' MB, tổng các tệp tối đa ' + mb(L.maxTotalBytes) + ' MB. Chỉ nhận JPG, PNG, WEBP, PDF; ảnh tự nén JPG, cạnh dài tối đa 2400 px.',
    ...(state.anon ? ['Dùng thử: CV tính 2 lượt, loại khác 1 lượt. Chỉ trừ khi điền được lên FBO (loại chưa có form FBO thì trừ khi quét xong). Quét lỗi không bị trừ.'] : ['Phí đọc AI tính trên khoá Gemini API của công ty, trả trực tiếp cho Google.']),
    state.anon ? 'Đăng nhập tài khoản OCR để quét tài liệu thật bằng khoá của công ty. PDF dài nên tách 5-10 trang mỗi lượt.'
      : 'Số lần quét: tối đa ' + L.scanPer10Min + ' lần mỗi 10 phút cho mỗi tài khoản. PDF dài nên tách 5-10 trang mỗi lượt.',
    'Mỗi lần quét chờ tối đa 120 giây; quá thời gian sẽ tự dừng, hãy quét lại với ít trang hơn. Đang quét có thể bấm Dừng.',
    ...(state.anon ? [] : ['Phiên đăng nhập kéo dài ' + L.sessionHours + ' giờ.']),
    'Hạn mức AI (Gemini) do Google quy định theo phút và theo ngày' + (state.anon ? ', mọi người dùng thử dùng chung' : ', tính theo tài khoản Google của công ty') + '. Hết hạn mức phút: chờ khoảng 1 phút. Hết hạn mức ngày: quét lại được sau ' + dailyResetTime() + ' (đồng hồ đếm ngược tối đa 30 phút, chạy xong vẫn có thể phải chờ đến giờ này).'
  ];
  const box = $('limit-hint');
  box.textContent = '';
  // Thu gọn/mở rộng bằng <details>; trạng thái nhớ lại ở lần mở sau (mặc định thu gọn cho gọn màn hình).
  const det = document.createElement('details');
  det.className = 'limits-box';
  try { det.open = localStorage.getItem(LIMIT_OPEN_KEY) === '1'; } catch (e) { det.open = false; }
  const sum = document.createElement('summary');
  sum.textContent = 'Giới hạn và lưu ý khi quét';
  det.appendChild(sum);
  if (state.anon) {
    det.open = true;
    // Chế độ không đăng nhập bị giới hạn lượt: cảnh báo đứng đầu phần thu gọn.
    const w = document.createElement('div');
    w.className = 'anon-warn';
    w.textContent = '⚠ Dùng thử chạy trên khoá AI miễn phí: Google được dùng dữ liệu gửi lên và có thể có người đọc. Chỉ quét tài liệu mẫu, không quét giấy tờ thật. Mỗi thiết bị ' + L.anonPerDay + ' lượt, cấp lại sau ' + L.anonResetHours + ' giờ; hạn mức chung có thể hết sớm hơn.';
    det.appendChild(w);
  }
  const ul = document.createElement('ul');
  ul.className = 'limits';
  for (const t of items) { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); }
  det.appendChild(ul);
  det.addEventListener('toggle', () => { try { localStorage.setItem(LIMIT_OPEN_KEY, det.open ? '1' : '0'); } catch (e) { /* bỏ qua */ } });
  box.appendChild(det);
}

/** keepDraft: lúc mở lại panel, giữ bản nháp để restoreDraft đọc được. */
function resetScan(keepDraft) {
  showOwnQuota('');
  state.files = []; state.scan = null; state.saved = null; setPhoto(null); setJobs([]);
  if (!keepDraft) setScanDraft(null);
  renderTypes(); renderFiles(); updateScanBtn();
  renderLimits();
  refreshCredit();
  loadCompany();
}

/* ---------- Quét ---------- */
// Tiến trình quét: % là ước lượng theo thời gian các lần quét trước (máy chủ chỉ trả kết quả một lần khi xong).
const SCAN_HIST_KEY = 'ocrScanMs';
const scanHist = () => { try { return JSON.parse(localStorage.getItem(SCAN_HIST_KEY) || '[]'); } catch (e) { return []; } };
const scanProg = { timer: null, t0: 0, stage: 'ai', expected: 0, n: 0, btn: null };
function tickScan() {
  const el = Date.now() - scanProg.t0;
  $('scan-progress').value = estimatePercent(el, scanProg.expected);
  const txt = stageText(scanProg.stage, el, scanProg.expected, scanProg.n);
  $('scan-info').textContent = txt;
  if (scanProg.btn) scanProg.btn.textContent = 'Đang quét... ' + Math.floor(el / 1000) + ' giây';
}
function startScanProgress(btn, n, stage) {
  scanProg.t0 = Date.now(); scanProg.stage = stage; scanProg.n = n; scanProg.btn = btn;
  scanProg.expected = stage === 'qr' ? 3000 : expectedMs(scanHist());
  $('scan-progress').hidden = false; $('scan-info').hidden = false;
  clearInterval(scanProg.timer); scanProg.timer = setInterval(tickScan, 250); tickScan();
}
function setScanStage(stage) {
  if (scanProg.stage === stage) return;
  scanProg.stage = stage;
  if (stage === 'save') scanProg.expected = 4000; // chế độ chỉ QR: không gọi AI
  else if (stage === 'ai') { scanProg.t0 = Date.now(); scanProg.expected = expectedMs(scanHist()); } // bắt đầu đếm lại cho bước gọi AI
  tickScan();
}
function stopScanProgress(success, detail) {
  clearInterval(scanProg.timer); scanProg.timer = null; scanProg.btn = null;
  const bar = $('scan-progress'), info = $('scan-info');
  if (success) {
    const total = Date.now() - scanProg.t0;
    if (scanProg.stage === 'ai') { try { localStorage.setItem(SCAN_HIST_KEY, JSON.stringify(pushDuration(scanHist(), total))); } catch (e) { /* bỏ qua */ } }
    bar.value = 100; info.textContent = 'Quét xong sau ' + (total / 1000).toFixed(1) + ' giây.' + (detail ? ' ' + detail : '');
    setTimeout(() => { if (!scanProg.timer) { bar.hidden = true; info.hidden = true; } }, detail ? 6000 : 1500);
  } else { bar.hidden = true; info.hidden = true; }
}

let scanStop = null; // lượt quét đang chạy, để nút Dừng huỷ
/** Khoá công ty lỗi: báo và mời khai lại. Không chuyển sang dùng thử để dữ liệu thật không đi qua khoá miễn phí. */
function showOwnQuota(text) {
  $('own-quota-text').textContent = text || '';
  $('btn-own-key').hidden = !needsCompany();
  $('own-quota').hidden = !text;
}

async function doScan() {
  const asAnon = state.anon;
  showOwnQuota('');
  msg('');
  const btn = $('btn-scan');
  busy(btn, true, 'Đang quét...');
  const stop = new AbortController();
  scanStop = stop;
  $('btn-stop-scan').hidden = false;
  try {
    // CCCD: đọc mã QR; dữ liệu QR (số CCCD, họ tên đủ dấu, ngày sinh, giới tính, thường trú, ngày cấp) ghi đè kết quả OCR.
    // Chế độ "chỉ QR": QR hợp lệ thì không gọi AI (nhanh); QR không đọc được thì tự quay về OCR như thường.
    // Biển số: chữ rất to, thu ảnh về 1280px cho gửi nhanh hơn (không đổi ảnh gốc đang hiển thị)
    const toSend = state.type === 'BIEN_SO_XE' ? await Promise.all(state.files.map((f) => shrinkBase64(f, 1280))) : state.files;
    const files = toSend.map((f) => ({ mimeType: f.mimeType, base64: f.base64 }));
    const qrFirst = state.type === 'CCCD' && $('in-qronly').checked;
    startScanProgress(btn, files.length, qrFirst ? 'qr' : 'ai');
    let qr = null, qrTask = Promise.resolve(null);
    if (qrFirst) {
      qr = await readCccdQr(state.files).catch(() => null);
    } else if (state.type === 'CCCD') {
      qrTask = readCccdQr(state.files).catch(() => null);
    }
    const skipAiUsed = !!qr; // chỉ true ở chế độ chỉ QR khi QR hợp lệ: backend không gọi AI
    if (qrFirst) setScanStage(skipAiUsed ? 'save' : 'ai');
    // Loại có form FBO: máy chủ chưa trừ lượt, chỉ trừ khi điền được. Loại chưa có form: trừ khi quét xong.
    const deferCharge = hasMapping((await getSettings()).fboMappings, state.type);
    const owner = asAnon ? 'anon' : '';
    const [r, qr2] = await Promise.all([
      asAnon
        ? call('scanAnonymous', [await getDeviceId(), { docType: state.type, files, skipAi: skipAiUsed, deferCharge }], { signal: stop.signal })
        : api('scanDocument', [{ docType: state.type, files, skipAi: skipAiUsed, deferCharge }], false, { signal: stop.signal }),
      qrTask
    ]);
    if (stop.signal.aborted) throw new GasError('Đã dừng.', 'CANCELLED'); // bấm Dừng đúng lúc kết quả vừa về
    stopScanProgress(true); // quét xong: dừng bộ đếm ngay (trước đây không dừng nên giây vẫn chạy tiếp)
    qr = qr || qr2;
    if (!skipAiUsed) clearQuotaWait(); // AI trả kết quả được thì hạn mức không còn là vấn đề
    if (r.charge) r.charge = { ticket: r.charge.ticket, owner };
    if (r.anon) setCredit('anon', r.anon);
    if (state.company && state.company.company && state.company.company.lastError) loadCompany();
    r.data = r.data || {};
    const used = mergeQr(r.data, qr);
    if (qr && skipAiUsed) r.data.quoc_tich = r.data.quoc_tich || 'Việt Nam'; // thẻ CCCD chỉ cấp cho công dân Việt Nam
    r.fileNames = state.files.map((f) => f.name);
    r.anonResult = asAnon;
    state.scan = r;
    renderReview(r.data);
    setJobs(r.data.cong_viec);
    persistDraft();
    cropPhoto(r.data).then(persistDraft); // ảnh chân dung của CV (nếu loại này có): cắt nền, xong thì hiện xem trước
    show('review');
    renderCredit();
    if (skipAiUsed) msg('Chế độ chỉ QR: không dùng AI. Đã lấy số CCCD, họ tên, ngày sinh, giới tính, thường trú, ngày cấp từ mã QR. Quê quán, nơi sinh, ngày hết hạn hãy tự nhập.', 'info');
    else if (used.length) msg('Đã đọc mã QR trên CCCD và dùng cho ' + used.length + ' trường (số CCCD, họ tên, ngày sinh, giới tính, thường trú, ngày cấp). Các trường còn lại lấy từ OCR.', 'info');
    else if (qrFirst) msg('Không đọc được mã QR, đã quét bằng OCR như thường.', 'info');
    if (r.fallbackModel) msg('Máy chủ AI chính đang quá tải nên lượt này đọc bằng model dự phòng (' + r.fallbackModel + '). Hãy kiểm tra kỹ dấu tiếng Việt và các con số.', 'info');
    const tm = r && r.timing;
    stopScanProgress(true, ((tm ? '(AI ' + (tm.aiMs / 1000).toFixed(1) + 's' + (tm.retries ? ', thử lại ' + tm.retries + ' lần' : '') + ')' : '')).trim());
  } catch (e) {
    stopScanProgress(false);
    const r = splitRetry(e.message);
    if (e.code === 'CANCELLED') msg('Đã dừng quét. Máy chủ có thể vẫn xử lý nốt lượt đã gửi.', 'info');
    else if (r.outOfCredit) { msg(r.text); refreshCredit(); }
    else if (r.noCompanyKey) { msg(r.text); loadCompany().then(openCompanyKey); }
    else if (r.ownQuota) { msg(''); showOwnQuota(r.text); loadCompany(); }
    else if (r.seconds) { startQuotaWait(r.seconds); msg(''); } // hết hạn mức: banner đếm ngược thay cho thông báo lỗi
    else msg(r.text);
  }
  finally { scanStop = null; $('btn-stop-scan').hidden = true; if (scanProg.timer) stopScanProgress(false); busy(btn, false); updateScanBtn(); }
}

/* ---------- Bước 3: xem, sửa, điền ---------- */
/** Kết quả không ghi bản ghi: đang dùng không đăng nhập, hoặc lượt này quét không đăng nhập vì hết hạn mức. */
const noSave = () => state.anon || !!(state.scan && state.scan.anonResult);
const typeDef = () => state.config.types.find((t) => t.code === state.type);

function renderReview(data) {
  const t = typeDef();
  $('review-title').textContent = 'Kiểm tra: ' + t.label;
  const vals = toFormValues(t.fields, data);
  const form = $('form'); form.textContent = '';
  for (const f of t.fields) {
    const label = document.createElement('label');
    label.textContent = f.label;
    if (t.required.includes(f.k)) label.className = 'req';
    const el = document.createElement(f.type === 'long' ? 'textarea' : 'input');
    el.name = f.k; el.value = vals[f.k];
    if (f.type === 'number') el.inputMode = 'decimal';
    const note = sourceNote(f.k, data);
    if (note) {
      const hint = document.createElement('span');
      hint.className = 'warn'; hint.textContent = ' (' + note + ')';
      label.appendChild(hint);
      el.addEventListener('input', () => hint.remove(), { once: true });
    }
    label.appendChild(el); form.appendChild(label);
  }
  $('fill-info').textContent = ''; $('fill-progress').hidden = true;
  // Không có nút Lưu: nút Điền vào FBO hiện ngay; tài khoản đăng nhập được ghi bản ghi ngầm khi bấm Điền.
  $('btn-next').hidden = false; $('after-save').hidden = false;
  $('save-info').textContent = 'Kiểm tra, sửa nếu cần rồi bấm Điền vào FBO.';
  const type = state.type;
  getSettings().then(({ fboMappings }) => {
    if (state.type !== type) return;
    const mapped = hasMapping(fboMappings, type);
    $('btn-fill').hidden = !mapped;
    if (!mapped) $('save-info').textContent = 'Loại này chưa có form FBO để điền.';
  });
  form.oninput = state.anon ? () => { setAnonDraft({ type: state.type, data: readForm().data }); } : null;
  if (state.anon) setAnonDraft({ type: state.type, data });
}

function readForm() {
  const t = typeDef();
  const values = {};
  for (const el of $('form').elements) values[el.name] = el.value;
  const { data, errors } = fromFormValues(t.fields, values);
  for (const el of $('form').elements) el.classList.toggle('bad', errors.includes(el.name));
  return { data, errors, t };
}

const silentSave = createSilentSaver((type, data, fileIds) => api('saveRecord', [type, data, fileIds]));

/** Loại chưa có form FBO không có nút Điền: ghi ngầm khi bấm Quét tiếp. */
async function saveUnmapped() {
  if (noSave() || !state.scan || !$('btn-fill').hidden) return;
  const { data, errors, t } = readForm();
  if (!errors.length && !missingRequired(t.required, data).length) silentSave(state.type, data, state.scan.fileIds);
}

/* ---------- Giữ kết quả quét: tắt/mở lại panel hay form FBO vẫn điền tiếp được, không phải quét lại ---------- */
function persistDraft() {
  if (!state.scan || !state.type) return setScanDraft(null);
  return setScanDraft({ type: state.type, data: state.scan.data, fileIds: state.scan.fileIds || [], fileNames: state.scan.fileNames || [], anonResult: !!state.scan.anonResult, charge: state.scan.charge || null, photo: state.photo, jobDone: state.jobDone, saved: state.saved });
}
async function restoreDraft() {
  const d = await getScanDraft();
  if (!d || !state.config || !state.config.types.some((x) => x.code === d.type)) return false;
  state.type = d.type; state.scan = { data: d.data, fileIds: d.fileIds || [], fileNames: d.fileNames || [], anonResult: !!d.anonResult, charge: d.charge || null };
  renderTypes(); renderReview(d.saved ? { ...d.data, ...d.saved.data } : d.data); // giữ phần người dùng đã sửa
  setJobs(d.data.cong_viec); state.jobDone = d.jobDone || []; renderJobs();
  setPhoto(d.photo || null, PHOTO_FORMS[d.type] ? PHOTO_NONE_NOTE : '');
  show('review');
  state.saved = d.saved || null;
  msg('Đã khôi phục kết quả quét trước. Không cần quét lại.');
  return true;
}

/* ---------- Quá trình công tác: mỗi công việc một bản ghi, điền lần lượt, chống điền trùng ---------- */
const jobKey = (j) => [j.cong_ty, j.chuc_danh, j.tu, j.den].join('|');
function setJobs(list) {
  state.jobs = normalizeJobs(list);
  state.jobDone = []; // theo khóa nội dung, không theo số thứ tự: quét lại CV khác thì không dính trạng thái cũ
  renderJobs();
}
const isGridType = () => state.type === 'CV_UNGVIEN'; // hồ sơ ứng viên: lưới nhiều dòng; nhân viên: mỗi công việc một form
const JOB_TEXT = {
  CV_UNGVIEN: ['Quá trình làm việc', 'Mở form hồ sơ ứng viên (Mới hoặc Sửa) và bấm tab "Quá trình làm việc", rồi bấm Điền. Mỗi công việc là một dòng trong lưới. Tool không tự bấm Lưu.'],
  CV_NHANVIEN: ['Quá trình công tác trước đây', 'Mở form "Thêm thông tin quá trình công tác trước đây" ở FBO, bấm Điền, kiểm tra rồi bấm Lưu trên FBO. Mỗi công việc là một bản ghi, điền xong mới sang công việc kế tiếp. Tool không tự bấm Lưu.']
};
function renderJobs() {
  const box = $('jobs-box'), ol = $('jobs-list');
  box.hidden = !state.jobs.length;
  const [head, help] = JOB_TEXT[state.type] || JOB_TEXT.CV_NHANVIEN;
  $('jobs-title').textContent = head; $('jobs-help').textContent = help;
  ol.textContent = '';
  state.jobs.forEach((j, i) => {
    const done = state.jobDone.includes(jobKey(j));
    const f = jobFields(j), m = f.meta;
    const li = document.createElement('li'); if (done) li.className = 'done';
    const t = document.createElement('div'); t.className = 'jt'; t.textContent = (done ? '✓ ' : '') + (j.cong_ty || '(không rõ đơn vị)') + (j.chuc_danh ? ' – ' + j.chuc_danh : '');
    const mm = document.createElement('div'); mm.className = 'jm';
    mm.textContent = 'Theo CV: ' + ([j.tu, j.den].filter(Boolean).join(' → ') || 'không ghi thời gian') +
      ' | Điền: ' + f.fields.ct_tu_ngay + ' → ' + f.fields.ct_den_ngay +
      (m.fromDefault || m.toDefault ? ' (CV thiếu ngày: dùng ngày mặc định)' : m.approx ? ' (ngày ước lượng)' : '') + (done ? ' | Đã điền' : '');
    const b = document.createElement('button'); b.type = 'button'; b.textContent = done ? 'Điền lại' : 'Điền';
    b.onclick = () => (isGridType() ? fillGrid([i]) : fillJob(i));
    li.append(t, mm, b); ol.appendChild(li);
  });
  const left = state.jobs.filter((j) => !state.jobDone.includes(jobKey(j))).length;
  $('btn-job-next').disabled = !left;
  $('btn-job-next').textContent = !left ? 'Đã điền hết ' + state.jobs.length + ' công việc'
    : isGridType() ? 'Điền tất cả vào lưới (' + left + ' công việc)' : 'Điền công việc tiếp theo (' + (state.jobs.length - left + 1) + '/' + state.jobs.length + ')';
}
async function fillGrid(indexes) {
  const info = $('job-info');
  info.textContent = 'Đang điền ' + indexes.length + ' công việc vào lưới...'; info.className = 'hint';
  const btns = Array.from(document.querySelectorAll('#jobs-box button')); btns.forEach((b) => { b.disabled = true; });
  try {
    const r = await fillCandidateJobs(indexes.map((i) => state.jobs[i]));
    if (r.status === 'READ_ONLY') { info.textContent = 'Form đang ở chế độ "' + r.title + '" (chỉ xem). Bấm Mới hoặc Sửa trên form FBO rồi điền lại.'; info.className = 'warn'; }
    else if (r.status === 'NO_GRID') { info.textContent = 'Chưa thấy lưới Quá trình làm việc. Mở form hồ sơ ứng viên, bấm tab "Quá trình làm việc" rồi bấm lại.'; info.className = 'warn'; }
    else {
      r.results.forEach((x, n) => { const key = jobKey(state.jobs[indexes[n]]); if (x !== 'noRow' && !state.jobDone.includes(key)) state.jobDone.push(key); });
      const count = (v) => r.results.filter((x) => x === v).length;
      if (count('filled')) chargeNow();
      info.textContent = 'Đã điền ' + count('filled') + ' dòng.' + (count('exists') ? ' Bỏ qua ' + count('exists') + ' công việc đã có trong lưới.' : '') +
        (count('noRow') ? ' ' + count('noRow') + ' công việc chưa điền được vì không thêm được dòng: bấm Thêm trên lưới rồi điền lại.' : '') + ' Kiểm tra rồi bấm Lưu trên FBO.';
      info.className = count('noRow') ? 'warn' : 'ok';
    }
  } catch (e) { info.textContent = e.message; info.className = 'warn'; }
  finally { btns.forEach((b) => { b.disabled = false; }); renderJobs(); persistDraft(); }
}
async function fillJob(i) {
  const j = state.jobs[i]; if (!j) return;
  const key = jobKey(j);
  const info = $('job-info');
  if (state.jobDone.includes(key) && !confirm('Công việc "' + (j.cong_ty || i + 1) + '" đã điền rồi.\n\nĐiền lại sẽ tạo trùng nếu bạn đã bấm Lưu ở FBO. Chỉ nên điền lại khi bản ghi đó chưa lưu hoặc đã bị xóa.\n\nVẫn điền lại?')) return;
  info.textContent = 'Đang điền công việc ' + (i + 1) + '/' + state.jobs.length + '...'; info.className = 'hint';
  const btns = Array.from(document.querySelectorAll('#jobs-box button')); btns.forEach((b) => { b.disabled = true; });
  const cut = (v) => { v = String(v); return v.length > 40 ? v.slice(0, 40) + '…' : v; };
  try {
    const r = await fillActiveTab('CV_NHANVIEN', state.scan ? state.scan.data : {}, {
      job: i,
      required: ['ct_don_vi', 'ct_tu_ngay', 'ct_den_ngay'], // form đang có bản ghi khác (chưa Lưu) thì hỏi trước khi đè
      confirmEditMode: async (title) => confirm('Form đang ở chế độ: "' + cut(title) + '" (không phải thêm mới).\n\nĐiền tiếp sẽ GHI ĐÈ lên bản ghi đang mở. Vẫn điền?'),
      confirmPartial: async (x) => confirm('Form đang mở chỉ có ' + x.found + '/' + x.total + ' ô khớp với form Quá trình công tác.\n\nVẫn điền?'),
      confirmOverwrite: async (over) => confirm('Form đang có dữ liệu khác (có thể là công việc trước chưa Lưu):\n\n' + over.map((o) => '• ' + (DERIVED_LABELS[o.k] || o.k) + ': "' + cut(o.old) + '" → "' + cut(o.v) + '"').join('\n') + '\n\nGhi đè?')
    });
    if (r.status === 'NO_FORM' || r.status === 'NO_MAPPING') { info.textContent = 'Chưa thấy form "Thêm thông tin quá trình công tác trước đây" ở tab hiện tại. Mở form đó rồi bấm Điền lại.'; info.className = 'warn'; }
    else if (r.status === 'READ_ONLY') { info.textContent = 'Form đang ở chế độ "' + cut(r.title) + '" (chỉ xem). Bấm Mới trên form FBO rồi điền lại.'; info.className = 'warn'; }
    else if (r.status === 'CANCELLED') { info.textContent = 'Đã hủy, không ghi gì vào form.'; info.className = 'warn'; }
    else {
      if (r.filled.length) { state.jobDone.push(key); chargeNow(); }
      const next = state.jobs.findIndex((x) => !state.jobDone.includes(jobKey(x)));
      info.textContent = 'Đã điền ' + r.filled.length + '/' + r.total + ' trường của công việc ' + (i + 1) + '. Kiểm tra rồi bấm Lưu trên FBO' + (next >= 0 ? ', sau đó mở lại form thêm mới và bấm "Điền công việc tiếp theo".' : '. Đã hết công việc.');
      info.className = r.filled.length ? 'ok' : 'warn';
    }
  } catch (e) { info.textContent = e instanceof FillStopped ? 'Đã dừng.' : e.message; info.className = 'warn'; }
  finally { btns.forEach((b) => { b.disabled = false; }); renderJobs(); persistDraft(); }
}
$('btn-job-next').onclick = () => {
  const todo = state.jobs.map((x, i) => i).filter((i) => !state.jobDone.includes(jobKey(state.jobs[i])));
  if (!todo.length) return;
  if (isGridType()) fillGrid(todo); else fillJob(todo[0]);
};

/* ---------- Bước 4: điền FBO ---------- */
/* ---------- Ảnh chân dung trên CV: cắt theo khung AI trả về, hiện xem trước, gắn vào form khi điền ---------- */
const PHOTO_NONE_NOTE = 'Chưa có ảnh chân dung: CV không có ảnh, không cắt được, hoặc Apps Script chưa triển khai bản mới (có khung ảnh). Bạn có thể chọn ảnh từ máy.';
/** p = ảnh (hoặc null); note = lời nhắc khi chưa có ảnh. Loại có ô ảnh trên form thì luôn hiện khung, kể cả khi chưa có ảnh, để chọn bằng tay. */
function setPhoto(p, note) {
  state.photo = p;
  $('photo-box').hidden = !p && !note;
  $('photo-img').hidden = !p; $('photo-row').hidden = !p; $('photo-hint').hidden = !p;
  $('photo-note').textContent = p ? '' : (note || '');
  $('btn-photo-pick').textContent = p ? 'Chọn ảnh khác từ máy...' : 'Chọn ảnh từ máy...';
  if (p) { $('photo-img').src = p.dataUrl; $('in-photo').checked = true; } else $('photo-img').removeAttribute('src');
}
async function cropPhoto(data) {
  setPhoto(null);
  if (!PHOTO_FORMS[state.type]) return;
  const files = state.files.map((f) => ({ mimeType: f.mimeType, base64: f.base64 }));
  const type = state.type, scan = state.scan;
  let p = null;
  try { p = await extractPhoto(files, data); } catch (e) { p = null; } // không cắt được thì thôi, các trường khác vẫn điền
  if (state.type === type && state.scan === scan) setPhoto(p, PHOTO_NONE_NOTE); // người dùng đã quét lại/đổi loại trong lúc cắt thì bỏ
}
/** Chọn ảnh chân dung từ máy: thu nhỏ về cỡ chân dung rồi dùng như ảnh cắt tự động. */
$('btn-photo-pick').onclick = () => $('photo-file').click();
$('photo-file').onchange = async (ev) => {
  const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
  if (!f) return;
  try {
    const url = URL.createObjectURL(f);
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('Không đọc được ảnh')); i.src = url; });
    const k = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    setPhoto({ dataUrl: c.toDataURL('image/jpeg', 0.9), name: 'anh_chan_dung.jpg' }); persistDraft();
  } catch (e) { $('photo-note').textContent = e.message; }
};

async function doFill() {
  msg('');
  const btn = $('btn-fill'), info = $('fill-info'), bar = $('fill-progress');
  // Lấy dữ liệu đang hiển thị trên form
  const { data, errors, t: tt } = readForm();
  if (errors.length) { msg('Có trường số sai định dạng (tô đỏ). Nhập lại bằng số.'); return; }
  const miss = missingRequired(tt.required, data);
  if (miss.length) { msg('Còn thiếu trường bắt buộc: ' + miss.map((k) => tt.fields.find((f) => f.k === k).label).join(', ') + '.'); return; }
  state.saved = { data, anon: noSave() };
  if (state.anon) setAnonDraft({ type: state.type, data });
  persistDraft();
  const type = state.type;
  // Ghi ngầm song song với việc điền: không làm chậm, không báo gì trên giao diện
  const record = state.saved.anon ? Promise.resolve(null) : silentSave(type, data, state.scan.fileIds);
  const syncStatus = (status) => record.then((r) => (r ? api('updateSyncStatus', [type, r.period, r.fileId, status]) : null)).catch(() => {});
  busy(btn, true, 'Đang chuẩn bị...');
  info.textContent = ''; info.className = 'hint';
  bar.hidden = false; bar.removeAttribute('value'); // thanh chạy không xác định trong lúc chờ form
  const t = state.config && state.config.types.find((x) => x.code === state.type);
  const label = (k) => { const f = t && t.fields.find((x) => x.k === k); return f ? f.label : (DERIVED_LABELS[k] || k); };
  const list = (a) => a.map(label).join(', ');
  const typeName = (code) => { const x = state.config && state.config.types.find((y) => y.code === code); return x ? x.label : code; };
  const cut = (v) => { v = String(v); return v.length > 40 ? v.slice(0, 40) + '…' : v; };
  const ctl = new AbortController(), stop = $('btn-stop');
  stop.hidden = false; stop.disabled = false; stop.onclick = () => { stop.disabled = true; ctl.abort(); };
  const opts = {
    signal: ctl.signal,
    required: t ? t.required : [],
    relation: $('in-relation').value,
    photo: state.photo && $('in-photo').checked ? state.photo : null,
    confirmPhotoOverwrite: async () => confirm('Form FBO đang có ảnh chân dung.\n\nThay bằng ảnh cắt từ CV?'),
    onProgress: (p) => {
      const sec = p.elapsed != null ? ' ' + Math.floor(p.elapsed / 1000) + 's' : '';
      if (p.phase === 'tab') { btn.textContent = 'Đang chọn tab FBO...'; info.textContent = 'Điền vào tab: "' + cut(p.title) + '". Hãy giữ nguyên tab này đến khi xong.'; }
      else if (p.phase === 'prepare') btn.textContent = 'Chuẩn bị điền...';
      else if (p.phase === 'form') { if (p.label) info.textContent += ' Nhận diện form: ' + p.label + '.'; }
      else if (p.phase === 'wait') btn.textContent = 'Chờ form FBO...' + sec + ' (thấy ' + p.found + '/' + p.total + ' ô)';
      else if (p.phase === 'check') btn.textContent = 'Kiểm tra dữ liệu có sẵn...';
      else if (p.phase === 'fill') btn.textContent = 'Đang điền...';
    },
    // Form chỉ khớp một phần số ô (có thể là form khác loại, hoặc tab con chưa mở): để người dùng quyết định
    confirmPartial: async (x) => confirm('Form FBO đang mở chỉ có ' + x.found + '/' + x.total + ' ô khớp với loại "' + (t ? t.label : state.type) + '".\n\nCó thể bạn đang mở nhầm form, hoặc một số ô nằm ở tab con chưa mở.\n\nVẫn điền các ô tìm thấy?'),
    // Form đang có dữ liệu khác ở trường bắt buộc (vd mở hồ sơ người khác): hỏi trước khi ghi đè
    confirmOverwrite: async (over) => confirm('Form FBO đang có dữ liệu khác:\n\n' +
      over.map((o) => '• ' + label(o.k) + ': "' + cut(o.old) + '" → "' + cut(o.v) + '"' + (o.foreign ? ' (đang là dữ liệu do tool ' + typeName(o.src) + ' điền)' : '')).join('\n') +
      '\n\nGhi đè bằng dữ liệu vừa quét?')
  };
  let done = false;
  try {
    const r = await fillActiveTab(state.type, state.saved.data, opts);
    if (r.status === 'NO_MAPPING') {
      info.textContent = 'Chưa khai báo ánh xạ trường FBO cho loại này. Mở Cài đặt để khai báo.';
      return;
    }
    if (r.status === 'NO_FORM') {
      info.textContent = 'Bạn chưa mở form cần điền ở tab hiện tại (đã chờ ' + FORM_WAIT_MS / 1000 + ' giây, không thấy ô nào của form "' + (t ? t.label : state.type) + '"). Đăng nhập FBO và mở đúng form (nếu form có nhiều tab, mở tab cần điền), rồi bấm Điền vào FBO lại.';
      info.className = 'warn'; return;
    }
    if (r.status === 'READ_ONLY') {
      info.textContent = 'Form đang ở chế độ "' + cut(r.title) + '" (chỉ xem) nên không điền được. Bấm Mới (thêm) hoặc Sửa trên form FBO rồi bấm Điền vào FBO lại. Kết quả quét vẫn còn.'; info.className = 'warn'; return;
    }
    if (r.status === 'CANCELLED') {
      info.textContent = r.wrongForm ? 'Đã hủy: form đang mở chỉ khớp ' + r.found + '/' + r.selectors + ' ô. Mở đúng form rồi bấm Điền vào FBO lại.' : 'Đã hủy: không ghi đè dữ liệu đang có trên form FBO.';
      info.className = 'warn'; return;
    }
    const parts = ['Đã điền ' + r.filled.length + '/' + r.total + ' trường (' + Math.round(r.filled.length * 100 / (r.total || 1)) + '%)' + (r.filled.length ? ': ' + list(r.filled) : '') + '.'];
    if (r.notFound.length) parts.push('Không thấy ô trên form: ' + list(r.notFound) + '.');
    if (r.empty.length) parts.push('Bỏ qua (OCR không có giá trị, sai định dạng ngày hoặc không khớp mã): ' + list(r.empty) + '.');
    parts.push((r.formName ? 'Form nhận diện: ' + r.formName + '. ' : '') + 'Thấy ' + r.found + '/' + r.selectors + ' ô của form.');
    if (PHOTO_FORMS[state.type]) {
      const ph = { ok: 'Đã gắn ảnh chân dung.', kept: 'Giữ ảnh đang có trên form.', notFound: 'Không thấy ô chọn ảnh trên form.', error: 'Không gắn được ảnh chân dung (chọn ảnh bằng tay).', noPreview: 'Đã chọn ảnh vào ô chọn tệp nhưng form chưa hiện ảnh xem trước. Kiểm tra khung ảnh trước khi Lưu; nếu trống thì bấm Chọn... và chọn ảnh bằng tay.' }[r.photo];
      parts.push(ph || (state.photo ? 'Chưa gắn ảnh chân dung (đã bỏ chọn).' : 'Không có ảnh chân dung để gắn (CV không có ảnh hoặc không cắt được).'));
    }
    if (r.diag) parts.push('Chẩn đoán ô địa chỉ (gửi lại cho người hỗ trợ): ' + r.diag + '.');
    if (r.mainOnly) parts.push('(Trang có khung phụ không phản hồi nên chỉ điền ở khung chính.)');
    if (r.away) parts.push('Lưu ý: đã điền vào tab "' + cut(r.tabTitle) + '", không phải tab bạn đang xem. Quay lại tab đó để kiểm tra.');
    info.textContent = parts.join('\n'); // mỗi ý một dòng
    info.className = r.status === 'FILLED' && !r.away ? 'ok' : 'warn';
    bar.max = r.total || 1; bar.value = r.filled.length; done = true; // thanh hiện tỉ lệ đã điền, giữ lại để NSD xem
    syncStatus(r.status);
    if (r.filled.length) chargeNow();
  } catch (e) {
    if (e instanceof FillStopped) { // bấm Dừng: không đánh dấu lỗi, cho điền lại
      info.textContent = 'Đã dừng. Mở lại tab và form FBO cần điền, rồi bấm "Điền vào FBO" để điền lại.'; info.className = 'warn';
    } else {
      info.textContent = e.message; info.className = 'warn';
      syncStatus('ERROR');
    }
  } finally { stop.hidden = true; stop.onclick = null; if (!done) bar.hidden = true; busy(btn, false); }
}

/* ---------- Dò form: liệt kê ô của tab đang xem, tự sao chép để dán cho người lập ánh xạ ---------- */
async function doInspect() {
  msg('');
  const b = $('btn-inspect'), run = $('inspect-run'), bar = $('inspect-progress'), info = $('inspect-text'), box = $('inspect-box');
  b.disabled = true; box.hidden = true; run.hidden = false; bar.hidden = false;
  // Trình duyệt chỉ trả kết quả một lần khi dò xong, nên % trong lúc chạy là ước lượng theo thời gian
  const t0 = Date.now();
  const tick = () => {
    const ms = Date.now() - t0, pct = Math.min(95, Math.round(100 * (1 - Math.exp(-ms / 1500))));
    bar.value = pct; info.textContent = 'Đang dò form... ' + pct + '% (' + Math.floor(ms / 1000) + ' giây)';
  };
  tick();
  const timer = setInterval(tick, 150);
  try {
    const frames = await inspectFormTab();
    clearInterval(timer);
    const text = formatInspect(frames), n = countControls(frames);
    $('inspect-out').value = text;
    if (!n) { run.hidden = true; msg('Không thấy ô nhập nào ở tab đang xem. Mở form FBO ở tab này rồi bấm Dò form lại.'); return; }
    let copied = true;
    try { await navigator.clipboard.writeText(text); } catch (e) { copied = false; }
    bar.value = 100;
    info.textContent = 'Dò xong 100%: ' + n + ' ô. Kết quả nằm ở khung ngay bên dưới' + (copied ? ', đã sao chép sẵn: dán bằng Ctrl+V.' : '. Chưa tự sao chép được: bấm "Sao chép kết quả".');
    $('inspect-summary').textContent = 'Kết quả dò form (' + n + ' ô)';
    box.hidden = false; box.open = true;
    window.scrollTo(0, 0);
  } catch (e) { run.hidden = true; msg(e.message); }
  finally { clearInterval(timer); b.disabled = false; }
}
async function copyInspect() {
  const out = $('inspect-out');
  try { await navigator.clipboard.writeText(out.value); } catch (e) { out.select(); document.execCommand('copy'); }
  $('inspect-text').textContent = 'Đã sao chép kết quả.';
}
$('btn-inspect-copy').onclick = copyInspect;
$('btn-inspect').onclick = doInspect;

/* ---------- Quyền FBO và đăng nhập FBO ---------- */
async function checkFboPermission() {
  const { fboOrigins } = await getSettings();
  const origins = fboOrigins.map((o) => o + '/*');
  const bar = $('perm-bar');
  bar.dataset.empty = origins.length ? '' : '1';
  $('perm-text').textContent = origins.length ? 'Cần cấp quyền để điền form FBO. ' : 'Chưa có địa chỉ FBO. Thêm địa chỉ ở Cài đặt để điền form. ';
  $('btn-perm').textContent = origins.length ? 'Cấp quyền FBO' : 'Mở Cài đặt';
  bar.hidden = origins.length ? await chrome.permissions.contains({ origins }) : false;
}
async function doFboLogin() {
  msg('');
  const btn = $('btn-fbo-login');
  busy(btn, true, 'Đang điền...');
  try {
    const r = await loginFboActiveTab();
    if (r.skipped) { msg('Tab FBO đã đăng nhập, không cần đăng nhập lại.', 'info'); return; }
    const parts = [r.submitted ? 'Đã điền và bấm Nhận.' : 'Đã điền thông tin đăng nhập.'].concat(r.notes || []);
    msg(parts.join(' '), 'info');
  } catch (e) { msg(e.message); }
  finally { busy(btn, false); }
}

/* ---------- Gắn sự kiện ---------- */
$('btn-perm').onclick = async () => {
  const { fboOrigins } = await getSettings();
  if (!fboOrigins.length) { chrome.runtime.openOptionsPage(); return; }
  const ok = await chrome.permissions.request({ origins: fboOrigins.map((o) => o + '/*') });
  if (ok) $('perm-bar').hidden = true; else msg('Chưa được cấp quyền, nút Điền vào FBO sẽ không hoạt động.');
};
$('btn-fbo-login').onclick = doFboLogin;
$('btn-login').onclick = doLogin;
$('in-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('btn-logout').onclick = () => (state.anon ? exitAnon() : logout('', false));
$('btn-anon').onclick = async () => { msg(''); try { await enterAnon(); } catch (e) { msg(e.message); } };
$('btn-settings').onclick = () => chrome.runtime.openOptionsPage();
$('btn-pick').onclick = () => $('in-files').click();
$('in-files').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
$('btn-scan').onclick = doScan;
$('btn-stop-scan').onclick = () => { if (scanStop) scanStop.abort(); };
$('btn-back').onclick = () => { state.scan = null; if (state.anon) setAnonDraft(null); show('scan'); updateScanBtn(); refreshCredit(); };
$('btn-fill').onclick = doFill;
$('btn-next').onclick = async () => { await saveUnmapped(); if (state.anon) setAnonDraft(null); resetScan(); msg(''); show('scan'); updateScanBtn(); };

const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (state.config) addFiles(e.dataTransfer.files); });
document.addEventListener('paste', (e) => {
  if (!state.config || $('view-scan').hidden) return;
  const files = Array.from(e.clipboardData?.files || []);
  if (files.length) { e.preventDefault(); addFiles(files); }
});

/* ---------- Khởi động ---------- */
(async function init() {
  restoreQuotaWait();
  await refreshRemoteConfig(); // link Apps Script nằm ở Web Admin (Vercel); lấy mới mỗi lần mở, lỗi mạng thì dùng bản đã lưu
  const { gasUrl } = await getSettings();
  if (!gasUrl) { show('login'); msg('Chưa lấy được địa chỉ máy chủ OCR từ Web Admin. Kiểm tra mạng, hoặc liên hệ quản trị viên (biến GAS_WEB_APP_URL trên Vercel).'); return; }
  if (await getAnonMode()) { // còn trong phiên trình duyệt đang dùng chế độ không tài khoản
    try {
      await enterAnon(true);
      const d = await getAnonDraft();
      if (d && state.config.types.some((x) => x.code === d.type)) { state.type = d.type; state.scan = { data: d.data, fileIds: [] }; renderTypes(); renderReview(d.data); show('review'); }
      await restoreDraft(); // bản đầy đủ (ảnh, danh sách công việc, trạng thái) nếu có
      return;
    } catch (e) { await setAnonMode(false); state.anon = false; msg(e.message); }
  }
  const auth = await getAuth();
  if (auth) {
    try {
      const me = await call('checkSession', [auth.token]);
      if (me) { state.auth = { token: auth.token, me }; await enter(true); await restoreDraft(); return; }
    } catch (e) { msg(e.message); }
  }
  if (await tryAutoLogin()) { await enter(true); await restoreDraft(); return; }
  await showLogin();
})();
