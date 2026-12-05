import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { Server as SocketServer } from 'socket.io';
import { config, isLanguage, LANGUAGES } from './config.js';
import { migrate, query } from './db.js';
import { mailEnabled } from './mail.js';
import * as auth from './auth.js';
import * as chat from './chat.js';
import { setupCalls, activeCallFor, userChanged } from './calls.js';
import { synthesize, ttsAvailable, diagnoseTts } from './tts.js';
import { serverSttAvailable } from './stt.js';
import { diagnose as diagnoseTranslate, providerStatus } from './translate.js';

const { HttpError, requireAuth, publicUser } = auth;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(__dirname, '../client/dist');

const app = express();
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      connectSrc: ["'self'", 'ws:', 'wss:', 'https://translate.googleapis.com', 'https://edge.microsoft.com', 'https://api-edge.cognitive.microsofttranslator.com'],
      imgSrc: ["'self'", 'data:'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      mediaSrc: ["'self'", 'blob:'],
    },
  },
}));
app.use(express.json({ limit: '100kb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((data) => { if (!res.headersSent) res.json(data); }).catch(next);
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const idParam = (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, 'invalid_id');
  return n;
};

// ---------- Public ----------
app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/config', (_req, res) => res.json({ languages: LANGUAGES, emailVerification: mailEnabled, serverVoice: ttsAvailable(), serverStt: serverSttAvailable(), iceServers: config.iceServers }));

// Shows which translation and voice services work from this server (no secrets).
const diagLimiter = rateLimit({ windowMs: 60 * 1000, limit: 5 });
app.get('/api/diag', diagLimiter, wrap(async () => ({
  translation: await diagnoseTranslate(),
  // What happened on the last real phrase each service was asked to translate.
  lastTranslations: providerStatus,
  voice: await diagnoseTts(),
  keys: {
    googleTranslate: Boolean(config.translate.googleApiKey),
    azureTranslator: Boolean(config.translate.azureKey),
    azureSpeech: Boolean(config.tts.azureKey),
    serverSpeechRecognition: serverSttAvailable(),
  },
})));

app.post('/api/auth/register', authLimiter, wrap((req) => auth.register(req.body)));
app.post('/api/auth/verify', authLimiter, wrap((req) => auth.verify(req.body)));
app.post('/api/auth/resend', authLimiter, wrap((req) => auth.resend(req.body)));
app.post('/api/auth/login', authLimiter, wrap((req) => auth.login(req.body)));
app.get('/api/invites/:token', wrap((req) => chat.previewInvite(req.params.token)));

// ---------- Authenticated ----------
app.use('/api', requireAuth);

app.get('/api/me', wrap((req) => ({ user: publicUser(req.user) })));
app.patch('/api/me', wrap(async (req) => {
  const { name, language, voice } = req.body;
  if (language !== undefined && !isLanguage(language)) throw new HttpError(400, 'invalid_language');
  if (voice !== undefined && !['female', 'male'].includes(voice)) throw new HttpError(400, 'invalid_voice');
  const cleanName = name !== undefined ? String(name).trim().slice(0, 60) : undefined;
  if (cleanName === '') throw new HttpError(400, 'name_required');
  const { rows } = await query(
    'UPDATE users SET name = COALESCE($1, name), language = COALESCE($2, language), voice = COALESCE($3, voice) WHERE id = $4 RETURNING *',
    [cleanName ?? null, language ?? null, voice ?? null, req.user.id],
  );
  userChanged(rows[0]);
  return { user: publicUser(rows[0]) };
}));

app.get('/api/conversations', wrap(async (req) => {
  const list = await chat.listConversations(req.user);
  return list.map((c) => ({
    ...c,
    online: c.other ? isOnline(c.other.id) : undefined,
    activeCall: activeCallFor(c.id),
  }));
}));
app.get('/api/tts', wrap(async (req, res) => {
  const lang = String(req.query.lang || '');
  if (!isLanguage(lang)) throw new HttpError(400, 'invalid_language');
  const audio = await synthesize(req.query.text, lang, req.query.voice);
  if (!audio) throw new HttpError(503, 'tts_unavailable');
  res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=3600' }).send(audio);
  return undefined;
}));
app.get('/api/conversations/:id', wrap((req) => chat.getConversation(req.user, idParam(req.params.id))));
app.post('/api/conversations/direct', wrap(async (req) => {
  const id = await chat.startDirect(req.user, req.body.email);
  await notifyMembers(id);
  return { id };
}));
app.post('/api/conversations/group', wrap(async (req) => ({ id: await chat.createGroup(req.user, req.body.name) })));
app.post('/api/conversations/:id/leave', wrap(async (req) => {
  const id = idParam(req.params.id);
  await chat.leaveConversation(req.user, id);
  io.to(`user:${req.user.id}`).socketsLeave(`conv:${id}`);
  await notifyMembers(id);
  return { ok: true };
}));
app.post('/api/conversations/:id/read', wrap(async (req) => {
  await chat.markRead(req.user, idParam(req.params.id));
  return { ok: true };
}));
app.get('/api/conversations/:id/messages', wrap((req) =>
  chat.listMessages(req.user, idParam(req.params.id), req.query.before ? idParam(req.query.before) : null, req.query.limit)));
app.post('/api/conversations/:id/messages', wrap(async (req) => {
  const id = idParam(req.params.id);
  const payloads = await chat.sendMessage(req.user, id, req.body.text);
  deliver(payloads);
  return payloads.get(Number(req.user.id));
}));
app.get('/api/messages/:id/translation', wrap((req) => chat.translateMessageFor(req.user, idParam(req.params.id))));

app.post('/api/invites', wrap(async (req) => {
  const conversationId = req.body.conversationId ? idParam(req.body.conversationId) : null;
  const token = await chat.createInvite(req.user, conversationId);
  return { token, url: `${config.appUrl}/join/${token}` };
}));
app.post('/api/invites/:token/accept', wrap(async (req) => {
  const result = await chat.acceptInvite(req.user, req.params.token);
  io.to(`user:${req.user.id}`).socketsJoin(`conv:${result.conversationId}`);
  await notifyMembers(result.conversationId);
  return result;
}));

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found')));

// ---------- Frontend ----------
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
} else {
  app.get('/', (_req, res) => res.send('Voicely API ishlayapti. Frontend uchun: npm run build'));
}

// ---------- Errors ----------
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
  console.error(err);
  res.status(500).json({ error: 'server_error' });
});

// ---------- Realtime ----------
const server = http.createServer(app);
const io = new SocketServer(server, { cors: config.isProd ? undefined : { origin: true } });

const isOnline = (userId) => (io.sockets.adapter.rooms.get(`user:${userId}`)?.size || 0) > 0;
setupCalls(io);

function deliver(payloads) {
  for (const [userId, message] of payloads) io.to(`user:${userId}`).emit('message', message);
}

/** Tell every member to refresh their conversation list. */
async function notifyMembers(conversationId) {
  const ids = await chat.memberIds(conversationId).catch(() => []);
  for (const id of ids) {
    io.to(`user:${id}`).socketsJoin(`conv:${conversationId}`);
    io.to(`user:${id}`).emit('conversations:changed');
  }
}

io.use(async (socket, next) => {
  const user = await auth.userFromToken(socket.handshake.auth?.token);
  if (!user || !user.verified) return next(new Error('unauthorized'));
  socket.data.userId = Number(user.id);
  next();
});

io.on('connection', async (socket) => {
  const userId = socket.data.userId;
  socket.join(`user:${userId}`);
  const { rows } = await query('SELECT conversation_id FROM members WHERE user_id = $1', [userId]);
  for (const r of rows) socket.join(`conv:${r.conversation_id}`);

  // Always reload the user so a language change takes effect immediately.
  const currentUser = async () => (await query('SELECT * FROM users WHERE id = $1', [userId])).rows[0];

  socket.on('message:send', async ({ conversationId, text, clientId } = {}, ack) => {
    try {
      const payloads = await chat.sendMessage(await currentUser(), idParam(conversationId), text);
      deliver(payloads);
      for (const id of payloads.keys()) io.to(`user:${id}`).emit('conversations:changed');
      ack?.({ ok: true, message: payloads.get(userId), clientId });
    } catch (err) {
      ack?.({ ok: false, error: err instanceof HttpError ? err.code : 'server_error', clientId });
      if (!(err instanceof HttpError)) console.error(err);
    }
  });

  socket.on('typing', async ({ conversationId } = {}) => {
    try {
      const id = idParam(conversationId);
      if (!socket.rooms.has(`conv:${id}`)) return;
      const user = await currentUser();
      socket.to(`conv:${id}`).emit('typing', { conversationId: id, user: { id: userId, name: user.name } });
    } catch { /* ignore */ }
  });
});

// ---------- Start ----------
await migrate();
server.listen(config.port, () => {
  console.log(`Voicely ${config.port}-portda ishlayapti (${config.appUrl})`);
  if (!mailEnabled) console.log('[mail] SMTP sozlanmagan: yangi hisoblar email tasdiqlashsiz faollashadi.');
});

export { app, server };
