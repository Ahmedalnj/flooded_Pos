'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { money, Product, SaleTier, saleUnitPrice, supabase, Tier, tierPrice } from '@/lib/supabase';

const PAGE_SIZE = 25;
type PaymentMethod = 'cash' | 'card' | 'transfer';
type SaleLine = {
  id: string;
  product_id: string | null;
  product_name: string;
  category: string;
  tier: SaleTier;
  quantity: number;
  original_unit_price: number;
  unit_price: number;
};
type SalePayment = {
  id: string;
  method: PaymentMethod;
  amount: number;
  account_id: string | null;
  payment_accounts: { name: string } | null;
};
type SaleRecord = {
  id: string;
  created_at: string;
  total: number;
  sold_by: string;
  sale_items: SaleLine[];
  payments: SalePayment[];
};
type PaymentAccount = { id: string; name: string; active: boolean };
type SalesProduct = Product & { active: boolean };
type EditLine = {
  key: string;
  product_id: string | null;
  product_name: string;
  category: string;
  original_unit_price: number;
  tier: SaleTier;
  custom_price: number | null;
  quantity: number;
};
type EditPayment = { key: string; method: PaymentMethod; amount: string; account_id: string | null };

const dateForInput = (value: string) => {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const units = (sale: SaleRecord) => sale.sale_items.reduce((sum, item) => sum + Number(item.quantity), 0);
const paymentSummary = (sale: SaleRecord) => sale.payments.map(payment => payment.method).join(' + ');

export default function SalesManagement() {
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [staff, setStaff] = useState<Record<string, { display_name: string | null; email: string | null }>>({});
  const [products, setProducts] = useState<SalesProduct[]>([]);
  const [accounts, setAccounts] = useState<PaymentAccount[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPhrase, setResetPhrase] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [draftDate, setDraftDate] = useState('');
  const [draftItems, setDraftItems] = useState<EditLine[]>([]);
  const [draftPayments, setDraftPayments] = useState<EditPayment[]>([]);

  async function load(targetPage = page) {
    if (!supabase) return;
    setLoading(true);
    const from = targetPage * PAGE_SIZE;
    const { data, error: loadError, count } = await supabase
      .from('sales')
      .select('id,created_at,total,sold_by,sale_items(id,product_id,product_name,category,tier,quantity,original_unit_price,unit_price),payments(id,method,amount,account_id,payment_accounts(name))', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (loadError) setError(loadError.message);
    else {
      const rows = (data ?? []) as unknown as SaleRecord[];
      setSales(rows);
      setTotalCount(count ?? 0);
      setPageCount(Math.ceil((count ?? 0) / PAGE_SIZE));
      if (!rows.some(row => row.id === selectedId)) setSelectedId(rows[0]?.id ?? '');
      const ids = [...new Set(rows.map(row => row.sold_by).filter(Boolean))];
      if (ids.length) {
        const { data: profiles } = await supabase.from('profiles').select('id,display_name,email').in('id', ids);
        setStaff(Object.fromEntries((profiles ?? []).map(profile => [profile.id, { display_name: profile.display_name, email: profile.email }])));
      }
    }
    setLoading(false);
  }

  async function loadLookups() {
    if (!supabase) return;
    const [{ data: productRows }, { data: accountRows }] = await Promise.all([
      supabase.from('products').select('id,name,category,original_price,legacy_sold,active').order('name'),
      supabase.from('payment_accounts').select('id,name,active').order('name'),
    ]);
    setProducts((productRows ?? []) as SalesProduct[]);
    setAccounts((accountRows ?? []) as PaymentAccount[]);
  }

  useEffect(() => { void Promise.all([load(), loadLookups()]); }, [page]);

  const selected = sales.find(sale => sale.id === selectedId) ?? null;
  const filteredSales = useMemo(() => {
    const search = query.trim().toLowerCase();
    if (!search) return sales;
    return sales.filter(sale => {
      const seller = staff[sale.sold_by];
      const haystack = [sale.id, seller?.display_name, seller?.email, ...sale.sale_items.map(item => item.product_name), ...sale.payments.map(payment => payment.method)].join(' ').toLowerCase();
      return haystack.includes(search);
    });
  }, [query, sales, staff]);
  const draftTotal = draftItems.reduce((sum, item) => sum + saleUnitPrice(item.original_unit_price, item.tier, item.custom_price) * item.quantity, 0);
  const draftPaid = draftPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

  function startEditing(sale: SaleRecord) {
    setDraftDate(dateForInput(sale.created_at));
    setDraftItems(sale.sale_items.map((item, index) => ({
      key: item.id || `line-${index}`,
      product_id: item.product_id,
      product_name: item.product_name,
      category: item.category,
      original_unit_price: Number(item.original_unit_price),
      tier: item.tier,
      custom_price: item.tier === 'CUSTOM' ? Number(item.unit_price) : null,
      quantity: Number(item.quantity),
    })));
    setDraftPayments(sale.payments.map((payment, index) => ({
      key: payment.id || `payment-${index}`,
      method: payment.method,
      amount: Number(payment.amount).toFixed(2),
      account_id: payment.account_id,
    })));
    setError('');
    setMessage('');
    setEditing(true);
  }

  function updateLine(index: number, patch: Partial<EditLine>) {
    setDraftItems(current => current.map((item, i) => i === index ? { ...item, ...patch } : item));
  }

  function chooseProduct(index: number, id: string) {
    if (!id) return;
    const product = products.find(item => item.id === id);
    if (!product) return;
    updateLine(index, { product_id: product.id, product_name: product.name, category: product.category, original_unit_price: Number(product.original_price) });
  }

  function updatePayment(index: number, patch: Partial<EditPayment>) {
    setDraftPayments(current => current.map((payment, i) => i === index ? { ...payment, ...patch } : payment));
  }

  async function saveSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !selected) return;
    setBusy(true); setError(''); setMessage('');
    const { error: saveError } = await supabase.rpc('update_sale', {
      p_sale_id: selected.id,
      p_created_at: new Date(draftDate).toISOString(),
      p_items: draftItems.map(item => ({
        product_id: item.product_id,
        product_name: item.product_name,
        category: item.category,
        original_unit_price: item.original_unit_price,
        tier: item.tier,
        custom_price: item.tier === 'CUSTOM' ? item.custom_price : null,
        quantity: item.quantity,
      })),
      p_payments: draftPayments.map(payment => ({ method: payment.method, amount: Number(payment.amount), account_id: payment.method === 'transfer' ? payment.account_id : null })),
    });
    setBusy(false);
    if (saveError) { setError(saveError.message); return; }
    setEditing(false);
    setMessage('Sale details, payments, and product totals were updated.');
    await load();
  }

  async function deleteSale(sale: SaleRecord) {
    if (!supabase || !window.confirm(`Delete sale #${sale.id.slice(0, 8).toUpperCase()}? Its product lines and payments will also be deleted, and sold counts will update.`)) return;
    setBusy(true); setError(''); setMessage('');
    const { error: deleteError } = await supabase.rpc('delete_sale', { p_sale_id: sale.id });
    setBusy(false);
    if (deleteError) { setError(deleteError.message); return; }
    setSelectedId(''); setEditing(false); setMessage('Sale, product lines, and payments deleted. Product sold counts have been updated.');
    await load();
  }

  async function resetSales() {
    if (!supabase || resetPhrase !== 'DELETE ALL SALES') return;
    setBusy(true); setError(''); setMessage('');
    const { data: deletedCount, error: resetError } = await supabase.rpc('reset_sales');
    setBusy(false);
    if (resetError) { setError(resetError.message); return; }
    setResetOpen(false); setResetPhrase(''); setSelectedId(''); setEditing(false); setPage(0);
    setMessage(`Reset complete. ${Number(deletedCount ?? 0)} sales and their linked products and payments were deleted.`);
    await load(0);
  }

  return <>
    <div className="page-head sales-page-head">
      <div><p className="eyebrow">SALES HISTORY</p><h1>Sales</h1><p>Open a sale to review its products and payment details.</p></div>
      <div className="sales-page-actions"><button className="secondary" onClick={() => { void load(); void loadLookups(); }}>↻ &nbsp; Refresh</button><button className="danger-button reset-sales-button" disabled={busy || totalCount === 0} onClick={() => { setEditing(false); setResetPhrase(''); setResetOpen(true); }}>Reset sales</button></div>
    </div>
    {error && <p className="error sales-feedback">{error}</p>}
    {message && <p className="success sales-feedback">{message}</p>}
    <div className="sales-management-grid">
      <section className="panel sales-history-panel">
        <div className="panel-head"><div><h2>All sales</h2><p>{totalCount} total sales · {sales.length} shown on this page</p></div><span className="result-count">Page {page + 1} of {Math.max(1, pageCount)}</span></div>
        <input className="sales-search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search sale, product, or staff…" aria-label="Search sales" />
        {loading ? <div className="empty-state">Loading sales…</div> : filteredSales.length === 0 ? <div className="empty-state">No sales match your search.</div> : <div className="sales-history-list">{filteredSales.map(sale => {
          const seller = staff[sale.sold_by];
          return <button type="button" key={sale.id} className={`sales-history-row ${selectedId === sale.id ? 'active' : ''}`} onClick={() => { setSelectedId(sale.id); setEditing(false); }}>
            <span className="sale-history-copy"><b>#{sale.id.slice(0, 8).toUpperCase()} · {seller?.display_name || 'Staff sale'}</b><small>{new Date(sale.created_at).toLocaleString()} · {units(sale)} units · {paymentSummary(sale) || 'No payment details'}</small></span>
            <strong>{money(Number(sale.total))}</strong>
          </button>;
        })}</div>}
        <div className="sales-pagination"><button className="secondary" disabled={page === 0 || loading} onClick={() => setPage(current => current - 1)}>← Newer</button><button className="secondary" disabled={page + 1 >= pageCount || loading} onClick={() => setPage(current => current + 1)}>Older →</button></div>
      </section>

      <section className="panel sale-details-panel">
        {!selected ? <div className="empty-state">Select a sale to see its details.</div> : <>
          <div className="panel-head sale-detail-heading"><div><p className="eyebrow">SALE DETAILS</p><h2>#{selected.id.slice(0, 8).toUpperCase()}</h2><p>{new Date(selected.created_at).toLocaleString()} · {staff[selected.sold_by]?.display_name || 'Staff sale'}</p></div><div className="sale-detail-actions"><button className="secondary" disabled={busy} onClick={() => startEditing(selected)}>Edit sale</button><button className="danger-button" disabled={busy} onClick={() => void deleteSale(selected)}>Delete</button></div></div>
          <div className="sale-detail-table-wrap"><table className="sale-detail-table"><thead><tr><th>PRODUCT</th><th>TIER</th><th>QTY</th><th>UNIT PRICE</th><th>LINE TOTAL</th></tr></thead><tbody>{selected.sale_items.map(item => <tr key={item.id}><td><b>{item.product_name}</b><small>{item.category}</small></td><td>{item.tier === 'CUSTOM' ? 'Custom price' : `${item.tier} · −${item.tier === 'A' ? 40 : item.tier === 'B' ? 50 : item.tier === 'D' ? 70 : 80}%`}</td><td>{item.quantity}</td><td>{money(Number(item.unit_price))}</td><td>{money(Number(item.unit_price) * item.quantity)}</td></tr>)}</tbody></table></div>
          <div className="sale-detail-total"><span>{units(selected)} units sold</span><strong>Total · {money(Number(selected.total))}</strong></div>
          <div className="sale-payments"><h3>Payment method</h3>{selected.payments.length === 0 ? <p className="muted">No payment details recorded.</p> : selected.payments.map(payment => <div className="sale-payment-row" key={payment.id}><span>{payment.method}{payment.method === 'transfer' && payment.payment_accounts?.name ? <small>{payment.payment_accounts.name}</small> : null}</span><strong>{money(Number(payment.amount))}</strong></div>)}</div>
        </>}
      </section>
    </div>

    {editing && selected && <div className="modal-backdrop sales-editor-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) setEditing(false); }}>
      <form className="checkout-modal sales-editor" onSubmit={saveSale}>
        <button type="button" className="close-modal" onClick={() => setEditing(false)}>×</button>
        <p className="eyebrow">EDIT SALE</p><h2>#{selected.id.slice(0, 8).toUpperCase()}</h2>
        <label className="sale-date-field">Sale date and time<input required type="datetime-local" value={draftDate} onChange={event => setDraftDate(event.target.value)} /></label>
        <div className="editor-section-head"><h3>Products</h3><button type="button" className="secondary" onClick={() => setDraftItems(items => [...items, { key: `new-${Date.now()}`, product_id: null, product_name: '', category: '', original_unit_price: 0, tier: 'B', custom_price: null, quantity: 1 }])}>＋ Add product</button></div>
        <div className="sale-editor-lines">{draftItems.map((item, index) => <div className="sale-editor-line" key={item.key}>
          <label>Product<select value={item.product_id ?? ''} onChange={event => chooseProduct(index, event.target.value)}>{item.product_id ? null : <option value="">Choose product…</option>}{products.map(product => <option value={product.id} key={product.id}>{product.name}{product.active ? '' : ' · inactive'}</option>)}</select>{!item.product_id && item.product_name && <small>Keeping saved item: {item.product_name} · original {money(item.original_unit_price)}</small>}</label>
          <label>Tier<select value={item.tier} onChange={event => { const tier = event.target.value as SaleTier; updateLine(index, { tier, custom_price: tier === 'CUSTOM' ? item.custom_price ?? (item.tier === 'CUSTOM' ? null : tierPrice(item.original_unit_price, item.tier)) : null }); }}>{(['A','B','D','F','CUSTOM'] as SaleTier[]).map(tier => <option value={tier} key={tier}>{tier === 'CUSTOM' ? 'Custom price' : `${tier} · −${tier === 'A' ? 40 : tier === 'B' ? 50 : tier === 'D' ? 70 : 80}%`}</option>)}</select></label>
          {item.tier === 'CUSTOM' && <label>Custom unit price<input required type="number" min="0.01" step="0.01" value={item.custom_price ?? ''} onChange={event => updateLine(index, { custom_price: Number(event.target.value) || null })}/></label>}
          <label>Quantity<input type="number" min="1" step="1" value={item.quantity} onChange={event => updateLine(index, { quantity: Number(event.target.value) })}/></label>
          <strong className="editor-line-total">{money(saleUnitPrice(item.original_unit_price, item.tier, item.custom_price) * item.quantity)}</strong>
          <button type="button" className="remove-line-button" aria-label="Remove product line" onClick={() => setDraftItems(items => items.filter((_, i) => i !== index))}>×</button>
        </div>)}</div>
        <div className="editor-section-head"><h3>Payments</h3><button type="button" className="secondary" onClick={() => setDraftPayments(items => [...items, { key: `pay-${Date.now()}`, method: 'cash', amount: '0.00', account_id: null }])}>＋ Add payment</button></div>
        <div className="sale-editor-payments">{draftPayments.map((payment, index) => <div className="sale-editor-payment" key={payment.key}>
          <label>Method<select value={payment.method} onChange={event => { const method = event.target.value as PaymentMethod; updatePayment(index, { method, account_id: method === 'transfer' ? (accounts.find(account => account.active)?.id ?? null) : null }); }}>{(['cash','card','transfer'] as PaymentMethod[]).map(method => <option key={method} value={method}>{method}</option>)}</select></label>
          {payment.method === 'transfer' && <label>Account<select required value={payment.account_id ?? ''} onChange={event => updatePayment(index, { account_id: event.target.value || null })}><option value="">Choose account</option>{accounts.map(account => <option value={account.id} key={account.id}>{account.name}{account.active ? '' : ' · inactive'}</option>)}</select></label>}
          <label>Amount<input required type="number" min="0.01" step="0.01" value={payment.amount} onChange={event => updatePayment(index, { amount: event.target.value })}/></label>
          <button type="button" className="remove-line-button" aria-label="Remove payment line" onClick={() => setDraftPayments(items => items.filter((_, i) => i !== index))}>×</button>
        </div>)}</div>
        <div className="editor-total-check"><span>New total <strong>{money(draftTotal)}</strong></span><span>Payments <strong>{money(draftPaid)}</strong></span></div>
        {Math.abs(draftPaid - draftTotal) > 0.01 && <p className="payment-mismatch">Payment amounts must equal the sale total.</p>}
        {error && <p className="error">{error}</p>}
        <button className="primary wide" disabled={busy || !draftItems.length || !draftPayments.length || Math.abs(draftPaid - draftTotal) > 0.01}>{busy ? 'Saving changes…' : 'Save sale changes'} <span>→</span></button>
      </form>
    </div>}
    {resetOpen && <div className="modal-backdrop reset-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) { setResetOpen(false); setResetPhrase(''); } }}>
      <section className="checkout-modal reset-sales-dialog" role="alertdialog" aria-modal="true" aria-labelledby="reset-sales-title" aria-describedby="reset-sales-description">
        <button type="button" className="close-modal" disabled={busy} onClick={() => { setResetOpen(false); setResetPhrase(''); }}>×</button>
        <p className="eyebrow">DESTRUCTIVE ACTION</p><h2 id="reset-sales-title">Reset all POS sales?</h2>
        <p id="reset-sales-description">This permanently deletes all {totalCount} recorded sales, their product lines, and their payment records. Per-product POS sold counts and accounting totals will become zero. Workbook baseline counts remain. New sales can be recorded after the reset.</p>
        <label className="reset-confirm-field">Type <b>DELETE ALL SALES</b> to confirm<input autoComplete="off" value={resetPhrase} onChange={event => setResetPhrase(event.target.value)} placeholder="DELETE ALL SALES" /></label>
        {error && <p className="error">{error}</p>}
        <div className="reset-dialog-actions"><button className="secondary" disabled={busy} onClick={() => { setResetOpen(false); setResetPhrase(''); }}>Cancel</button><button className="danger-button" disabled={busy || resetPhrase !== 'DELETE ALL SALES'} onClick={() => void resetSales()}>{busy ? 'Deleting…' : `Delete ${totalCount} sales`}</button></div>
      </section>
    </div>}
  </>;
}
