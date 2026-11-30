'use client';
import { useEffect, useState } from 'react';
import { api, errMsg } from '@/lib/api';
import NumberInput from '@/components/NumberInput';
import type { AnonConfig } from '@/lib/types';

/** Hạn mức quét dùng thử (không đăng nhập), dùng các khoá khai ở trên. */
export default function TrialSettings() {
  const [cfg, setCfg] = useState<AnonConfig | null>(null);
  const [f, setF] = useState({ perDevice: '', resetHours: '', global: '', blockTrial: true });
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const apply = (c: AnonConfig) => { setCfg(c); setF({ perDevice: String(c.perDevice), resetHours: String(c.resetHours), global: String(c.global), blockTrial: c.blockTrial }); };
  useEffect(() => { api<AnonConfig>('getAnonConfig').then(apply).catch((e) => setErr(errMsg(e))); }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setOk(''); setBusy(true);
    try {
      const num = (v: string) => (v === '' ? undefined : Number(v));
      apply(await api<AnonConfig>('setAnonConfig', [{ perDevice: num(f.perDevice), resetHours: num(f.resetHours), global: num(f.global), blockTrial: f.blockTrial }]));
      setOk('Đã lưu hạn mức dùng thử.');
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  }
  const field = (key: 'perDevice' | 'resetHours' | 'global', label: string) => (
    <label className="block text-sm">{label}<NumberInput value={f[key]} onValue={(v) => setF((s) => ({ ...s, [key]: v }))} /></label>
  );
  return (
    <form onSubmit={save} className="card space-y-3 p-4">
      <h2 className="font-semibold">Dùng thử (không đăng nhập)</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        {field('perDevice', 'Lượt mỗi thiết bị (0 = tắt)')}
        {field('resetHours', 'Cấp lại sau (giờ)')}
        {field('global', 'Trần chung mỗi ngày')}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.blockTrial} onChange={(e) => setF((s) => ({ ...s, blockTrial: e.target.checked }))} />Máy đã đăng nhập tài khoản OCR thì không còn lượt dùng thử</label>
      {cfg && <p className="text-xs text-slate-500">Hôm nay: {cfg.today.total} lượt từ {cfg.today.devices} thiết bị. CV tính 2 lượt, loại khác 1 lượt.</p>}
      {err && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>}
      {ok && <p role="status" className="fixed bottom-4 right-4 z-50 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800 shadow-lg">{ok}</p>}
      <button className="btn btn-primary" disabled={busy || !cfg}>Lưu hạn mức</button>
    </form>
  );
}
