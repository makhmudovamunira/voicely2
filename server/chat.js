import crypto from 'node:crypto';
import { query } from './db.js';
import { translate } from './translate.js';
import { HttpError } from './auth.js';
import { LANGUAGES } from './config.js';

const INVITE_TTL_DAYS = 7;
const MAX_MESSAGE_LEN = 4000;

export async function assertMember(conversationId, userId) {
  const { rows } = await query(
    'SELECT role FROM members WHERE conversation_id = $1 AND user_id = $2',
    [conversationId, userId],
  );
  if (!rows[0]) throw new HttpError(404, 'conversation_not_found');
  return rows[0];
}

export async function memberIds(conversationId) {
  const { rows } = await query('SELECT user_id FROM members WHERE conversation_id = $1', [conversationId]);
  return rows.map((r) => Number(r.user_id));
}

// ---------- Conversations ----------

export async function listConversations(user) {
  const { rows } = await query(
    `SELECT c.id, c.type, c.name, c.created_at, m.last_read_at,
            (SELECT COUNT(*) FROM members mm WHERE mm.conversation_id = c.id)::int AS member_count,
            other.id AS other_id, other.name AS other_name, other.email AS other_email, other.language AS other_language,
            lm.id AS last_id, lm.text AS last_text, lm.lang AS last_lang, lm.created_at AS last_at,
            lm.sender_id AS last_sender_id, lt.text AS last_translated,
            (SELECT COUNT(*) FROM messages um
               WHERE um.conversation_id = c.id AND um.created_at > m.last_read_at
                 AND um.sender_id IS DISTINCT FROM $1)::int AS unread
       FROM members m
       JOIN conversations c ON c.id = m.conversation_id
       LEFT JOIN LATERAL (
         SELECT u.* FROM members om JOIN users u ON u.id = om.user_id
          WHERE c.type = 'direct' AND om.conversation_id = c.id AND om.user_id <> $1
          LIMIT 1
       ) other ON TRUE
       LEFT JOIN LATERAL (
         SELECT * FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1
       ) lm ON TRUE
       LEFT JOIN message_translations lt ON lt.message_id = lm.id AND lt.lang = $2
      WHERE m.user_id = $1
      ORDER BY COALESCE(lm.created_at, c.created_at) DESC`,
    [user.id, user.language],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    type: r.type,
    name: r.type === 'direct' ? r.other_name || '—' : r.name,
    other: r.other_id
      ? { id: Number(r.other_id), name: r.other_name, email: r.other_email, language: r.other_language }
      : null,
    memberCount: r.member_count,
    unread: r.unread,
    lastMessage: r.last_id
      ? {
          id: Number(r.last_id),
          text: r.last_lang === user.language ? r.last_text : r.last_translated || r.last_text,
          senderId: r.last_sender_id ? Number(r.last_sender_id) : null,
          createdAt: r.last_at,
        }
      : null,
  }));
}

export async function getConversation(user, conversationId) {
  await assertMember(conversationId, user.id);
  const conv = (await query('SELECT * FROM conversations WHERE id = $1', [conversationId])).rows[0];
  const { rows: members } = await query(
    `SELECT u.id, u.name, u.email, u.language, m.role FROM members m JOIN users u ON u.id = m.user_id
      WHERE m.conversation_id = $1 ORDER BY m.joined_at`,
    [conversationId],
  );
  const other = conv.type === 'direct' ? members.find((m) => Number(m.id) !== Number(user.id)) : null;
  return {
    id: Number(conv.id),
    type: conv.type,
    name: conv.type === 'direct' ? other?.name || '—' : conv.name,
    members: members.map((m) => ({ id: Number(m.id), name: m.name, email: m.email, language: m.language, role: m.role })),
  };
}

async function findOrCreateDirect(userA, userB) {
  const [a, b] = [Number(userA), Number(userB)].sort((x, y) => x - y);
  const key = `${a}:${b}`;
  const existing = (await query('SELECT id FROM conversations WHERE direct_key = $1', [key])).rows[0];
  if (existing) return Number(existing.id);
  const conv = (await query(
    `INSERT INTO conversations (type, direct_key, created_by) VALUES ('direct', $1, $2)
     ON CONFLICT (direct_key) DO UPDATE SET direct_key = EXCLUDED.direct_key RETURNING id`,
    [key, userA],
  )).rows[0];
  await query(
    `INSERT INTO members (conversation_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING`,
    [conv.id, a, b],
  );
  return Number(conv.id);
}

export async function startDirect(user, email) {
  email = String(email || '').trim().toLowerCase();
  const other = (await query('SELECT id FROM users WHERE email = $1 AND verified', [email])).rows[0];
  if (!other) throw new HttpError(404, 'user_not_found');
  if (Number(other.id) === Number(user.id)) throw new HttpError(400, 'cannot_chat_self');
  return findOrCreateDirect(user.id, other.id);
}

export async function createGroup(user, name) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'name_required');
  const conv = (await query(
    `INSERT INTO conversations (type, name, created_by) VALUES ('group', $1, $2) RETURNING id`,
    [name, user.id],
  )).rows[0];
  await query(`INSERT INTO members (conversation_id, user_id, role) VALUES ($1, $2, 'owner')`, [conv.id, user.id]);
  return Number(conv.id);
}

export async function leaveConversation(user, conversationId) {
  await assertMember(conversationId, user.id);
  await query('DELETE FROM members WHERE conversation_id = $1 AND user_id = $2', [conversationId, user.id]);
  const { rows } = await query('SELECT COUNT(*)::int AS n FROM members WHERE conversation_id = $1', [conversationId]);
  if (rows[0].n === 0) await query('DELETE FROM conversations WHERE id = $1', [conversationId]);
}

export async function markRead(user, conversationId) {
  await query(
    'UPDATE members SET last_read_at = now() WHERE conversation_id = $1 AND user_id = $2',
    [conversationId, user.id],
  );
}

// ---------- Invites ----------

/** conversationId = null creates a personal invite that opens a 1-to-1 chat with the inviter. */
export async function createInvite(user, conversationId) {
  if (conversationId) {
    await assertMember(conversationId, user.id);
    const conv = (await query('SELECT type FROM conversations WHERE id = $1', [conversationId])).rows[0];
    if (conv.type !== 'group') throw new HttpError(400, 'invite_group_only');
  }
  const token = crypto.randomBytes(12).toString('base64url');
  await query(
    `INSERT INTO invites (token, conversation_id, created_by, expires_at)
     VALUES ($1, $2, $3, now() + interval '${INVITE_TTL_DAYS} days')`,
    [token, conversationId || null, user.id],
  );
  return token;
}

async function loadInvite(token) {
  const inv = (await query(
    `SELECT i.*, c.name AS conversation_name, u.name AS inviter_name, u.language AS inviter_language,
            (SELECT COUNT(*) FROM members WHERE conversation_id = i.conversation_id)::int AS member_count
       FROM invites i
       JOIN users u ON u.id = i.created_by
       LEFT JOIN conversations c ON c.id = i.conversation_id
      WHERE i.token = $1`,
    [String(token || '')],
  )).rows[0];
  if (!inv || new Date(inv.expires_at) < new Date()) throw new HttpError(404, 'invite_invalid');
  return inv;
}

export async function previewInvite(token) {
  const inv = await loadInvite(token);
  return {
    type: inv.conversation_id ? 'group' : 'direct',
    groupName: inv.conversation_name,
    memberCount: inv.conversation_id ? inv.member_count : null,
    inviter: { name: inv.inviter_name, language: inv.inviter_language },
    expiresAt: inv.expires_at,
  };
}

export async function acceptInvite(user, token) {
  const inv = await loadInvite(token);
  if (!inv.conversation_id) {
    if (Number(inv.created_by) === Number(user.id)) throw new HttpError(400, 'cannot_chat_self');
    return { conversationId: await findOrCreateDirect(inv.created_by, user.id), joined: true };
  }
  const res = await query(
    'INSERT INTO members (conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [inv.conversation_id, user.id],
  );
  return { conversationId: Number(inv.conversation_id), joined: res.rowCount > 0 };
}

// ---------- Messages ----------

function shapeMessage(row, viewerLang, translatedText) {
  const same = row.lang === viewerLang;
  const text = same ? row.text : translatedText ?? row.text;
  return {
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    kind: row.kind,
    sender: row.sender_id ? { id: Number(row.sender_id), name: row.sender_name } : null,
    original: row.text,
    originalLang: row.lang,
    text,
    lang: viewerLang,
    translated: !same && translatedText != null && translatedText !== row.text,
    // The server could not translate; the listener's browser will try instead.
    translationFailed: !same && translatedText == null,
    createdAt: row.created_at,
  };
}

async function cacheTranslation(messageId, lang, text) {
  await query(
    `INSERT INTO message_translations (message_id, lang, text) VALUES ($1, $2, $3)
     ON CONFLICT (message_id, lang) DO UPDATE SET text = EXCLUDED.text`,
    [messageId, lang, text],
  );
}

async function translateRow(row, lang) {
  const r = await translate(row.text, lang, row.lang, { strict: row.kind === 'speech' });
  if (r.ok) await cacheTranslation(row.id, lang, r.text);
  return r.ok ? r.text : null;
}

export async function listMessages(user, conversationId, beforeId, limit = 50) {
  await assertMember(conversationId, user.id);
  const params = [conversationId, user.language, Math.min(Number(limit) || 50, 100)];
  let where = 'm.conversation_id = $1';
  if (beforeId) {
    params.push(beforeId);
    where += ` AND m.id < $${params.length}`;
  }
  const { rows } = await query(
    `SELECT m.*, u.name AS sender_name, t.text AS translated
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       LEFT JOIN message_translations t ON t.message_id = m.id AND t.lang = $2
      WHERE ${where}
      ORDER BY m.id DESC LIMIT $3`,
    params,
  );
  // Translate whatever is missing from the cache (older messages, new members).
  const missing = rows.filter((r) => r.lang !== user.language && r.translated == null);
  await Promise.all(missing.map(async (r) => { r.translated = await translateRow(r, user.language); }));
  return rows.reverse().map((r) => shapeMessage(r, user.language, r.translated));
}

/**
 * Store a message, translate it into every member's language, and return
 * one personalised payload per member: Map<userId, message>.
 */
export async function sendMessage(user, conversationId, rawText, kind = 'text') {
  await assertMember(conversationId, user.id);
  const text = String(rawText || '').trim().slice(0, MAX_MESSAGE_LEN);
  if (!text) throw new HttpError(400, 'empty_message');

  const { rows: members } = await query(
    'SELECT u.id, u.language FROM members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = $1',
    [conversationId],
  );
  const targets = [...new Set(members.map((m) => m.language))];

  // Speech was recognised in the speaker's own language, so that language is
  // certain. Typed text may be in another language, so let the translator
  // detect it and record the language that was actually written.
  const strict = kind === 'speech';
  const results = new Map();
  await Promise.all(
    targets
      .filter((lang) => lang !== user.language || (targets.length === 1 && !strict))
      .map(async (lang) => results.set(lang, await translate(text, lang, user.language, { strict }))),
  );
  let sourceLang = user.language;
  if (!strict) {
    for (const r of results.values()) {
      if (r.ok && r.detected && LANGUAGES.includes(r.detected)) { sourceLang = r.detected; break; }
    }
  }

  const row = (await query(
    `INSERT INTO messages (conversation_id, sender_id, text, lang, kind) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [conversationId, user.id, text, sourceLang, kind],
  )).rows[0];
  row.sender_name = user.name;

  const translations = new Map();
  for (const lang of targets) {
    if (lang === sourceLang) continue;
    let r = results.get(lang);
    if (!r) r = await translate(text, lang, sourceLang); // sender's own language, when they wrote in another one
    if (r.ok) {
      translations.set(lang, r.text);
      await cacheTranslation(row.id, lang, r.text);
    }
  }

  const payloads = new Map();
  for (const m of members) {
    payloads.set(Number(m.id), shapeMessage(row, m.language, translations.get(m.language)));
  }
  await markRead(user, conversationId);
  return payloads;
}

/** Translate an arbitrary message into the viewer's language on request (e.g. after a language change). */
export async function translateMessageFor(user, messageId) {
  const row = (await query(
    `SELECT m.*, u.name AS sender_name FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.id = $1`,
    [messageId],
  )).rows[0];
  if (!row) throw new HttpError(404, 'message_not_found');
  await assertMember(row.conversation_id, user.id);
  const translated = row.lang === user.language ? null : await translateRow(row, user.language);
  return shapeMessage(row, user.language, translated);
}
