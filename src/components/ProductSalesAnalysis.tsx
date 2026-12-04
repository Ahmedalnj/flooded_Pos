'use client';

import { useEffect, useMemo, useState } from 'react';
import { money, Product, supabase, Tier, tierPrice } from '@/lib/supabase';

type Summary = { product_id: string; sold_units: number; sold_a: number; sold_b: number; sold_d: number; sold_f: number; revenue_lyd: number; sold_custom: number };
const tiers: Tier[] = ['A', 'B', 'D', 'F'];

export default function ProductSalesAnalysis({ products }: { products: Product[] }) {
  const [summary, setSummary] = useState<Record<string, Summary>>({});
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    if (!supabase) return;
    const { data, error: requestError } = await supabase.from('product_sales_summary').select('product_id,sold_units,sold_a,sold_b,sold_d,sold_f,revenue_lyd,sold_custom');
    if (requestError) setError(requestError.message);
    else setSummary(Object.fromEntries((data ?? []).map(row => [row.product_id, row as Summary])));
    setLoading(false);
  }

  useEffect(() => { void load(); }, [products]);

  const rows = useMemo(() => products.map(product => {
    const current = summary[product.id];
    const legacy = product.legacy_sold || {};
    const byTier = Object.fromEntries(tiers.map(tier => [tier, Number(legacy[tier] || 0) + Number(current?.[`sold_${tier.toLowerCase()}` as keyof Summary] || 0)])) as Record<Tier, number>;
    const legacyUnits = Object.values(legacy).reduce((sum, amount) => sum + Number(amount || 0), 0);
    const legacyRevenue = tiers.reduce((sum, tier) => sum + Number(legacy[tier] || 0) * tierPrice(product.original_price, tier), 0);
    return {
      ...product,
      byTier,
      soldCustom: Number(current?.sold_custom || 0),
      sold: legacyUnits + Number(current?.sold_units || 0),
      revenue: legacyRevenue + Number(current?.revenue_lyd || 0),
    };
  }).filter(row => `${row.name} ${row.category}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => b.sold - a.sold || a.name.localeCompare(b.name)), [products, query, summary]);

  return <section className="panel product-analysis">
    <div className="panel-head"><div><h2>Product sales analysis</h2><p>All-time units sold per product, including the workbook baseline.</p></div><span className="result-count">{rows.length} products</span></div>
    <div className="analysis-toolbar"><input aria-label="Search product sales" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search product or category…"/><span>Workbook sales plus POS sales</span></div>
    {error && <p className="error">Couldn’t load product sales: {error}</p>}
    <div className="product-analysis-scroll"><table className="product-analysis-table"><thead><tr><th>PRODUCT</th><th>CATEGORY</th><th>TIER A</th><th>TIER B</th><th>TIER D</th><th>TIER F</th><th>CUSTOM</th><th>UNITS SOLD</th><th>SALES VALUE</th></tr></thead><tbody>
      {rows.map(row => <tr key={row.id}><td>{row.name}</td><td>{row.category}</td><td>{row.byTier.A}</td><td>{row.byTier.B}</td><td>{row.byTier.D}</td><td>{row.byTier.F}</td><td>{row.soldCustom}</td><td><strong>{row.sold}</strong></td><td>{money(row.revenue)}</td></tr>)}
      {!loading && rows.length === 0 && <tr><td colSpan={9} className="table-empty">No matching products.</td></tr>}
    </tbody></table></div>
    {loading && <p className="table-loading">Loading product sales…</p>}
  </section>;
}
