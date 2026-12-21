import { adminRoute } from '@/lib/server/admin-http';
import { getPermissions, savePermissions, saveRole } from '@/lib/server/admin';

export const GET = (req: Request) => adminRoute(req, (db) => getPermissions(db));
export const PUT = (req: Request) => adminRoute(req, (db, b) => savePermissions(db, b));
export const POST = (req: Request) => adminRoute(req, (db, b) => saveRole(db, { code: b.code, label: b.label }));
