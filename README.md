# Flooded POS

POS, accounting, customer price lookup, and administration workspaces. The admin dashboard includes a per-product sales count, and admin-only pages manage staff logins and the two transfer destinations. Product catalog is imported from `Fooled products.xlsm`; prices and stock live in Supabase. Checkout is atomic: the database validates tier prices, payment splits, stock, and records each sale before reducing inventory.

## Run locally

1. Create a Supabase project and run `supabase/schema.sql` in its SQL Editor. The app also uses the `product_sales_summary` view and the `admin-create-user` Edge Function.
2. Copy `.env.example` to `.env.local` and fill in the Supabase project URL and publishable/anon key.
3. Install dependencies with `npm install`, then run `npm run dev`.
4. In Supabase Authentication, create the first staff account. Copy its user UUID from **Authentication → Users**, then run this SQL once in the SQL Editor, replacing the UUID and name:

   ```sql
   insert into public.profiles(id, display_name, role)
   values ('AUTH_USER_UUID', 'Owner', 'admin');
   ```

   Create other staff accounts in Authentication, then add their UUID and role to `profiles` (`pos`, `accounting`, or `customer_service`).
5. Import catalog records using `supabase/seed.sql` in the Supabase SQL Editor. It preserves original prices, opening stock and workbook sold counts. Stock on hand is opening stock minus workbook sold units. Historical workbook sales have no dates or payment breakdown and are kept as a baseline, not included in dated accounting reports.
6. Deploy the repository to Vercel and add the two environment variables from `.env.example`.

Admins can add staff users, set their roles, rename the two transfer accounts, and enable or disable either account from the Admin workspace. The Edge Function checks the caller's admin role before it creates an Auth login.

Transfer payment accounts start as “Transfer Account 1” and “Transfer Account 2”; an admin can rename them in Supabase `payment_accounts`.
