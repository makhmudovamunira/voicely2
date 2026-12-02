import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config, isLanguage, DEFAULT_LANGUAGE } from './config.js';
import { query } from './db.js';
import { mailEnabled, sendVerificationCode } from './mail.js';

const CODE_TTL_MIN = 15;
const MAX_CODE_ATTEMPTS = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

export function publicUser(u) {
  return { id: Number(u.id), email: u.email, name: u.name, language: u.language, voice: u.voice || 'female', verified: u.verified };
}

export function signToken(user) {
  return jwt.sign({ sub: String(user.id) }, config.jwtSecret, { expiresIn: '30d' });
}

export async function userFromToken(token) {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const { rows } = await query('SELECT * FROM users WHERE id = $1', [payload.sub]);
    return rows[0] || null;
  } catch {
    return null;
  }
}

export async function requireAuth(req, _res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    const user = await userFromToken(token);
    if (!user) throw new HttpError(401, 'unauthorized');
    if (!user.verified) throw new HttpError(403, 'not_verified');
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

function newCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function normEmail(email) {
  return String(email || '').trim().toLowerCase();
}

async function issueCode(user) {
  const code = newCode();
  const hash = await bcrypt.hash(code, 8);
  await query(
    `UPDATE users SET verify_code = $1, verify_expires = now() + interval '${CODE_TTL_MIN} minutes', verify_attempts = 0 WHERE id = $2`,
    [hash, user.id],
  );
  await sendVerificationCode(user.email, code, user.language);
}

export async function register({ email, password, name, language }) {
  email = normEmail(email);
  name = String(name || '').trim().slice(0, 60);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'invalid_email');
  if (!password || String(password).length < 6) throw new HttpError(400, 'weak_password');
  if (!name) throw new HttpError(400, 'name_required');
  const lang = isLanguage(language) ? language : DEFAULT_LANGUAGE;

  const existing = (await query('SELECT * FROM users WHERE email = $1', [email])).rows[0];
  if (existing?.verified) throw new HttpError(409, 'email_taken');

  const hash = await bcrypt.hash(String(password), 10);
  // Without SMTP there is no way to deliver a code, so accounts are verified at once.
  const verified = !mailEnabled;
  let user;
  if (existing) {
    user = (await query(
      'UPDATE users SET password_hash = $1, name = $2, language = $3, verified = $4 WHERE id = $5 RETURNING *',
      [hash, name, lang, verified, existing.id],
    )).rows[0];
  } else {
    user = (await query(
      'INSERT INTO users (email, password_hash, name, language, verified) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [email, hash, name, lang, verified],
    )).rows[0];
  }

  if (verified) return { user: publicUser(user), token: signToken(user) };
  await issueCode(user);
  return { user: publicUser(user), needsVerification: true };
}

export async function verify({ email, code }) {
  email = normEmail(email);
  const user = (await query('SELECT * FROM users WHERE email = $1', [email])).rows[0];
  if (!user) throw new HttpError(400, 'invalid_code');
  if (user.verified) return { user: publicUser(user), token: signToken(user) };
  if (!user.verify_code || new Date(user.verify_expires) < new Date()) throw new HttpError(400, 'code_expired');
  if (user.verify_attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(429, 'too_many_attempts');

  const ok = await bcrypt.compare(String(code || '').trim(), user.verify_code);
  if (!ok) {
    await query('UPDATE users SET verify_attempts = verify_attempts + 1 WHERE id = $1', [user.id]);
    throw new HttpError(400, 'invalid_code');
  }
  const updated = (await query(
    'UPDATE users SET verified = TRUE, verify_code = NULL, verify_expires = NULL WHERE id = $1 RETURNING *',
    [user.id],
  )).rows[0];
  return { user: publicUser(updated), token: signToken(updated) };
}

export async function resend({ email }) {
  email = normEmail(email);
  const user = (await query('SELECT * FROM users WHERE email = $1', [email])).rows[0];
  // Do not reveal whether the email exists.
  if (user && !user.verified) await issueCode(user);
  return { ok: true };
}

export async function login({ email, password }) {
  email = normEmail(email);
  const user = (await query('SELECT * FROM users WHERE email = $1', [email])).rows[0];
  if (!user || !(await bcrypt.compare(String(password || ''), user.password_hash))) {
    throw new HttpError(401, 'invalid_credentials');
  }
  if (!user.verified) {
    await issueCode(user);
    return { user: publicUser(user), needsVerification: true };
  }
  return { user: publicUser(user), token: signToken(user) };
}
