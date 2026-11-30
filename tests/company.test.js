// Công ty khách: tối đa 3 tài khoản, khai khoá một lần dùng chung, không mượn khoá FAST, không trả khoá về giao diện, không trừ lượt.
const vm = require('vm'), fs = require('fs'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const K = (c) => 'AIzaSy' + c.repeat(33);
const SHARED = K('A'), MAIN = K('B'), BAK = K('C'), OTHER = K('D');
const props = { GEMINI_API_KEY: SHARED, GEMINI_FALLBACK_MODEL: 'off' };
const store = {}, tables = {}, sent = [], usage = [];
let plan = [], uuid = 0;
const resp = (c, t) => ({ getResponseCode: () => c, getContentText: () => t || '{}' });
const OK = resp(200, JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"so_cccd":"9"}' }] } }] }));
const users = [{ username: 'admin', role: 'ADMIN' }, ...['a1', 'a2', 'a3', 'a4', 'b1', 'le'].map((u) => ({ username: u, role: 'USER' }))];
const ctx = {
  console: { log() {}, error() {} }, __tables: tables, __users: users,
  Utilities: { sleep() {}, formatDate: (d, tz, f) => (f === 'yyyy-MM-dd' ? '2026-11-27' : '2026-11-27 10:00:00'), getUuid: () => String(++uuid).padStart(12, '0') + '-id', computeDigest: (a, s) => Array.from(crypto.createHash('sha256').update(String(s)).digest()), base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64url'), DigestAlgorithm: { SHA_256: 1 } },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; }, getProperties: () => Object.assign({}, props) }) },
  CacheService: { getScriptCache: () => ({ get: (k) => (k in store ? store[k] : null), put: (k, v) => { store[k] = v; }, remove: (k) => { delete store[k]; } }) },
  UrlFetchApp: { fetch: (u, o) => { sent.push(o.headers['x-goog-api-key']); const r = plan.shift(); if (!r) throw new Error('hết kịch bản'); return r; } }
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backend_gas', 'Code.js'), 'utf8'), ctx);
const js = (c) => vm.runInContext(c, ctx);
js(`
  tableRead_ = function (n) { return (__tables[n] || []).map(function (r, i) { const o = { _row: i + 2 }; CREDIT_SHEETS[n].forEach(function (h) { o[h] = r[h] === undefined || r[h] === null ? '' : String(r[h]); }); return o; }); };
  tableWrite_ = function (n, obj) { const t = __tables[n] = __tables[n] || []; const c = Object.assign({}, obj); delete c._row; if (obj._row) t[obj._row - 2] = c; else { t.push(c); obj._row = t.length + 1; } return obj; };
  readUsers_ = function () { return { list: __users }; };
  auth_ = function (t) { const u = __users.filter(function (x) { return x.username === t; })[0]; if (!u) throw new Error('SESSION_EXPIRED'); return { username: u.username, role: u.role, perms: { perm_add: true } }; };
  audit_ = function () {};
`);
const call = (fn, ...a) => { ctx.__a = a; return JSON.parse(JSON.stringify(js(`${fn}(...__a)`) ?? null)); };

// chỉ ADMIN lập công ty; tối đa 3 tài khoản; một tài khoản chỉ thuộc một công ty
assert.throws(() => call('saveCompany', 'a1', { name: 'X', users: [] }), /ADMIN/);
assert.throws(() => call('saveCompany', 'admin', { name: 'Cty A', users: ['a1', 'a2', 'a3', 'a4'] }), /tối đa 3/);
assert.throws(() => call('saveCompany', 'admin', { name: 'Cty A', users: ['khong'] }), /Không tìm thấy/);
assert.throws(() => call('saveCompany', 'admin', { name: 'Cty A', users: ['admin'] }), /ADMIN/);
const A = call('saveCompany', 'admin', { name: 'Cty A', users: ['a1', 'a2', 'a3'] })[0];
assert.throws(() => call('saveCompany', 'admin', { name: 'cty a', users: [] }), /đã tồn tại/);
assert.throws(() => call('saveCompany', 'admin', { name: 'Cty B', users: ['a1'] }), /đang thuộc/);
const B = call('saveCompany', 'admin', { name: 'Cty B', users: ['b1'] })[1];

// chưa gán công ty / chưa khai khoá: không quét được, không dùng khoá FAST
assert.throws(() => call('companyAi_', 'le', { docType: 'CCCD' }), /chưa được gán công ty/);
assert.throws(() => call('companyAi_', 'a1', { docType: 'CCCD' }), /chưa khai khoá.*NO_COMPANY_KEY/);
assert.deepStrictEqual(call('companyAi_', 'a1', { docType: 'CCCD', skipAi: true }).keys, []);

// khai khoá: phải xác nhận thanh toán, không trùng khoá FAST / công ty khác, thử trước khi lưu
assert.throws(() => call('setCompanyKey', 'le', { apiKey: MAIN, billingConfirmed: true }), /chưa được gán/);
assert.throws(() => call('setCompanyKey', 'a1', { apiKey: MAIN }), /bật thanh toán/);
assert.throws(() => call('setCompanyKey', 'a1', { apiKey: SHARED, billingConfirmed: true }), /nơi khác/);
assert.throws(() => call('setCompanyKey', 'a1', { apiKey: MAIN, backupKey: MAIN, billingConfirmed: true }), /khác khoá chính/);
plan = [resp(400, '{"error":{"message":"API key not valid"}}')];
assert.throws(() => call('setCompanyKey', 'a1', { apiKey: MAIN, billingConfirmed: true }), /Chưa lưu/);
assert.strictEqual(props['CO_KEY_' + A.id], undefined);
plan = [OK, OK];
const saved = call('setCompanyKey', 'a1', { apiKey: MAIN, backupKey: BAK, billingConfirmed: true });
assert.deepStrictEqual([saved.company.mainKey, saved.company.backupKey], ['••••BBBB', '••••CCCC']);
assert.ok(!JSON.stringify([saved, call('myCompany', 'a2'), call('listCompanies', 'admin')]).includes(MAIN), 'không trả khoá về giao diện');
assert.throws(() => call('setCompanyKey', 'b1', { apiKey: MAIN, billingConfirmed: true }), /nơi khác/);
// người dùng công ty B không sửa được công ty A dù gửi companyId
plan = [OK];
assert.strictEqual(call('setCompanyKey', 'b1', { companyId: A.id, apiKey: OTHER, billingConfirmed: true }).company.id, B.id);
assert.strictEqual(props['CO_KEY_' + A.id], MAIN);

// khai một lần, cả công ty dùng chung
const scanAs = (u) => { js(`USER_AI_ = companyAi_('${u}', { docType: 'CCCD' })`); sent.length = 0; return js("callGemini_(DOC_TYPES.CCCD, [{ mimeType: 'image/jpeg', b64: 'x' }])"); };
plan = [OK]; assert.strictEqual(scanAs('a3').so_cccd, '9'); assert.deepStrictEqual(sent, [MAIN]);
// 402 (hết số dư) và 429: chuyển khoá dự phòng của chính công ty đó
plan = [resp(402), OK]; scanAs('a2'); assert.deepStrictEqual(sent, [MAIN, BAK]);
Object.keys(store).forEach((k) => delete store[k]);
plan = [resp(402), resp(402)];
let err;
try { scanAs('a1'); } catch (e) { err = e; }
assert.ok(/hết số dư.*\[\[OWN_QUOTA\]\]/.test(err.message), err && err.message);
assert.deepStrictEqual(sent, [MAIN, BAK], 'không bao giờ dùng khoá FAST');
ctx.__e = err; js(`noteCompanyKey_('${A.id}', __e)`);
assert.ok(/hết số dư/.test(call('listCompanies', 'admin')[0].lastError.message));
js(`noteCompanyKey_('${A.id}', null)`);
assert.strictEqual(call('listCompanies', 'admin')[0].lastError, null);

// ADMIN / khoá FAST: USER_AI_ = null
js('USER_AI_ = null'); sent.length = 0; plan = [OK];
js("callGemini_(DOC_TYPES.CCCD, [{ mimeType: 'image/jpeg', b64: 'x' }])");
assert.deepStrictEqual(sent, [SHARED]);

// quét của người dùng đăng nhập: không còn trừ lượt hay phiếu trừ
js("scanCore_ = function (me, p, anon, ai) { return { data: {}, ai: ai && ai.company }; };");
const r = call('scanDocument', 'a1', { docType: 'CV_UNGVIEN', deferCharge: true });
assert.deepStrictEqual(r, { data: {}, ai: A.id });
assert.strictEqual(call('scanDocument', 'admin', { docType: 'CCCD' }).ai, null);

// thống kê tháng theo công ty
js("logTokens_('u:a1', [{ model: 'm', vao: 100, ra: 10 }], 'rieng'); logTokens_('u:a2', [{ model: 'm', vao: 50, ra: 5 }], 'rieng'); logTokens_('u:b1', [{ model: 'm', vao: 7, ra: 1 }], 'rieng')");
assert.deepStrictEqual(call('listCompanies', 'admin')[0].usage, { month: '2026-11', scans: 2, tokensIn: 150, tokensOut: 15 });

// xoá khoá, xoá tài khoản khỏi công ty, xoá công ty
assert.strictEqual(call('setCompanyKey', 'a2', { clearBackup: true }).company.backupKey, '');
call('setCompanyKey', 'admin', { companyId: A.id, clear: true });
assert.strictEqual(props['CO_KEY_' + A.id], undefined);
js("companyForgetUser_('a1')");
assert.deepStrictEqual(call('myCompany', 'a1'), { company: null });
assert.strictEqual(call('deleteCompany', 'admin', B.id).length, 1);
assert.strictEqual(props['CO_KEY_' + B.id], undefined);
assert.deepStrictEqual(call('myCompany', 'b1'), { company: null });
// các hàm thu tiền đã gỡ
['myCredit', 'chargeScan', 'creditTopup', 'creditSaveTiers', 'creditReport', 'anonRequestTopup', 'setUserAiKey'].forEach((n) => assert.strictEqual(js(`API_ACTIONS.${n}`), undefined, n));
console.log('company test ok');
