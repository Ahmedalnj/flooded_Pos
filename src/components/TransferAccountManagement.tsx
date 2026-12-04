'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

type PaymentAccount = { id: string; name: string; active: boolean };

export default function TransferAccountManagement() {
  const [accounts, setAccounts] = useState<PaymentAccount[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true); const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState(''); const [error, setError] = useState('');

  async function load() {
    if (!supabase) return;
    const { data, error: loadError } = await supabase.from('payment_accounts').select('id,name,active').order('created_at');
    if (loadError) setError(loadError.message);
    else {
      const rows = (data ?? []) as PaymentAccount[];
      setAccounts(rows); setNames(Object.fromEntries(rows.map(row => [row.id, row.name]))); setActive(Object.fromEntries(rows.map(row => [row.id, row.active])));
    }
    setLoading(false);
  }
  useEffect(() => { void load(); }, []);

  async function save(account: PaymentAccount) {
    if (!supabase) return;
    const name = (names[account.id] || '').trim();
    if (!name) { setError('Account name cannot be empty.'); return; }
    setBusyId(account.id); setError(''); setMessage('');
    const { error: updateError } = await supabase.from('payment_accounts').update({ name, active: active[account.id] }).eq('id', account.id);
    setBusyId('');
    if (updateError) setError(updateError.message);
    else { setMessage('Transfer account settings saved.'); await load(); }
  }

  return <>
    <div className="page-head"><div><p className="eyebrow">SYSTEM MANAGEMENT</p><h1>Transfer accounts</h1><p>Name the bank destinations staff can select at checkout.</p></div><button className="secondary" onClick={() => void load()}>↻ &nbsp; Refresh</button></div>
    <section className="panel account-management"><div className="panel-head"><div><h2>Payment destinations</h2><p>Inactive accounts stay in old payment records but are hidden from POS checkout.</p></div></div>
      {loading ? <div className="empty-state">Loading transfer accounts…</div> : accounts.length === 0 ? <div className="empty-state">No transfer accounts found.</div> : <div className="account-management-list">{accounts.map((account, index) => <div className="account-management-row" key={account.id}><span className="account-number">{index + 1}</span><label>Account name<input value={names[account.id] ?? ''} onChange={e => setNames({ ...names, [account.id]: e.target.value })} placeholder={`Transfer account ${index + 1}`}/></label><label className="account-active"><input type="checkbox" checked={active[account.id] ?? false} onChange={e => setActive({ ...active, [account.id]: e.target.checked })}/>Available at checkout</label><button className="secondary" disabled={busyId === account.id} onClick={() => void save(account)}>{busyId === account.id ? 'Saving…' : 'Save'}</button></div>)}</div>}
      {error && <p className="error">{error}</p>}{message && <p className="success">{message}</p>}
    </section>
  </>;
}
