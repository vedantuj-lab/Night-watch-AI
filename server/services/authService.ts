import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { getSessionSecret } from '../config.ts';
import { getDb } from '../db/index.ts';

const scryptAsync = promisify(crypto.scrypt);
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;

export type UserRole = 'ADMIN' | 'DEVELOPER' | 'VIEWER';
export type UserStatus = 'active' | 'deactivated';

export interface UserProfileRecord {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  avatarUrl: string | null;
  jobTitle: string | null;
  themePreference: string;
  timezone: string;
  onboardingCompleted: boolean;
  onboardingSkipped: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface VerifiedSessionResult {
  user: UserProfileRecord;
  sessionId: string;
  expiresAt: string;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken, 'utf8')
    .digest('hex');
}

function getEncryptionKey(): Buffer {
  return crypto.createHash('sha256').update(getSessionSecret(), 'utf8').digest();
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(ciphertext: string | null | undefined): string | null {
  if (!ciphertext) return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getEncryptionKey(),
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function normalizeRole(raw: string | null | undefined): UserRole {
  if (raw === 'ADMIN' || raw === 'DEVELOPER' || raw === 'VIEWER') {
    return raw;
  }
  return 'DEVELOPER';
}

export function normalizeStatus(raw: string | null | undefined): UserStatus {
  return raw === 'deactivated' ? 'deactivated' : 'active';
}

export async function createSession(
  userId: string,
  meta?: { userAgent?: string | null; ipAddress?: string | null },
): Promise<{ id: string; token: string; expiresAt: string }> {
  const db = getDb();
  const id = crypto.randomUUID();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

  await db.query(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, user_agent, ip_address, last_active_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      userId,
      tokenHash,
      expiresAt,
      nowIso,
      meta?.userAgent ? meta.userAgent.slice(0, 240) : null,
      meta?.ipAddress ? meta.ipAddress.slice(0, 64) : null,
      nowIso,
    ],
  );

  return { id, token: rawToken, expiresAt };
}

export async function verifySessionToken(
  rawToken: string,
): Promise<VerifiedSessionResult | null> {
  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const row = await db.queryOne<{
    session_id: string;
    expires_at: string;
    last_active_at: string | null;
    user_id: string;
    name: string;
    email: string;
    role: string | null;
    status: string | null;
    avatar_url: string | null;
    job_title: string | null;
    theme_preference: string | null;
    timezone: string | null;
    onboarding_completed: number | null;
    onboarding_skipped: number | null;
    last_login_at: string | null;
    created_at: string;
  }>(
    `SELECT s.id AS session_id, s.expires_at, s.last_active_at,
            u.id AS user_id, u.name, u.email, u.role, u.status, u.avatar_url,
            u.job_title, u.theme_preference, u.timezone,
            u.onboarding_completed, u.onboarding_skipped, u.last_login_at, u.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1`,
    [tokenHash],
  );

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await db.query('DELETE FROM sessions WHERE id = $1', [row.session_id]);
    return null;
  }

  if (normalizeStatus(row.status) !== 'active') {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
    return null;
  }

  const lastActiveMs = row.last_active_at ? new Date(row.last_active_at).getTime() : 0;
  if (Date.now() - lastActiveMs > 60_000) {
    await db.query('UPDATE sessions SET last_active_at = $1 WHERE id = $2', [
      new Date().toISOString(),
      row.session_id,
    ]);
  }

  return {
    sessionId: row.session_id,
    expiresAt: row.expires_at,
    user: {
      id: row.user_id,
      name: row.name,
      email: row.email,
      role: normalizeRole(row.role),
      status: 'active',
      avatarUrl: row.avatar_url ?? null,
      jobTitle: row.job_title ?? null,
      themePreference: row.theme_preference || 'dark',
      timezone: row.timezone || 'UTC',
      onboardingCompleted: Boolean(row.onboarding_completed),
      onboardingSkipped: Boolean(row.onboarding_skipped),
      lastLoginAt: row.last_login_at ?? null,
      createdAt: row.created_at,
    },
  };
}

export async function revokeSessionToken(rawToken: string): Promise<void> {
  const db = getDb();
  const tokenHash = hashToken(rawToken);
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
}

export async function listUserSessions(userId: string, currentSessionId?: string) {
  const db = getDb();
  const nowIso = new Date().toISOString();
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= $2', [userId, nowIso]);

  const rows = await db.query<{
    id: string;
    user_agent: string | null;
    ip_address: string | null;
    created_at: string;
    last_active_at: string | null;
    expires_at: string;
  }>(
    `SELECT id, user_agent, ip_address, created_at, last_active_at, expires_at
     FROM sessions
     WHERE user_id = $1
     ORDER BY COALESCE(last_active_at, created_at) DESC`,
    [userId],
  );

  return rows.rows.map((s) => ({
    id: s.id,
    userAgent: s.user_agent || 'Browser or API client',
    ipAddress: s.ip_address || 'Unknown',
    createdAt: s.created_at,
    lastActiveAt: s.last_active_at || s.created_at,
    expiresAt: s.expires_at,
    isCurrent: Boolean(currentSessionId && s.id === currentSessionId),
  }));
}

export async function revokeOtherSessions(userId: string, currentSessionId: string): Promise<number> {
  const db = getDb();
  const res = await db.query('DELETE FROM sessions WHERE user_id = $1 AND id != $2', [
    userId,
    currentSessionId,
  ]);
  return res.rowCount;
}

export async function revokeSessionById(userId: string, sessionId: string): Promise<boolean> {
  const db = getDb();
  const res = await db.query('DELETE FROM sessions WHERE id = $1 AND user_id = $2', [
    sessionId,
    userId,
  ]);
  return res.rowCount > 0;
}

export async function createPasswordResetToken(userId: string): Promise<string> {
  const db = getDb();
  const rawToken = crypto.randomBytes(24).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS).toISOString();

  await db.query(
    'INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)',
    [crypto.randomUUID(), userId, tokenHash, expiresAt, now.toISOString()],
  );
  return rawToken;
}

export async function consumePasswordResetToken(
  rawToken: string,
  newPassword: string,
): Promise<{ ok: boolean; userId?: string; email?: string }> {
  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const row = await db.queryOne<{
    id: string;
    user_id: string;
    expires_at: string;
    used_at: string | null;
  }>(
    'SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = $1',
    [tokenHash],
  );

  if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false };
  }

  const user = await db.queryOne<{ email: string; status: string | null }>(
    'SELECT email, status FROM users WHERE id = $1',
    [row.user_id],
  );
  if (!user || normalizeStatus(user.status) !== 'active') {
    return { ok: false };
  }

  const newHash = await hashPassword(newPassword);
  const nowIso = new Date().toISOString();

  await db.query('UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3', [
    newHash,
    nowIso,
    row.user_id,
  ]);
  await db.query('UPDATE password_reset_tokens SET used_at = $1 WHERE id = $2', [nowIso, row.id]);
  await db.query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);

  return { ok: true, userId: row.user_id, email: user.email };
}

export async function listUsers(params?: {
  search?: string;
  role?: string;
  status?: string;
}): Promise<UserProfileRecord[]> {
  const db = getDb();
  let sql = `
    SELECT id, name, email, role, status, avatar_url, job_title,
           theme_preference, timezone, onboarding_completed, onboarding_skipped,
           last_login_at, created_at
    FROM users
    WHERE 1=1
  `;
  const queryArgs: unknown[] = [];

  if (params?.search && params.search.trim()) {
    const term = `%${params.search.trim().toLowerCase()}%`;
    queryArgs.push(term);
    sql += ` AND (LOWER(name) LIKE $${queryArgs.length} OR LOWER(email) LIKE $${queryArgs.length})`;
  }

  if (params?.role && ['ADMIN', 'DEVELOPER', 'VIEWER'].includes(params.role)) {
    queryArgs.push(params.role);
    sql += ` AND role = $${queryArgs.length}`;
  }

  if (params?.status && ['active', 'deactivated'].includes(params.status)) {
    queryArgs.push(params.status);
    sql += ` AND status = $${queryArgs.length}`;
  }

  sql += ' ORDER BY created_at DESC';

  const res = await db.query<{
    id: string;
    name: string;
    email: string;
    role: string | null;
    status: string | null;
    avatar_url: string | null;
    job_title: string | null;
    theme_preference: string | null;
    timezone: string | null;
    onboarding_completed: number | null;
    onboarding_skipped: number | null;
    last_login_at: string | null;
    created_at: string;
  }>(sql, queryArgs);

  return res.rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    role: normalizeRole(row.role),
    status: normalizeStatus(row.status),
    avatarUrl: row.avatar_url ?? null,
    jobTitle: row.job_title ?? null,
    themePreference: row.theme_preference || 'dark',
    timezone: row.timezone || 'UTC',
    onboardingCompleted: Boolean(row.onboarding_completed),
    onboardingSkipped: Boolean(row.onboarding_skipped),
    lastLoginAt: row.last_login_at ?? null,
    createdAt: row.created_at,
  }));
}

export async function countActiveAdmins(): Promise<number> {
  const db = getDb();
  const row = await db.queryOne<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM users WHERE role = 'ADMIN' AND status = 'active'",
  );
  return Number(row?.cnt ?? 0);
}

export async function createUserByAdmin(params: {
  name: string;
  email: string;
  password: string;
  role: UserRole;
}): Promise<UserProfileRecord> {
  const db = getDb();
  const email = params.email.toLowerCase();

  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    [email],
  );
  if (existing) {
    throw new Error('An account with this email already exists');
  }

  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(params.password);
  const now = new Date().toISOString();

  await db.query(
    `INSERT INTO users (id, name, email, password_hash, role, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'active', $6, $6)`,
    [userId, params.name, email, passwordHash, params.role, now],
  );

  await db.query(
    `INSERT INTO user_settings (user_id, scan_schedule, risk_threshold, auto_investigate, notify_critical, notify_pr_ready, notify_morning_report, updated_at)
     VALUES ($1, 'daily', 'medium', 1, 1, 1, 1, $2)`,
    [userId, now],
  );

  return {
    id: userId,
    name: params.name,
    email,
    role: params.role,
    status: 'active',
    avatarUrl: null,
    jobTitle: null,
    themePreference: 'dark',
    timezone: 'UTC',
    onboardingCompleted: false,
    onboardingSkipped: false,
    lastLoginAt: null,
    createdAt: now,
  };
}

export async function updateUserRole(userId: string, role: UserRole): Promise<void> {
  const db = getDb();
  const user = await db.queryOne<{ role: string; status: string }>(
    'SELECT role, status FROM users WHERE id = $1',
    [userId],
  );
  if (!user) {
    throw new Error('User not found');
  }

  if (user.role === 'ADMIN' && role !== 'ADMIN' && user.status === 'active') {
    const adminCount = await countActiveAdmins();
    if (adminCount <= 1) {
      throw new Error('Cannot demote the last active administrator.');
    }
  }

  await db.query('UPDATE users SET role = $1, updated_at = $2 WHERE id = $3', [
    role,
    new Date().toISOString(),
    userId,
  ]);
}

export async function updateUserStatus(userId: string, status: UserStatus): Promise<void> {
  const db = getDb();
  const user = await db.queryOne<{ role: string; status: string }>(
    'SELECT role, status FROM users WHERE id = $1',
    [userId],
  );
  if (!user) {
    throw new Error('User not found');
  }

  if (user.role === 'ADMIN' && status === 'deactivated') {
    const adminCount = await countActiveAdmins();
    if (adminCount <= 1) {
      throw new Error('Cannot deactivate the last active administrator.');
    }
  }

  const now = new Date().toISOString();
  await db.query('UPDATE users SET status = $1, updated_at = $2 WHERE id = $3', [
    status,
    now,
    userId,
  ]);

  if (status === 'deactivated') {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  }
}

export async function deleteUserById(userId: string): Promise<void> {
  const db = getDb();
  const user = await db.queryOne<{ role: string; status: string }>(
    'SELECT role, status FROM users WHERE id = $1',
    [userId],
  );
  if (!user) {
    throw new Error('User not found');
  }

  if (user.role === 'ADMIN' && user.status === 'active') {
    const adminCount = await countActiveAdmins();
    if (adminCount <= 1) {
      throw new Error('Cannot remove the last active administrator.');
    }
  }

  await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  await db.query('DELETE FROM user_settings WHERE user_id = $1', [userId]);
  await db.query('DELETE FROM users WHERE id = $1', [userId]);
}

export async function setOnboardingState(
  userId: string,
  completed: boolean,
  skipped: boolean,
): Promise<void> {
  const db = getDb();
  await db.query(
    'UPDATE users SET onboarding_completed = $1, onboarding_skipped = $2, updated_at = $3 WHERE id = $4',
    [completed ? 1 : 0, skipped ? 1 : 0, new Date().toISOString(), userId],
  );
}

