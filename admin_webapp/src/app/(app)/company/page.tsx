'use client';
import { useCallback, useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { api, errMsg } from '@/lib/api';
import Modal from '@/components/Modal';
import { Badge, PageTitle } from '@/components/ui';
import { nf } from '@/lib/format';
import { AlertTriangle, Building2, CheckCircle2, Plus } from 'lucide-react';
import type { Company, UserLite } from '@/lib/types';

interface Form { id: string; name: string; users: string[] }

export default function CompanyPage() {
  const { data } = useSession();
  const admin = data?.me.role === 'ADMIN';
  const [list, setList] = useState<Company[] | null>(null);
  const [users, setUsers] = useState<UserLite[]>([]);
  const [edit, setEdit] = useState<Form | null>(null);
  const [keyFor, setKeyFor] = useState<Company | null>(null);
  const [main, setMain] = useState('');
  const [backup, setBackup] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [err, setErr] = useState('');
  const [formErr, setFormErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);

  const role = data?.me.role;
  const load = useCallback(async () => {
    if (!role) return;
    try {
      if (role === 'ADMIN') {
        const [c, u] = await Promise.all([api<Company[]>('listCompanies'), api<UserLite[]>('listUsers')]);
        setList(c); setUsers(u);
      } else {
        const r = await api<{ company: Company | null }>('myCompany');
        setList(r.company ? [r.company] : []);
      }
    } catch (e) { setErr(errMsg(e)); }
  }, [role]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!ok) return; const t = setTimeout(() => setOk(''), 8000); return () => clearTimeout(t); }, [ok]);

  const openKey = (c: Company) => { setKeyFor(c); setMain(''); setBackup(''); setConfirmed(false); setFormErr(''); };

  async function saveCompany(e: React.FormEvent) {
    e.preventDefault();
    if (!edit) return;
    setFormErr(''); setBusy(true);
    try { setList(await api<Company[]>('saveCompany', [edit])); setEdit(null); setOk(`Đã lưu công ty ${edit.name}.`); }
    catch (x) { setFormErr(errMsg(x)); } finally { setBusy(false); }
  }
  async function removeCompany(c: Company) {
    if (!confirm(`Xoá công ty "${c.name}" và khoá API đã khai? Tài khoản của công ty sẽ không quét được nữa. Bản ghi đã quét vẫn giữ.`)) return;
    try { setList(await api<Company[]>('deleteCompany', [c.id])); setOk(`Đã xoá công ty ${c.name}.`); } catch (x) { setErr(errMsg(x)); }
  }
  async function sendKey(patch: Record<string, unknown>) {
    if (!keyFor) return;
    setFormErr(''); setBusy(true);
    try {
      const r = await api<{ message: string }>('setCompanyKey', [{ companyId: keyFor.id, ...patch }]);
      setKeyFor(null); setMain(''); setBackup(''); setOk(r.message); await load();
    } catch (x) { setFormErr(errMsg(x)); } finally { setBusy(false); }
  }

  // tài khoản chọn được: USER chưa thuộc công ty khác
  const choices = users.filter((u) => u.role === 'USER' && (!u.company || (edit && list?.find((c) => c.id === edit.id)?.users.includes(u.username))));
  const toggle = (name: string, on: boolean) => edit && setEdit({ ...edit, users: on ? [...edit.users, name] : edit.users.filter((u) => u !== name) });

  return (
    <div className="space-y-3">
      <PageTitle icon={Building2} title={admin ? 'Công ty khách và khoá API' : 'Khoá API của công ty'}>
        {admin && <button className="btn btn-primary" onClick={() => { setFormErr(''); setEdit({ id: '', name: '', users: [] }); }}><Plus size={15} aria-hidden />Thêm công ty</button>}
      </PageTitle>
      <div className="rounded-lg border bg-sky-50 p-3 text-sm text-sky-900">
        <p>Công ty khách tự tạo khoá Gemini ở Google AI Studio, <b>bật thanh toán</b> cho dự án của khoá và trả phí trực tiếp cho Google. Khai một lần, cả công ty dùng chung (tối đa 3 tài khoản).</p>
        <p className="mt-1">Khoá chỉ lưu trên máy chủ, không hiển thị lại. Với khoá đã bật thanh toán, Google không dùng dữ liệu gửi lên để cải thiện sản phẩm, nhưng vẫn lưu nhật ký trong thời gian giới hạn.</p>
      </div>
      {err && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>}
      {ok && <p role="status" className="fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800 shadow-lg">{ok}</p>}
      {list === null && !err && <p className="text-sm text-slate-500">Đang tải...</p>}
      {list?.length === 0 && <p className="card p-3 text-sm text-slate-600">{admin ? 'Chưa có công ty nào.' : 'Tài khoản của bạn chưa được gán công ty. Liên hệ quản trị viên.'}</p>}
      {list?.map((c) => (
        <section key={c.id} className="card space-y-2 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{c.name}</h2>
            {c.lastError ? <Badge tone="red" icon={AlertTriangle}>Khoá lỗi</Badge> : c.mainKey ? <Badge tone="green" icon={CheckCircle2}>Đã khai khoá</Badge> : <Badge tone="amber">Chưa khai khoá</Badge>}
            <div className="ml-auto flex flex-wrap gap-2">
              <button className="btn btn-primary" onClick={() => openKey(c)}>{c.mainKey ? 'Đổi khoá' : 'Khai khoá'}</button>
              {admin && <button className="btn" onClick={() => { setFormErr(''); setEdit({ id: c.id, name: c.name, users: [...c.users] }); }}>Sửa</button>}
              {admin && <button className="btn btn-outline-danger" onClick={() => void removeCompany(c)}>Xoá</button>}
            </div>
          </div>
          <p className="text-sm">Tài khoản ({c.users.length}/{c.maxUsers}): {c.users.join(', ') || 'chưa gán'}</p>
          <p className="text-sm">Khoá chính: <b>{c.mainKey || 'chưa khai'}</b> · Dự phòng: <b>{c.backupKey || 'không có'}</b></p>
          {c.usage && <p className="text-sm text-slate-600">Tháng {c.usage.month}: {nf.format(c.usage.scans)} lần quét · token vào {nf.format(c.usage.tokensIn)} · token ra {nf.format(c.usage.tokensOut)} (chỉ tính phần qua hệ thống này)</p>}
          {c.lastError && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{c.lastError.time}: {c.lastError.message}</p>}
        </section>
      ))}

      {edit && (
        <Modal title={edit.id ? 'Sửa công ty' : 'Thêm công ty'} onClose={() => setEdit(null)}>
          <form onSubmit={saveCompany} className="space-y-3">
            <div><label className="label" htmlFor="co-name">Tên công ty</label><input id="co-name" className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required minLength={2} maxLength={100} /></div>
            <fieldset className="max-h-60 space-y-1 overflow-auto rounded border p-3">
              <legend className="px-1 text-xs text-slate-600">Tài khoản của công ty ({edit.users.length}/3)</legend>
              {choices.map((u) => (
                <label key={u.username} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={edit.users.includes(u.username)} disabled={!edit.users.includes(u.username) && edit.users.length >= 3} onChange={(e) => toggle(u.username, e.target.checked)} />
                  {u.username}{u.full_name ? ` – ${u.full_name}` : ''}
                </label>
              ))}
              {!choices.length && <p className="text-sm text-slate-500">Không còn tài khoản trống. Tạo thêm ở mục Tài khoản.</p>}
            </fieldset>
            {formErr && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{formErr}</p>}
            <div className="flex gap-2"><button className="btn btn-primary" disabled={busy}>Lưu</button><button type="button" className="btn" onClick={() => setEdit(null)}>Huỷ</button></div>
          </form>
        </Modal>
      )}

      {keyFor && (
        <Modal title={`Khoá Gemini API: ${keyFor.name}`} onClose={() => setKeyFor(null)}>
          <form onSubmit={(e) => { e.preventDefault(); void sendKey({ apiKey: main.trim(), backupKey: backup.trim(), billingConfirmed: confirmed }); }} className="space-y-3">
            <div><label className="label" htmlFor="co-main">Khoá chính</label>
              <input id="co-main" className="input font-mono" type="password" autoComplete="new-password" spellCheck={false} value={main} onChange={(e) => setMain(e.target.value)} placeholder={keyFor.mainKey ? `Đang dùng ${keyFor.mainKey}, để trống nếu không đổi` : 'AIza...'} required={!keyFor.mainKey} /></div>
            <div><label className="label" htmlFor="co-bak">Khoá dự phòng (không bắt buộc)</label>
              <input id="co-bak" className="input font-mono" type="password" autoComplete="new-password" spellCheck={false} value={backup} onChange={(e) => setBackup(e.target.value)} placeholder={keyFor.backupKey ? `Đang dùng ${keyFor.backupKey}, để trống nếu không đổi` : 'AIza... (nên thuộc tài khoản thanh toán khác)'} /></div>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} required />Tôi xác nhận khoá thuộc dự án Google <b>đã bật thanh toán</b>.</label>
            {formErr && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{formErr}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-primary" disabled={busy}>{busy ? 'Đang kiểm tra...' : 'Kiểm tra và lưu'}</button>
              {keyFor.backupKey && <button type="button" className="btn" disabled={busy} onClick={() => void sendKey({ clearBackup: true })}>Xoá khoá dự phòng</button>}
              {keyFor.mainKey && <button type="button" className="btn btn-outline-danger" disabled={busy} onClick={() => { if (confirm('Xoá khoá của công ty? Công ty sẽ không quét được cho đến khi khai lại.')) void sendKey({ clear: true }); }}>Xoá khoá</button>}
              <button type="button" className="btn" onClick={() => setKeyFor(null)}>Huỷ</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
