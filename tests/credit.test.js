// Dùng thử không đăng nhập: CV 2 lượt, chỉ trừ khi extension báo đã điền, hết thì cấp lại sau 48h, chặn máy đã đăng nhập.
const vm = require('vm'), fs = require('fs'), assert = require('assert'), crypto = require('crypto');
const props = { ANON_DAILY_LIMIT: '3' }; let now = 1000000000000, uuid = 0; const tables = {};
const ctx = {
  console: { log() {}, error() {} },
  Date: class extends Date { static now() { return now; } },
  Utilities: {
    formatDate: (d, tz, f) => (f === 'yyyy-MM-dd' ? '2026-10-28' : '2026-11-27 10:00:00'), getUuid: () => 'uuid-' + (++uuid),
    computeDigest: (_a, s) => Array.from(crypto.createHash('sha256').update(String(s)).digest()),
    base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64url'), DigestAlgorithm: { SHA_256: 1 }
  },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; } }) },
  __tables: tables, __fail: false
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname, '..', 'backend_gas', 'Code.js'), 'utf8'), ctx);
const run = (c) => vm.runInContext(c, ctx);
run(`
  tableRead_ = function (n) { return (__tables[n] || []).map(function (r, i) { const o = { _row: i + 2 }; CREDIT_SHEETS[n].forEach(function (h) { o[h] = r[h] === undefined || r[h] === null ? '' : String(r[h]); }); return o; }); };
  tableWrite_ = function (n, obj) { const t = __tables[n] = __tables[n] || []; const c = Object.assign({}, obj); delete c._row; if (obj._row) t[obj._row - 2] = c; else { t.push(c); obj._row = t.length + 1; } return obj; };
  auth_ = function (t) { return { username: t, role: t === 'admin' ? 'ADMIN' : 'USER', perms: { perm_add: true } }; };
  requireAdmin_ = function (t) { if (t !== 'admin') throw new Error('ADMIN'); return { username: 'admin' }; };
  audit_ = function () {};
  scanCore_ = function (me, payload, anon, ai) { if (ai) throw new Error('dùng thử không được dùng khoá công ty'); if (__fail) throw new Error('Gemini lỗi'); return { data: {}, fileIds: [] }; };
`);
const call = (fn, ...a) => { ctx.__a = a; return JSON.parse(JSON.stringify(run(`${fn}(...__a)`) ?? null)); };

const D = 'device-aaaaaaaaaaaaaaaa';
assert.strictEqual(call('anonCredit', D, 1).remaining, 3);
let r = call('scanAnonymous', D, { docType: 'CV_UNGVIEN', deferCharge: true });
assert.strictEqual(r.anon.remaining, 3, 'chưa điền thì chưa trừ');
assert.strictEqual(call('anonCharge', D, r.charge.ticket).remaining, 1);
assert.strictEqual(call('anonCharge', D, r.charge.ticket).remaining, 1, 'không trừ hai lần');
const parts = r.charge.ticket.split('.');
assert.throws(() => call('anonCharge', D, parts[0] + '.1.' + parts[2]), /không hợp lệ/);
assert.throws(() => call('anonCharge', 'device-bbbbbbbbbbbbbbbb', r.charge.ticket), /không hợp lệ/);
assert.throws(() => call('scanAnonymous', D, { docType: 'CV_UNGVIEN' }), /OUT_OF_CREDIT/);
let v = call('anonCredit', D, 2);
assert.strictEqual(v.resetAt, now + 48 * 3600000);
assert.strictEqual(v.requested, undefined, 'không còn đề nghị gia hạn');
now += 48 * 3600000 + 1;
v = call('anonCredit', D, 2);
assert.deepStrictEqual([v.remaining, v.resetAt], [3, 0]);
ctx.__fail = true; assert.throws(() => call('scanAnonymous', D, { docType: 'CCCD' }), /Gemini/); ctx.__fail = false;
assert.strictEqual(call('anonCredit', D, 1).remaining, 3, 'lỗi không trừ');

// đổi số giờ cấp lại và công tắc chặn máy đã đăng nhập
let cfg = call('setAnonConfig', 'admin', { resetHours: 24, blockTrial: true });
assert.deepStrictEqual([cfg.resetHours, cfg.blockTrial], [24, true]);
assert.throws(() => call('setAnonConfig', 'admin', { resetHours: 0 }), /số nguyên/);
assert.strictEqual(call('bindDevice', 'admin', D), false, 'ADMIN đăng nhập không khoá máy');
assert.strictEqual(call('bindDevice', 'u1', D), true);
v = call('anonCredit', D, 1);
assert.deepStrictEqual([v.blocked, v.remaining], [true, 0]);
assert.throws(() => call('scanAnonymous', D, { docType: 'CCCD' }), /đã đăng nhập tài khoản OCR.*OUT_OF_CREDIT/);
call('setAnonConfig', 'admin', { blockTrial: false });
assert.strictEqual(call('anonCredit', D, 1).remaining, 3);

// tableRead_ / tableWrite_ thật trên sheet giả: giữ số 0 đầu, thoát công thức, cập nhật đúng dòng
{
  const books = {};
  const sheet = () => {
    const rows = []; let max = 2;
    return {
      rows,
      getLastRow: () => rows.length, getLastColumn: () => (rows[0] || []).length, getMaxRows: () => max, insertRowAfter() { max++; }, setFrozenRows() {},
      getRange(r, c, n = 1, m = 1) {
        const api = {
          setValues(v) { v.forEach((line, i) => { const row = rows[r - 1 + i] = rows[r - 1 + i] || []; line.forEach((x, j) => { row[c - 1 + j] = String(x); }); }); return api; },
          getDisplayValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => String((rows[r - 1 + i] || [])[c - 1 + j] || '').replace(/^'/, ''))),
          setFontWeight: () => api, setNumberFormat: () => api
        };
        return api;
      }
    };
  };
  const c2 = { console, SpreadsheetApp: { flush() {} } };
  vm.createContext(c2);
  vm.runInContext(fs.readFileSync(require('path').join(__dirname, '..', 'backend_gas', 'Code.js'), 'utf8'), c2);
  c2.__ss = { getSheetByName: (n) => books[n] || null, insertSheet: (n) => (books[n] = sheet()) };
  vm.runInContext('usersBook_ = function () { return __ss; };', c2);
  const go = (code) => JSON.parse(vm.runInContext('JSON.stringify(' + code + ')', c2));
  go("tableWrite_('CONG_TY', { ma: '000123', ten: '=HYPERLINK(1)', users: 'a' })._row");
  go("tableWrite_('CONG_TY', { ma: 'b', ten: 'B' })._row");
  let rows = go("tableRead_('CONG_TY')");
  assert.deepStrictEqual(rows.map((x) => [x._row, x.ma, x.ten]), [[2, '000123', '=HYPERLINK(1)'], [3, 'b', 'B']]);
  assert.strictEqual(books.CONG_TY.rows[1][1].charAt(0), "'", 'chuỗi giống công thức được thoát');
  go("(function () { const x = tableRead_('CONG_TY')[0]; x.users = 'a,b'; tableWrite_('CONG_TY', x); return 1; })()");
  assert.deepStrictEqual(go("tableRead_('CONG_TY')").map((x) => x.users), ['a,b', '']);
}
console.log('credit test ok');
