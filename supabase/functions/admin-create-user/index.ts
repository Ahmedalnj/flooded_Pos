import { withSupabase } from 'npm:@supabase/server';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

export default {
  fetch: withSupabase({ auth: 'user' }, async (request, ctx) => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
    const userId = ctx.userClaims?.sub;
    if (!userId) return json({ error: 'Sign in as an admin first.' }, 401);

    const admin = ctx.supabaseAdmin;
    const { data: caller, error: profileError } = await admin.from('profiles').select('role').eq('id', userId).maybeSingle();
    if (profileError || caller?.role !== 'admin') return json({ error: 'Only an admin can create staff accounts.' }, 403);

    let body: { email?: string; password?: string; display_name?: string; role?: string };
    try { body = await request.json(); } catch { return json({ error: 'Send a valid JSON request.' }, 400); }
    const email = body.email?.trim().toLowerCase();
    const password = body.password || '';
    const displayName = body.display_name?.trim();
    const role = body.role || '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
    if (password.length < 10) return json({ error: 'Password must be at least 10 characters.' }, 400);
    if (!displayName || displayName.length > 100) return json({ error: 'Enter a name up to 100 characters.' }, 400);
    if (!['admin', 'pos', 'accounting', 'customer_service'].includes(role)) return json({ error: 'Choose a valid access role.' }, 400);

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: displayName },
    });
    if (createError || !created.user) return json({ error: createError?.message || 'Could not create this staff user.' }, 400);

    const { error: insertError } = await admin.from('profiles').insert({
      id: created.user.id,
      email,
      display_name: displayName,
      role,
    });
    if (insertError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return json({ error: 'The staff profile could not be saved. The new login was rolled back.' }, 500);
    }

    return json({ id: created.user.id, email, display_name: displayName, role });
  }),
};
