'use client';

import { FormEvent, useEffect, useState } from 'react';
import { Role, supabase } from '@/lib/supabase';

type Staff = { id: string; email: string | null; display_name: string | null; role: Role; created_at: string };
const roles: { value: Role; label: string }[] = [
  { value: 'pos', label: 'Point of sale' },
  { value: 'accounting', label: 'Accounting' },
  { value: 'customer_service', label: 'Customer service' },
  { value: 'admin', label: 'Admin' },
];

export default function AdminUserManagement({ currentUserId }: { currentUserId: string }) {
  const [users, setUsers] = useState<Staff[]>([]);
  const [form, setForm] = useState({ email: '', display_name: '', password: '', role: 'pos' as Role });
  const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(''); const [error, setError] = useState('');

  async function load() {
    if (!supabase) return;
    const { data, error: loadError } = await supabase.from('profiles').select('id,email,display_name,role,created_at').order('created_at');
    if (loadError) setError(loadError.message); else setUsers((data ?? []) as Staff[]);
    setLoading(false);
  }
  useEffect(() => { void load(); }, []);

  async function addUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!supabase) return;
    setBusy(true); setError(''); setMessage('');
    const { error: createError } = await supabase.functions.invoke('admin-create-user', { body: form });
    setBusy(false);
    if (createError) { setError(createError.message); return; }
    setMessage(`Created staff login for ${form.email}.`);
    setForm({ email: '', display_name: '', password: '', role: 'pos' });
    await load();
  }

  async function changeRole(staff: Staff, role: Role) {
    if (!supabase || staff.id === currentUserId || (staff.role === 'admin' && users.filter(row => row.role === 'admin').length < 2)) return;
    setBusy(true); setError(''); setMessage('');
    const { error: updateError } = await supabase.from('profiles').update({ role }).eq('id', staff.id);
    setBusy(false);
    if (updateError) setError(updateError.message);
    else { setMessage(`Updated ${staff.email ?? staff.display_name ?? 'staff member'} access.`); await load(); }
  }

  const adminCount = users.filter(staff => staff.role === 'admin').length;
  return <>
    <div className="page-head"><div><p className="eyebrow">SYSTEM MANAGEMENT</p><h1>User management</h1><p>Add staff accounts and assign access to each section.</p></div><button className="secondary" onClick={() => void load()}>↻ &nbsp; Refresh</button></div>
    <div className="management-grid">
      <section className="panel"><div className="panel-head"><div><h2>Add a staff user</h2><p>Creates an email and password login for this POS.</p></div></div>
        <form className="management-form" onSubmit={addUser}>
          <label>Full name<input required value={form.display_name} onChange={e => setForm({ ...form, display_name: e.target.value })} placeholder="Staff name"/></label>
          <label>Email<input required type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="name@example.com"/></label>
          <label>Temporary password<input required type="password" minLength={10} autoComplete="new-password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} placeholder="At least 10 characters"/></label>
          <label>Access role<select value={form.role} onChange={e => setForm({ ...form, role: e.target.value as Role })}>{roles.map(role => <option key={role.value} value={role.value}>{role.label}</option>)}</select></label>
          {error && <p className="error">{error}</p>}{message && <p className="success">{message}</p>}
          <button className="primary" disabled={busy}>{busy ? 'Creating user…' : 'Create user'} <span>→</span></button>
        </form>
      </section>
      <section className="panel staff-list-panel"><div className="panel-head"><div><h2>Staff accounts</h2><p>{users.length} accounts · {adminCount} admin{adminCount === 1 ? '' : 's'}</p></div></div>
        {loading ? <div className="empty-state">Loading staff…</div> : users.length === 0 ? <div className="empty-state">No staff accounts found.</div> : <div className="staff-list">{users.map(staff => {
          const locked = staff.id === currentUserId || (staff.role === 'admin' && adminCount < 2);
          return <div className="staff-row" key={staff.id}><div className="avatar">{(staff.display_name || staff.email || 'S')[0].toUpperCase()}</div><div className="staff-identity"><b>{staff.display_name || 'Staff member'}</b><small>{staff.email || 'No email on file'}</small></div><select aria-label={`Access role for ${staff.display_name || staff.email}`} disabled={busy || locked} value={staff.role} onChange={e => void changeRole(staff, e.target.value as Role)}>{roles.map(role => <option key={role.value} value={role.value}>{role.label}</option>)}</select></div>;
        })}</div>}
        <p className="management-note">Your own admin access and the last admin account are protected from role changes.</p>
      </section>
    </div>
  </>;
}
