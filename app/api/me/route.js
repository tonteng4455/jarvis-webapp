// app/api/me/route.js
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSession } from '../../../lib/session';
import { supabaseAdmin } from '../../../lib/supabaseAdmin';


export async function GET() {
  const session = await getSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const supabase = supabaseAdmin();
  // Only the columns this response uses (the row can carry more); '*' is the fallback if an optional column (card_theme.sql) is missing.
  const readUser = async () => {
    const narrow = await supabase.from('users').select('display_name, picture_url, phone_number, card_theme').eq('line_user_id', session.lineUserId).maybeSingle();
    return narrow.error ? await supabase.from('users').select('*').eq('line_user_id', session.lineUserId).maybeSingle() : narrow;
  };
  const { data: user } = await readUser();

  return NextResponse.json({
    lineUserId: session.lineUserId,
    displayName: user?.display_name ?? session.displayName,
    pictureUrl: user?.picture_url ?? session.pictureUrl,
    phoneNumber: user?.phone_number ?? null,
    cardTheme: user?.card_theme ?? null,
  });
}
