'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { money, Product, supabase } from '@/lib/supabase';

type CatalogProduct = Product & { active: boolean };
type ProductForm = { name: string; category: string; original_price: string };
const emptyForm: ProductForm = { name: '', category: '', original_price: '' };

export default function ProductManagement() {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [form, setForm] = useState<ProductForm>(emptyForm);
  const [query, setQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    if (!supabase) return;
    setLoading(true);
    const { data, error: loadError } = await supabase.from('products').select('id,name,category,original_price,legacy_sold,active').order('name');
    if (loadError) setError(loadError.message);
    else setProducts((data ?? []) as CatalogProduct[]);
    setLoading(false);
  }

  useEffect(() => { void load(); }, []);

  const visible = useMemo(() => products.filter(product => (includeArchived || product.active) && `${product.name} ${product.category}`.toLowerCase().includes(query.toLowerCase())), [includeArchived, products, query]);

  function startEdit(product: CatalogProduct) {
    setSelectedId(product.id);
    setForm({ name: product.name, category: product.category, original_price: String(product.original_price) });
    setError(''); setMessage('');
  }

  function clearForm() {
    setSelectedId(''); setForm(emptyForm); setError(''); setMessage('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    const name = form.name.trim(); const category = form.category.trim(); const price = Number(form.original_price);
    if (!name || !category || !Number.isFinite(price) || price <= 0) { setError('Enter a product name, category, and price greater than zero.'); return; }
    setBusy(true); setError(''); setMessage('');
    const result = selectedId
      ? await supabase.from('products').update({ name, category, original_price: price }).eq('id', selectedId)
      : await supabase.from('products').insert({ name, category, original_price: price });
    setBusy(false);
    if (result.error) { setError(result.error.message); return; }
    clearForm();
    setMessage(selectedId ? 'Product details updated.' : 'Product added to the catalog.');
    await load();
  }

  async function archive(product: CatalogProduct) {
    if (!supabase) return;
    const action = product.active ? 'Remove' : 'Restore';
    if (product.active && !window.confirm(`Remove ${product.name} from POS and price search? Past sales will be kept.`)) return;
    setBusy(true); setError(''); setMessage('');
    const { error: updateError } = await supabase.from('products').update({ active: !product.active }).eq('id', product.id);
    setBusy(false);
    if (updateError) setError(updateError.message);
    else { setMessage(product.active ? 'Product removed from the active catalog; its sales history was kept.' : 'Product restored to the catalog.'); await load(); }
  }

  const selected = products.find(product => product.id === selectedId);
  return <>
    <div className="page-head"><div><p className="eyebrow">CATALOG MANAGEMENT</p><h1>Products</h1><p>Add products, update original prices, and remove old items from sale.</p></div><button className="secondary" onClick={() => void load()}>↻ &nbsp; Refresh</button></div>
    {error && <p className="error product-feedback">{error}</p>}{message && <p className="success product-feedback">{message}</p>}
    <div className="product-management-grid">
      <section className="panel product-editor-panel"><div className="panel-head"><div><h2>{selectedId ? 'Edit product' : 'Add a product'}</h2><p>{selectedId ? `Editing ${selected?.name ?? 'catalog item'}. Past sale records stay unchanged.` : 'New products appear in POS and price search when saved.'}</p></div></div>
        <form className="product-editor-form" onSubmit={save}>
          <label>Product name<input required maxLength={200} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Product name"/></label>
          <label>Category<input required maxLength={100} value={form.category} onChange={event => setForm({ ...form, category: event.target.value })} placeholder="Category"/></label>
          <label>Original price (LYD)<input required type="number" min="0.01" step="0.01" value={form.original_price} onChange={event => setForm({ ...form, original_price: event.target.value })} placeholder="0.00"/></label>
          {form.original_price && Number(form.original_price) > 0 && <div className="product-tier-preview"><b>Sale prices</b>{([['A','40%'],['B','50%'],['D','70%'],['F','80%']] as const).map(([tier, discount]) => <span key={tier}>Tier {tier} · {discount}<strong>{money(Math.round((Number(form.original_price) * (1 - Number(discount.replace('%','')) / 100)) / 5) * 5)}</strong></span>)}</div>}
          <div className="product-editor-actions"><button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : selectedId ? 'Save changes' : 'Add product'} <span>→</span></button>{selectedId && <button type="button" className="secondary" disabled={busy} onClick={clearForm}>Cancel</button>}</div>
        </form>
      </section>
      <section className="panel product-catalog-panel"><div className="panel-head"><div><h2>Product catalog</h2><p>{products.filter(product => product.active).length} active products · archived items keep their sales history</p></div></div>
        <div className="product-catalog-tools"><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search product or category…" aria-label="Search products"/><label><input type="checkbox" checked={includeArchived} onChange={event => setIncludeArchived(event.target.checked)}/>Show archived</label></div>
        {loading ? <div className="empty-state">Loading products…</div> : visible.length === 0 ? <div className="empty-state">No products found.</div> : <div className="managed-product-list">{visible.map(product => <article className={`managed-product-row ${!product.active ? 'archived' : ''}`} key={product.id}>
          <div className="managed-product-copy"><b>{product.name}</b><small>{product.category} · Original {money(Number(product.original_price))}{!product.active && <em>Archived</em>}</small></div>
          <button type="button" className="secondary" disabled={busy} onClick={() => startEdit(product)}>Edit</button>
          <button type="button" className={product.active ? 'danger-button' : 'secondary'} disabled={busy} onClick={() => void archive(product)}>{product.active ? 'Remove' : 'Restore'}</button>
        </article>)}</div>}
      </section>
    </div>
  </>;
}
