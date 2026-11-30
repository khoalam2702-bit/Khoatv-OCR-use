import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupCccdIssuer, enrichData } from '../lib/dm.js';

test('Nơi cấp CCCD -> mã BCA / C06 / C72', () => {
  assert.equal(lookupCccdIssuer('BỘ CÔNG AN'), 'BCA');
  assert.equal(lookupCccdIssuer('Bộ Công an / MINISTRY OF PUBLIC SECURITY'), 'BCA');
  assert.equal(lookupCccdIssuer('CỤC TRƯỞNG CỤC CẢNH SÁT QUẢN LÝ HÀNH CHÍNH VỀ TRẬT TỰ XÃ HỘI'), 'C06');
  assert.equal(lookupCccdIssuer('Cục Cảnh sát QLHC về TTXH'), 'C06');
  assert.equal(lookupCccdIssuer('CỤC TRƯỞNG CỤC CẢNH SÁT ĐKQL CƯ TRÚ VÀ DLQG VỀ DÂN CƯ'), 'C72');
  assert.equal(lookupCccdIssuer('Cục Cảnh sát đăng ký, quản lý cư trú và dữ liệu quốc gia về dân cư'), 'C72');
  assert.equal(lookupCccdIssuer('Công an TP. Đà Nẵng'), '');
  assert.equal(lookupCccdIssuer(null), '');
});
test('CCCD: thêm mã nơi cấp, loại khác không thêm', () => {
  assert.equal(enrichData('CCCD', { noi_cap: 'BỘ CÔNG AN' }, null).cccd_noi_cap_ma, 'BCA');
  assert.equal(enrichData('HO_CHIEU', { noi_cap: 'Bộ Công an' }, null).cccd_noi_cap_ma, undefined);
});
