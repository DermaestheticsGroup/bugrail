import { adminRoute } from '@/lib/server/admin-http';
import { deleteRole, saveRole } from '@/lib/server/admin';

type Ctx = { params: Promise<{ value: string }> };
export const PATCH = async (req: Request, { params }: Ctx) => { const { value } = await params; return adminRoute(req, (db, b) => saveRole(db, { value, label: b.label })); };
export const DELETE = async (req: Request, { params }: Ctx) => { const { value } = await params; return adminRoute(req, (db) => deleteRole(db, value)); };
