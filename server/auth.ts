import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { eq, lt } from 'drizzle-orm';
import { db, ensureDatabaseInitialized, getAppSecret, setAppSecret } from './db.ts';
import { revokedTokens, users } from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import type { UserProfile, UserRole } from '../src/types.ts';

const SECRET_FILE = path.resolve(process.cwd(), 'data', '.session_secret');
let cachedSecret: string | null = null;

async function getSessionSecret(): Promise<string> {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (cachedSecret) return cachedSecret;

  const dbSecret = await getAppSecret('session_secret');
  if (dbSecret && dbSecret.length >= 16) {
    cachedSecret = dbSecret;
    return dbSecret;
  }

  let fileSecret = '';
  try {
    if (fs.existsSync(SECRET_FILE)) {
      fileSecret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    }
  } catch {
    // ignore local disk read error
  }

  const secret = fileSecret.length >= 16 ? fileSecret : crypto.randomBytes(32).toString('hex');
  await setAppSecret('session_secret', secret);
  try {
    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    fs.writeFileSync(SECRET_FILE, secret, 'utf8');
  } catch {
    // ignore read-only disk
  }
  cachedSecret = secret;
  return secret;
}

export interface SessionPayload {
  uid: number;
  role: UserRole;
  exp: number;
  jti?: string;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function revokeSessionToken(token: string | null | undefined): Promise<void> {
  if (!token) return;
  try {
    const payload = await verifySession(token);
    const exp = payload?.exp ?? Date.now() + 7 * 24 * 60 * 60 * 1000;
    await db
      .insert(revokedTokens)
      .values({ token_hash: hashToken(token), expires_at: exp })
      .onConflictDoUpdate({
        target: revokedTokens.token_hash,
        set: { expires_at: exp },
      });
    await db.delete(revokedTokens).where(lt(revokedTokens.expires_at, Date.now()));
  } catch {
    // ignore
  }
}

export async function isTokenRevoked(token: string): Promise<boolean> {
  try {
    const rows = await db
      .select({ expires_at: revokedTokens.expires_at })
      .from(revokedTokens)
      .where(eq(revokedTokens.token_hash, hashToken(token)))
      .limit(1);
    return rows.length > 0;
  } catch {
    return false;
  }
}

export async function signSession(uid: number, role: UserRole): Promise<string> {
  const secret = await getSessionSecret();
  const payload: SessionPayload = {
    uid,
    role,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    jti: crypto.randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const secret = await getSessionSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.uid || !parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const headerToken = req.headers['x-session-token'];
  if (typeof headerToken === 'string' && headerToken.length > 0) {
    return headerToken.trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.length > 0) {
    return req.query.token.trim();
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const match = cookieHeader
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith('se_session='));
    if (match) {
      return decodeURIComponent(match.slice('se_session='.length));
    }
  }
  return null;
}

export function sanitizeUser(row: any, includeAdminPrivate = false): UserProfile {
  const { password_hash: _omit, internal_notes, block_reason, firebase_uid: _uid, ...rest } = row;
  if (includeAdminPrivate) {
    return {
      ...rest,
      internal_notes: internal_notes ?? '',
      block_reason: block_reason ?? null,
    } as UserProfile;
  }
  return rest as UserProfile;
}

export interface AuthedRequest extends Request {
  user?: UserProfile;
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    await ensureDatabaseInitialized();

    const token = extractToken(req);
    if (!token) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }

    let row: any = null;
    const payload = await verifySession(token);
    if (payload) {
      if (await isTokenRevoked(token)) {
        res.status(401).json({ error: 'Sessão expirada ou inválida.' });
        return;
      }
      const rows = await db.select().from(users).where(eq(users.id, payload.uid)).limit(1);
      row = rows[0] ?? null;
    } else {
      // Support Firebase ID token verification for Google-authenticated clients
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        const byUid = await db
          .select()
          .from(users)
          .where(eq(users.firebase_uid, decoded.uid))
          .limit(1);
        row = byUid[0] ?? null;
        if (!row && decoded.email) {
          const byEmail = await db
            .select()
            .from(users)
            .where(eq(users.email, decoded.email.trim().toLowerCase()))
            .limit(1);
          row = byEmail[0] ?? null;
        }
      } catch {
        res.status(401).json({ error: 'Sessão expirada ou inválida.' });
        return;
      }
    }

    if (!row || row.is_deleted === 1) {
      res.status(401).json({ error: 'Cadastro não encontrado ou removido pela Central.' });
      return;
    }
    if (row.is_blocked === 1) {
      const blockMsg =
        row.block_reason ||
        (row.role === 'client'
          ? 'Seu cadastro está bloqueado por pagamento em atraso. Regularize para voltar a utilizar.'
          : row.role === 'courier'
          ? 'Acesso bloqueado — não está mais ativo na plataforma'
          : 'Acesso bloqueado pela Central.');
      res.status(403).json({
        error: blockMsg,
        blocked: true,
      });
      return;
    }
    if (row.approval_status !== 'approved') {
      res.status(403).json({
        error:
          row.approval_status === 'pending'
            ? 'Seu cadastro ainda está aguardando aprovação da Central.'
            : 'Seu cadastro foi recusado pela Central.',
        approval_status: row.approval_status,
        rejected_at: row.rejected_at,
      });
      return;
    }
    req.user = sanitizeUser(row, row.role === 'admin');
    next();
  } catch (err) {
    console.error('Authentication middleware error:', err);
    res.status(503).json({ error: 'Erro ao validar sessão. Tente novamente.' });
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Acesso negado para este perfil.' });
      return;
    }
    next();
  };
}
