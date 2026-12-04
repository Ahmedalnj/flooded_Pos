import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = { title: 'Flooded POS', description: 'Point of sale, prices, and accounting' };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
