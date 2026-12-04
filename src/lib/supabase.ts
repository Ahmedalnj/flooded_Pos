import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export const supabase = url && key ? createClient(url, key) : null;

export type Role = 'admin' | 'pos' | 'accounting' | 'customer_service';
export type Tier = 'A' | 'B' | 'D' | 'F';
export type Product = {
  id: string; category: string; name: string; original_price: number;
  opening_stock: number; stock_on_hand: number; legacy_sold: Record<string, number>;
};

export const tierDiscount: Record<Tier, number> = { A: 0.4, B: 0.5, D: 0.7, F: 0.8 };
export const tierPrice = (original: number, tier: Tier) => Math.round((original * (1 - tierDiscount[tier])) / 5) * 5;
export const money = (amount: number) => new Intl.NumberFormat('en-LY', { style: 'currency', currency: 'LYD', maximumFractionDigits: 2 }).format(amount);
