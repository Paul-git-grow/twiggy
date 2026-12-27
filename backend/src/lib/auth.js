import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { User } from '../models/User.js';

export function signToken(userId, ttl = config.userTokenTtl) {
  return jwt.sign({ sub: String(userId) }, config.jwtSecret, { expiresIn: ttl });
}

/** Verifies a bearer token and returns the user document, or null. Shared by REST and MCP. */
export async function userFromToken(token) {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    return await User.findById(payload.sub);
  } catch {
    return null;
  }
}

export function bearerToken(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

/** Express middleware: sets req.user. Every user-owned query must filter by req.user._id. */
export async function requireAuth(req, res, next) {
  try {
    const user = await userFromToken(bearerToken(req));
    if (!user) return res.status(401).json({ error: 'unauthorized', message: 'Missing or invalid bearer token' });
    req.user = user;
    next();
  } catch (e) {
    next(e);
  }
}
