import { getServerDb } from '@/lib/server-db';
import { markNotifSeen } from '@/lib/server/config';
import { requireUser } from '@/lib/server/session';

/* "I opened the bell now." Read back through /api/config, so there is no GET here.
   Cost: one call per bell opening (about 5 a day per user), one single-row write, never cached. */
export async function PUT(req: Request) {
  const user = await requireUser(req);
  if (!user) return new Response(null, { status: 401 });
  return Response.json({ at: await markNotifSeen(await getServerDb(), user.id) }, { headers: { 'Cache-Control': 'no-store' } });
}
