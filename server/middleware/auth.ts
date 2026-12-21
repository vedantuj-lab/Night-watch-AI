import type { NextFunction, Request, Response } from 'express';
import { isAllowedRequestOrigin } from '../integrations/github.ts';
import {
  type UserProfileRecord,
  type UserRole,
  verifySessionToken,
} from '../services/authService.ts';

export const SESSION_COOKIE_NAME = 'nw_session';

export type AuthenticatedUser = UserProfileRecord;

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      authToken?: string;
      sessionId?: string;
      sessionExpiresAt?: string;
    }
  }
}

function isMutatingMethod(method: string): boolean {
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let fromCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim() || null;
  } else if (typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string') {
    token = (req.cookies[SESSION_COOKIE_NAME] as string).trim() || null;
    fromCookie = Boolean(token);
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
    return;
  }

  // CSRF check for cookie-authenticated mutations
  if (fromCookie && isMutatingMethod(req.method.toUpperCase())) {
    const requestedWith = req.headers['x-requested-with'];
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const host = (req.headers['x-forwarded-host'] || req.headers.host) as string | undefined;
    const originMatchesHost = Boolean(
      origin &&
        host &&
        (() => {
          try {
            return new URL(origin).host === host;
          } catch {
            return false;
          }
        })(),
    );

    if (!requestedWith && !originMatchesHost && !(origin && isAllowedRequestOrigin(origin))) {
      res.status(403).json({ error: 'Invalid request origin for cookie session', code: 'CSRF_BLOCKED' });
      return;
    }
  }

  try {
    const verified = await verifySessionToken(token);
    if (!verified) {
      if (fromCookie) {
        res.clearCookie(SESSION_COOKIE_NAME, {
          httpOnly: true,
          secure: true,
          sameSite: 'none',
          partitioned: true,
          path: '/',
        } as import('express').CookieOptions);
      }
      res.status(401).json({ error: 'Session expired or invalid', code: 'SESSION_EXPIRED' });
      return;
    }
    req.user = verified.user;
    req.authToken = token;
    req.sessionId = verified.sessionId;
    req.sessionExpiresAt = verified.expiresAt;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: `Insufficient permissions. Required role: ${allowedRoles.join(' or ')}.`,
        code: 'FORBIDDEN_ROLE',
      });
      return;
    }
    next();
  };
}
