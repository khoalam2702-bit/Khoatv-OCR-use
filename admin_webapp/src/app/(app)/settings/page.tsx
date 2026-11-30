'use client';
import { useCallback, useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { api, errMsg } from '@/lib/api';
import { PageTitle } from '@/components/ui';
import { Sparkles } from 'lucide-react';
import TrialSettings from './TrialSettings';

interface Slot { set: boolean; hint: string; waitSec?: number }
interface AiConfig { model: string; defaultModel: string; tier: '' | 'free' | 'paid'; main: Slot; backup: Slot; backups?: Slot[]; tested?: string[] }
interface TestRow { slot: string; label: string; set: boolean; hint?: string; ok?: boolean; warn?: boolean; message?: string }

export default function SettingsPage() {
  const { data } = useSession();
  const [cfg, setCfg] = useState<AiConfig | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [backupKeys, setBackupKeys] = useState<string[]>(['', '', '', '']);
  const [clearBackups, setClearBackups] = useState<boolean[]>([false, false, false, false]);
  const [model, setModel] = useState('');
  const [tier, setTier] = useState<'' | 'free' | 'paid'>('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [rows, setRows] = useState<TestRow[] | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = (c: AiConfig) => { setCfg(c); setModel(c.model); setTier(c.tier); };
  const load = useCallback(() => { api<AiConfig>('getAiConfig').then(apply).catch((e) => setErr(errMsg(e))); }, []);
  useEffect(() => { load(); }, [load]);

  if (data && data.me.role !== 'ADMIN') return <p className="rounded bg-amber-50 p-3 text-sm text-amber-800">Chỉ quản trị viên được xem trang này.</p>;

  async function save(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setOk(''); setRows(null); setBusy(true);
    try {
      const patch: Record<string, unknown> = { model, tier };
      if (apiKey.trim()) patch.apiKey = apiKey.trim();
      if (backupKeys.some((k) => k.trim())) patch.backupKeys = backupKeys.map((k) => k.trim());
      const clr = clearBackups.map((c, i) => (c && !backupKeys[i].trim() ? i + 1 : 0)).filter(Boolean);
      if (clr.length) patch.clearBackups = clr;
      const c = await api<AiConfig>('setAiConfig', [patch]);
      apply(c); setApiKey(''); setBackupKeys(['', '', '', '']); setClearBackups([false, false, false, false]);
      setOk('Đã lưu cấu hình AI.' + (c.tested?.length ? ' Đã thử: ' + c.tested.join('; ') + '.' : ''));
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  }
  async function test() {
    setErr(''); setOk(''); setBusy(true);
    try { setRows(await api<TestRow[]>('testAiConfig')); } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  }

  const baks: Slot[] = cfg ? (cfg.backups ?? [cfg.backup]) : [];
  const setBak = (i: number, v: string) => setBackupKeys((a) => a.map((x, j) => (j === i ? v : x)));
  const setClr = (i: number, v: boolean) => setClearBackups((a) => a.map((x, j) => (j === i ? v : x)));
  const slotText = (s: Slot) => (s.set ? `Đã khai báo (${s.hint})${s.waitSec ? ` — đang tạm nghỉ ~${Math.max(1, Math.round(s.waitSec / 60))} phút (hết hạn mức/lỗi), hệ thống tự dùng khoá khác` : ''}` : 'Chưa khai báo');
  return (
    <div className="space-y-8">
    <div className="max-w-2xl space-y-4">
      <PageTitle icon={Sparkles} title="Cài đặt AI (Gemini)" />
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        <p className="font-medium">Các khoá ở đây là của FAST: chỉ dùng cho quét dùng thử (không đăng nhập) và tài khoản ADMIN. Hãy khai khoá miễn phí.</p>
        <p className="mt-1">Với khoá miễn phí, Google được dùng dữ liệu gửi lên để cải thiện sản phẩm và có thể có người đọc: chỉ dùng thử bằng dữ liệu mẫu. Công ty khách dùng khoá riêng khai ở mục &quot;Công ty &amp; khoá API&quot;, không bao giờ mượn khoá ở đây.</p>
      </div>
      <form onSubmit={save} className="space-y-3 rounded-lg border bg-white p-4">
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div><span className="text-slate-500">Khoá chính</span><div className="font-medium">{cfg ? slotText(cfg.main) : '...'}</div></div>
          {[0, 1, 2, 3].map((i) => (
            <div key={i}><span className="text-slate-500">Khoá dự phòng {i + 1}</span><div className="font-medium">{cfg ? slotText(baks[i] ?? { set: false, hint: '' }) : '...'}</div></div>
          ))}
        </div>
        <p className="rounded bg-slate-50 p-2 text-xs text-slate-600">Thứ tự dùng: khoá chính, khi hết hạn mức (hoặc bị từ chối, lỗi máy chủ) thì lần lượt dự phòng 1, 2, 3, 4. Mỗi khoá nên tạo ở một dự án Google khác nhau để hạn mức độc lập. Ô để trống = giữ nguyên khoá đang lưu.</p>
        <label className="block text-sm">Khoá chính — để trống nếu không đổi
          <input type="password" autoComplete="new-password" spellCheck={false} className="mt-1 w-full rounded border px-2 py-1.5 font-mono" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={cfg?.main.set ? `Đang dùng ${cfg.main.hint}, để trống nếu không đổi` : 'AIza...'} />
        </label>
        {[0, 1, 2, 3].map((i) => (
          <div key={i}>
            <label className="block text-sm">Khoá dự phòng {i + 1} — để trống nếu không đổi
              <input type="password" autoComplete="new-password" spellCheck={false} className="mt-1 w-full rounded border px-2 py-1.5 font-mono" value={backupKeys[i]} onChange={(e) => setBak(i, e.target.value)} placeholder={baks[i]?.set ? `Đang dùng ${baks[i].hint}, để trống nếu không đổi` : 'AIza...'} />
            </label>
            {baks[i]?.set && !backupKeys[i].trim() && (
              <label className="mt-1 flex items-center gap-2 text-xs"><input type="checkbox" checked={clearBackups[i]} onChange={(e) => setClr(i, e.target.checked)} /> Xoá khoá dự phòng {i + 1} đang lưu</label>
            )}
          </div>
        ))}
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm">Gói của khoá chính
            <select className="mt-1 w-full rounded border px-2 py-1.5" value={tier} onChange={(e) => setTier(e.target.value as '' | 'free' | 'paid')}>
              <option value="">Chưa chọn</option><option value="paid">Trả phí</option><option value="free">Miễn phí</option>
            </select>
          </label>
          <label className="block text-sm">Model
            <input className="mt-1 w-full rounded border px-2 py-1.5 font-mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder={cfg?.defaultModel} />
          </label>
        </div>
        <p className="text-xs text-slate-500">Khi lưu, hệ thống gọi thử Gemini 1 lần với khoá mới. Khoá sai thì không lưu gì.</p>
        {err && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>}
        {ok && <p role="status" className="rounded bg-green-50 p-2 text-sm text-green-700">{ok}</p>}
        <div className="flex gap-2">
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Đang xử lý...' : 'Kiểm tra và lưu'}</button>
          <button type="button" className="btn" disabled={busy} onClick={test}>Kiểm tra khoá đang dùng</button>
        </div>
      </form>
      {rows && (
        <ul className="space-y-1 rounded-lg border bg-white p-3 text-sm">
          {rows.map((r) => (
            <li key={r.slot} className={!r.set ? 'text-slate-500' : r.ok ? (r.warn ? 'text-amber-700' : 'text-green-700') : 'text-red-700'}>
              {r.label}: {!r.set ? 'chưa khai báo' : `${r.hint} — ${r.message}`}
            </li>
          ))}
        </ul>
      )}
      <TrialSettings />
    </div>
    </div>
  );
}
