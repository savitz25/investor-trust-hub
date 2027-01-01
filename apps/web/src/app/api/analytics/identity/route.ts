import { NextResponse } from 'next/server';
import { analyticsDistinctId } from '@/lib/analytics/privacy';
import { createClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

/** Opaque Supabase user id, or null when signed out or the session cannot be read. */
export async function GET() {
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    return NextResponse.json({ distinctId: analyticsDistinctId(data.user?.id) }, NO_STORE);
  } catch {
    return NextResponse.json({ distinctId: null }, NO_STORE);
  }
}
