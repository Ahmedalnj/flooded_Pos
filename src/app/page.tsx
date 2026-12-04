'use client';

import { useEffect, useMemo, useState } from 'react';
import { money, Product, Role, SaleTier, saleUnitPrice, supabase, Tier, tierPrice } from '@/lib/supabase';
import ProductSalesAnalysis from '@/components/ProductSalesAnalysis';
import AdminUserManagement from '@/components/AdminUserManagement';
import TransferAccountManagement from '@/components/TransferAccountManagement';
import SalesManagement from '@/components/SalesManagement';
import ProductManagement from '@/components/ProductManagement';

type Profile = { id: string; role: Role; display_name: string | null };
type Account = { id: string; name: string };
type CartLine = { key: string; product: Product; tier: SaleTier; customPrice: number | null; quantity: number };
type Screen = 'pos' | 'sales' | 'products' | 'accounting' | 'prices' | 'admin' | 'users' | 'transfers';
type PaymentMethod = 'cash' | 'card' | 'transfer';
type Sale = { id: string; created_at: string; total: number; sold_by: string; sale_items: { product_name: string; tier: string; quantity: number; unit_price: number }[]; payments: { method: string; amount: number; payment_accounts: { name: string } | null }[] };
const nav: { id: Screen; label: string; icon: string; roles: Role[] }[] = [
  { id: 'pos', label: 'Point of sale', icon: '▣', roles: ['admin', 'pos'] },
  { id: 'sales', label: 'Sales', icon: '↗', roles: ['admin'] },
  { id: 'products', label: 'Products', icon: '◈', roles: ['admin'] },
  { id: 'accounting', label: 'Accounting', icon: '▤', roles: ['admin', 'accounting'] },
  { id: 'prices', label: 'Price search', icon: '⌕', roles: ['admin', 'pos', 'customer_service'] },
  { id: 'admin', label: 'Admin dashboard', icon: '◫', roles: ['admin'] },
  { id: 'users', label: 'User management', icon: '♙', roles: ['admin'] },
  { id: 'transfers', label: 'Transfer accounts', icon: '⇄', roles: ['admin'] },
];

export default function Home() {
  const [user, setUser] = useState<Profile | null>(null);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [screen, setScreen] = useState<Screen>('pos'); const [products, setProducts] = useState<Product[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]); const [sales, setSales] = useState<Sale[]>([]);
  const [soldByProduct, setSoldByProduct] = useState<Record<string, number>>({}); const [paidAmount, setPaidAmount] = useState(0);
  const [paymentAmounts, setPaymentAmounts] = useState<Record<PaymentMethod, string>>({ cash: '', card: '', transfer: '' });
  const [transferAccountId, setTransferAccountId] = useState('');
  const [customPriceInputs, setCustomPriceInputs] = useState<Record<string, string>>({});
  const [query, setQuery] = useState(''); const [cart, setCart] = useState<CartLine[]>([]);
  const [checkout, setCheckout] = useState(false); const [busy, setBusy] = useState(false);

  async function load() {
    if (!supabase) { setLoading(false); return; }
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) { setUser(null); setLoading(false); return; }
    const [{ data: profile }, { data: catalog }, { data: paymentAccounts }, { data: recentSales }] = await Promise.all([
      supabase.from('profiles').select('id,role,display_name').eq('id', auth.user.id).single(),
      supabase.from('products').select('id,category,name,original_price,legacy_sold,active').order('name'),
      supabase.from('payment_accounts').select('id,name').eq('active', true).order('name'),
      supabase.from('sales').select('id,created_at,total,sold_by,sale_items(product_name,tier,quantity,unit_price),payments(method,amount,payment_accounts(name))').order('created_at', { ascending: false }),
    ]);
    if (!profile) {
      setError('This account does not have a staff role yet. Ask an administrator to set it up.');
      await supabase.auth.signOut(); setUser(null); setLoading(false); return;
    }
    if (profile) setUser(profile as Profile);
    setProducts((catalog ?? []) as Product[]); setAccounts(paymentAccounts ?? []); setSales((recentSales ?? []) as unknown as Sale[]);
    if (profile && ['admin', 'accounting'].includes(profile.role)) {
      const { data: soldLines } = await supabase.from('product_sales_summary').select('product_id,sold_units');
      const totals: Record<string, number> = {};
      for (const line of soldLines ?? []) if (line.product_id) totals[line.product_id] = Number(line.sold_units);
      setSoldByProduct(totals);
    }
    setLoading(false);
  }

  useEffect(() => { void load(); const channel = supabase?.channel('sales-and-catalog').on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => void load()).on('postgres_changes', { event: '*', schema: 'public', table: 'sales' }, () => void load()).on('postgres_changes', { event: '*', schema: 'public', table: 'payment_accounts' }, () => void load()).subscribe(); return () => { if (channel) void supabase?.removeChannel(channel); }; }, []);
  useEffect(() => { if (user && !nav.find(n => n.id === screen)?.roles.includes(user.role)) setScreen(user.role === 'accounting' ? 'accounting' : user.role === 'customer_service' ? 'prices' : user.role === 'admin' ? 'admin' : 'pos'); }, [user, screen]);

  const visible = useMemo(() => products.filter(p => p.active && `${p.name} ${p.category}`.toLowerCase().includes(query.toLowerCase())), [products, query]);
  const total = cart.reduce((sum, line) => sum + saleUnitPrice(line.product.original_price, line.tier, line.customPrice) * line.quantity, 0);
  const todaySales = sales.filter(s => new Date(s.created_at).toDateString() === new Date().toDateString());
  const totalSold = sales.reduce((sum, s) => sum + s.sale_items.reduce((a, i) => a + i.quantity, 0), 0);
  const tierCounts = sales.flatMap(s => s.sale_items).reduce<Record<string, number>>((a, i) => ({ ...a, [i.tier]: (a[i.tier] || 0) + i.quantity }), {});
  const transferTotals = sales.flatMap(s => s.payments).filter(payment => payment.method === 'transfer').reduce<Record<string, number>>((totals, payment) => {
    const accountName = payment.payment_accounts?.name || 'Unnamed transfer account';
    totals[accountName] = (totals[accountName] || 0) + Number(payment.amount);
    return totals;
  }, {});
  const paymentTotal = sales.reduce((sum, sale) => sum + Number(sale.total), 0);
  const transferNeedsAccount = Number(paymentAmounts.transfer || 0) > 0;
  const addLine = (product: Product, tier: Tier) => setCart(c => { const key = `${product.id}-${tier}`; const found = c.find(x => x.key === key); return found ? c.map(x => x.key === key ? { ...x, quantity: x.quantity + 1 } : x) : [...c, { key, product, tier, customPrice: null, quantity: 1 }]; });
  function addCustomLine(product: Product, priceOverride?: number) {
    const customPrice = priceOverride ?? Number(customPriceInputs[product.id]);
    if (!Number.isFinite(customPrice) || customPrice <= 0) return;
    const key = `${product.id}-CUSTOM-${customPrice.toFixed(2)}`;
    setCart(current => {
      const found = current.find(line => line.key === key);
      return found
        ? current.map(line => line.key === key ? { ...line, quantity: line.quantity + 1 } : line)
        : [...current, { key, product, tier: 'CUSTOM', customPrice, quantity: 1 }];
    });
  }
  function addDiscountLine(product: Product, discount: number) {
    const price = Number((product.original_price * (1 - discount)).toFixed(2));
    setCustomPriceInputs(current => ({ ...current, [product.id]: String(price) }));
    addCustomLine(product, price);
  }
  const updateQty = (key: string, quantity: number) => setCart(c => c.map(x => x.key === key ? { ...x, quantity } : x).filter(x => x.quantity > 0));

  function startCheckout() {
    setPaymentAmounts({ cash: total.toFixed(2), card: '', transfer: '' });
    setTransferAccountId('');
    setPaidAmount(total);
    setError('');
    setCheckout(true);
  }

  function updatePaymentAmount(method: PaymentMethod, value: string) {
    const next = { ...paymentAmounts, [method]: value };
    if (method !== 'cash') {
      const otherNonCash = (method === 'card' ? Number(next.transfer || 0) : Number(next.card || 0));
      next.cash = Math.max(0, total - Number(value || 0) - otherNonCash).toFixed(2);
    }
    setPaymentAmounts(next);
    setPaidAmount(Object.values(next).reduce((sum, amount) => sum + Number(amount || 0), 0));
  }

  async function signIn(e: React.FormEvent) { e.preventDefault(); setError(''); if (!supabase) return; const { error: err } = await supabase.auth.signInWithPassword({ email, password }); if (err) setError(err.message); else await load(); }
  async function finishSale(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (!supabase) return;
    const form = new FormData(e.currentTarget);
    const payments = (['cash', 'card', 'transfer'] as const).map(method => ({ method, amount: Number(form.get(method) || 0), account_id: method === 'transfer' ? String(form.get('account_id') || '') : null })).filter(p => p.amount > 0);
    setBusy(true); setError('');
    const { error: err } = await supabase.rpc('checkout_sale', { p_items: cart.map(l => ({ product_id: l.product.id, tier: l.tier, quantity: l.quantity, custom_price: l.tier === 'CUSTOM' ? l.customPrice : null })), p_payments: payments });
    setBusy(false); if (err) { setError(err.message); return; }
    setCart([]); setCheckout(false); await load();
  }

  if (!supabase) return <main className="setup"><div className="brand-mark">F</div><p className="eyebrow">FLOODED POS</p><h1>Connect your Supabase project</h1><p>Add the project URL and publishable key to <code>.env.local</code>, then restart the app.</p><code>NEXT_PUBLIC_SUPABASE_URL<br />NEXT_PUBLIC_SUPABASE_ANON_KEY</code></main>;
  if (loading) return <div className="loading">Loading your workspace…</div>;
  if (!user) return <main className="login"><div className="login-card"><div className="brand-mark">F</div><p className="eyebrow">FLOODED POS</p><h1>Welcome back</h1><p>Sign in to your workspace.</p><form onSubmit={signIn}><label>Email address<input value={email} onChange={e => setEmail(e.target.value)} type="email" required /></label><label>Password<input value={password} onChange={e => setPassword(e.target.value)} type="password" required /></label>{error && <p className="error">{error}</p>}<button className="primary wide">Sign in <span>→</span></button></form><small>Ask an administrator to create your staff account.</small></div></main>;
  const pageTitle = nav.find(n => n.id === screen)?.label;

  return <div className="app-shell">
    <aside className="sidebar"><div className="brand"><span className="brand-mark small">F</span><span>flooded<strong>.</strong><small>SALES & INVENTORY</small></span></div><div className="workspace-label">WORKSPACE</div><nav>{nav.filter(n => n.roles.includes(user.role)).map(n => <button key={n.id} className={`nav-link ${screen === n.id ? 'selected' : ''}`} onClick={() => { setScreen(n.id); setQuery(''); void load(); }}><span>{n.icon}</span>{n.label}{screen === n.id && <i />}</button>)}</nav><div className="sidebar-bottom"><div className="online"><i /> All systems operational</div><div className="user-chip"><div className="avatar">{(user.display_name || 'S')[0].toUpperCase()}</div><span>{user.display_name || 'Staff member'}<small>{user.role.replace('_', ' ')}</small></span><button title="Sign out" onClick={async () => { await supabase?.auth.signOut(); setUser(null); }}>↗</button></div></div></aside>
    <main className="main"><header className="topbar"><div><span className="crumb">Workspace</span><span className="slash">/</span><b>{pageTitle}</b></div><div className="top-right"><span className="date-label">{new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date())}</span><span className="avatar mini">{(user.display_name || 'S')[0].toUpperCase()}</span></div></header>
      <div className="content">
      {screen === 'pos' && <><div className="page-head"><div><p className="eyebrow">SALES TERMINAL</p><h1>Point of sale</h1><p>Find a product, set its price tier, and take payment.</p></div><div className="shift-pill"><i /> Register ready</div></div><div className="pos-layout"><section className="catalog"><div className="searchbox"><span>⌕</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search products or categories…"/><kbd>⌘ K</kbd></div><div className="catalog-meta"><span>{visible.length} products</span><span>Original prices in LYD</span></div><div className="product-grid">{visible.map(p => <article className="product-card" key={p.id}><div className="product-top"><span className="category-tag">{p.category}</span></div><h3>{p.name}</h3><div className="original-price">Original price <b>{money(p.original_price)}</b></div><div className="tiers">{(['B', 'D'] as Tier[]).map(t => <button className={`tier-${t.toLowerCase()}`} key={t} onClick={() => addLine(p, t)}><span>{t} <small>−{(t === 'B' ? 50 : 70)}%</small></span><b>{money(tierPrice(p.original_price, t))}</b></button>)}</div><div className="custom-price-control"><label><span>Custom price <em>{Number(customPriceInputs[p.id]) > 0 && p.original_price > 0 ? '−' + Math.round((1 - Number(customPriceInputs[p.id]) / p.original_price) * 100) + '%' : ''}</em></span><input type="number" min="0.01" step="0.01" inputMode="decimal" placeholder="Enter LYD" value={customPriceInputs[p.id] ?? ''} onChange={event => setCustomPriceInputs(current => ({ ...current, [p.id]: event.target.value }))}/></label><button type="button" className="secondary" disabled={!Number(customPriceInputs[p.id]) || Number(customPriceInputs[p.id]) <= 0} onClick={() => addCustomLine(p)}>Add</button><button type="button" className="discount-shortcut" title="Set price to 40% of original" onClick={() => addDiscountLine(p, .6)}>60%</button><button type="button" className="discount-shortcut" title="Set price to 20% of original" onClick={() => addDiscountLine(p, .8)}>80%</button></div></article>)}</div></section><aside className="cart"><div className="cart-head"><div><p className="eyebrow">CURRENT ORDER</p><h2>Sale items <span>{cart.reduce((a, l) => a + l.quantity, 0)}</span></h2></div><button className="text-button" onClick={() => setCart([])} disabled={!cart.length}>Clear</button></div>{cart.length === 0 ? <div className="empty-cart"><div>＋</div><b>Your sale starts here</b><span>Choose a tier on any product to add it.</span></div> : <div className="cart-lines">{cart.map(l => <div className="cart-line" key={l.key}><div><b>{l.product.name}</b><small>{l.tier === 'CUSTOM' ? 'Custom price' : `Tier ${l.tier}`} · {money(saleUnitPrice(l.product.original_price, l.tier, l.customPrice))} each</small><div className="quantity"><button onClick={() => updateQty(l.key, l.quantity - 1)}>−</button><span>{l.quantity}</span><button onClick={() => updateQty(l.key, l.quantity + 1)}>+</button></div></div><strong>{money(saleUnitPrice(l.product.original_price, l.tier, l.customPrice) * l.quantity)}</strong></div>)}</div>}<div className="cart-total"><div><span>Subtotal</span><b>{money(total)}</b></div><div><span>Items</span><b>{cart.reduce((a, l) => a + l.quantity, 0)}</b></div><div className="grand-total"><span>Total due</span><b>{money(total)}</b></div><button className="primary wide" disabled={!cart.length} onClick={startCheckout}>Continue to payment <span>→</span></button></div></aside></div></>}
      {screen === 'prices' && <><div className="page-head"><div><p className="eyebrow">PRODUCT CATALOG</p><h1>Price search</h1><p>Look up original prices and sale tiers.</p></div></div><div className="searchbox search-wide"><span>⌕</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search by product name or category…"/><span className="result-count">{visible.length} products</span></div><div className="price-list">{visible.map(p => <article className="price-row" key={p.id}><div className="price-name"><span className="category-tag">{p.category}</span><h3>{p.name}</h3></div><div className="original-block"><small>ORIGINAL</small><b>{money(p.original_price)}</b></div>{(['B', 'D'] as Tier[]).map(t => <div className={`tier-block tier-${t.toLowerCase()}`} key={t}><small>TIER {t} · −{(t === 'B' ? 50 : 70)}%</small><b>{money(tierPrice(p.original_price, t))}</b></div>)}</article>)}</div></>}
      {(screen === 'admin' || screen === 'accounting') && <><div className="page-head"><div><p className="eyebrow">{screen === 'admin' ? 'BUSINESS OVERVIEW' : 'SALES PERFORMANCE'}</p><h1>{screen === 'admin' ? 'Admin dashboard' : 'Accounting'}</h1><p>{screen === 'admin' ? 'A live view of your catalog and sales.' : 'Review sales and payment totals from the POS.'}</p></div><button className="secondary" onClick={() => void load()}>↻ &nbsp; Refresh</button></div><div className="stats-grid"><Stat label="Sales today" value={money(todaySales.reduce((a, s) => a + Number(s.total), 0))} note={`${todaySales.length} completed sales`} /><Stat label="All-time POS revenue" value={money(sales.reduce((a, s) => a + Number(s.total), 0))} note={`${sales.length} recorded sales`} /><Stat label="Units sold in POS" value={String(totalSold)} note="Since system launch" /><Stat label="Products" value={String(products.length)} note="In the catalog" /></div><div className="analysis-grid"><section className="panel"><div className="panel-head"><div><h2>Payment breakdown</h2><p>All completed POS sales</p></div></div>{(['cash', 'card'] as const).map(method => { const amount = sales.flatMap(s => s.payments).filter(p => p.method === method).reduce((a, p) => a + Number(p.amount), 0); return <div className="breakdown" key={method}><div><span className="method-dot" />{method}<b>{money(amount)}</b></div><div className="meter"><i style={{ width: `${Math.min(100, amount / Math.max(1, paymentTotal) * 100)}%` }} /></div></div>; })}<div className="breakdown transfer-breakdown"><div><span className="method-dot" />transfer total<b>{money(Object.values(transferTotals).reduce((sum, amount) => sum + amount, 0))}</b></div><div className="meter"><i style={{ width: `${Math.min(100, Object.values(transferTotals).reduce((sum, amount) => sum + amount, 0) / Math.max(1, paymentTotal) * 100)}%` }} /></div>{Object.entries(transferTotals).sort(([a], [b]) => a.localeCompare(b)).map(([accountName, amount]) => <div className="transfer-account-total" key={accountName}><span>{accountName}</span><b>{money(amount)}</b></div>)}</div><div className="tier-summary"><b>Units by tier</b>{(['A','B','D','F'] as const).map(t => <span key={t}>Tier {t}<strong>{tierCounts[t] || 0}</strong></span>)}</div></section><section className="panel"><div className="panel-head"><div><h2>Recent sales</h2><p>Latest completed checkouts</p></div></div>{sales.length === 0 ? <div className="empty-state">Completed sales will appear here.</div> : <div className="sales-list">{sales.slice(0, 8).map(s => <div className="sale-row" key={s.id}><span className="sale-icon">↗</span><div><b>Sale #{s.id.slice(0, 8).toUpperCase()}</b><small>{new Date(s.created_at).toLocaleString()} · {s.sale_items.reduce((a, i) => a + i.quantity, 0)} items</small></div><strong>{money(Number(s.total))}</strong></div>)}</div>}</section></div></>}
      {screen === 'admin' && <ProductSalesAnalysis products={products} />}
      {screen === 'sales' && <SalesManagement />}
      {screen === 'products' && <ProductManagement />}
      {screen === 'users' && <AdminUserManagement currentUserId={user.id} />}
      {screen === 'transfers' && <TransferAccountManagement />}
      </div>
    </main>
    {checkout && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setCheckout(false); }}><form className="checkout-modal" onSubmit={finishSale}><button type="button" className="close-modal" onClick={() => setCheckout(false)}>×</button><p className="eyebrow">CHECKOUT</p><h2>Take payment</h2><p>Split payment across cash, card, or transfer. Amounts must add up to the total.</p><div className="checkout-total"><span>Total due</span><b>{money(total)}</b></div>{(['cash','card','transfer'] as const).map(m => <label className="payment-input" key={m}><span>{m}<small>{m === 'transfer' ? 'Bank transfer' : m === 'card' ? 'Card terminal' : 'Cash drawer'}</small></span><input name={m} type="number" step="0.01" min="0" placeholder="0.00" value={paymentAmounts[m]} onChange={e => updatePaymentAmount(m, e.target.value)} /></label>)}<label className="account-select">Transfer destination<select name="account_id" value={transferAccountId} required={transferNeedsAccount} onChange={e => setTransferAccountId(e.target.value)}><option value="">Choose an account if using transfer</option>{accounts.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}</select>{transferNeedsAccount && !transferAccountId && <small className="transfer-required">Select a transfer destination to save this sale.</small>}</label><p className={Math.abs(paidAmount-total) < 0.01 ? 'payment-match' : 'payment-mismatch'}>{Math.abs(paidAmount-total) < 0.01 ? 'Payment allocated' : 'Amount allocated'}: {money(paidAmount)} / {money(total)}</p>{error && <p className="error">{error}</p>}<button className="primary wide" disabled={busy || Math.abs(paidAmount-total) > 0.01 || (transferNeedsAccount && !transferAccountId)}>{busy ? 'Saving sale…' : 'Save sale'} <span>→</span></button><small className="secure-note">Sale record is saved with its payment details.</small></form></div>}
  </div>;
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) { return <article className="stat-card"><span>{label}</span><b>{value}</b><small>{note}</small></article>; }
