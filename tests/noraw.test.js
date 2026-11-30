// Không lưu ảnh gốc: scanCore_ không tạo tệp Drive; saveRecord chỉ nhận mã lượt quét của đúng người quét.
const fs = require('fs'), vm = require('vm'), assert = require('assert'), crypto = require('crypto');
let n = 0;
const props = {};
const ctx = {
  console,
  Utilities: {
    getUuid: () => crypto.randomUUID(),
    DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
    computeDigest: (a, s) => [...crypto.createHash('sha256').update(String(s)).digest()],
    base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
  },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) }
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../backend_gas/Code.js', 'utf8'), ctx);
const id = ctx.newScanId_('user01');
assert.match(id, /^[A-Za-z0-9_-]{20,80}$/);
assert.ok(ctx.ownsScanId_('user01', id));
assert.ok(!ctx.ownsScanId_('user02', id), 'mã của người khác bị từ chối');
assert.ok(!ctx.ownsScanId_('user01', id.slice(0, -1) + (id.endsWith('a') ? 'b' : 'a')), 'mã bị sửa bị từ chối');
assert.ok(!ctx.ownsScanId_('user01', 'x'.repeat(33)));
assert.notStrictEqual(ctx.newScanId_('user01'), id);
const src = fs.readFileSync(__dirname + '/../backend_gas/Code.js', 'utf8');
assert.ok(!/createFile\(/.test(src), 'backend không còn tạo tệp trên Drive');
console.log('OK noraw');
