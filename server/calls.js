import crypto from 'node:crypto';
import { query } from './db.js';
import * as chat from './chat.js';
import { HttpError } from './auth.js';
import { synthesize, ttsAvailable } from './tts.js';
import { createRecognizer, serverSttAvailable } from './stt.js';
import { cleanPhrase, makeDeduper } from './phrase-filter.js';

// Live calls are kept in memory (one server instance). Each phrase a speaker
// says is recognised to text in their browser, sent here, translated into every
// listener's language, and spoken to each listener in their own language.

const RING_TIMEOUT_MS = 45_000;
const MAX_PHRASE = 1000;
const TTS_WAIT_MS = 5000;
const isDuplicate = makeDeduper();

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);
}

function closeRecognizer(p) {
  if (p?.recognizer) { p.recognizer.close(); p.recognizer = null; }
}

const calls = new Map(); // callId -> call
const activeByConversation = new Map(); // conversationId -> callId
const callOfUser = new Map(); // userId -> callId

async function loadUser(id) {
  return (await query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
}

export function activeCallFor(conversationId) {
  const id = activeByConversation.get(Number(conversationId));
  const call = id && calls.get(id);
  return call ? { id: call.id, participants: call.participants.size } : null;
}

let onUserChanged = () => {};

/** A participant changed their language or voice: update the live call so everyone sees it. */
export function userChanged(user) {
  onUserChanged(user);
}

export function setupCalls(io) {
  const room = (call) => `call:${call.id}`;

  function stateOf(call) {
    return {
      callId: call.id,
      conversationId: call.conversationId,
      type: call.type,
      name: call.name,
      startedAt: call.startedAt,
      connectedAt: call.connectedAt,
      participants: [...call.participants.values()].map((p) => ({
        id: p.user.id, name: p.user.name, language: p.user.language, voice: p.user.voice, muted: p.muted,
      })),
    };
  }

  const broadcastState = (call) => io.to(room(call)).emit('call:state', stateOf(call));

  onUserChanged = (user) => {
    const call = calls.get(callOfUser.get(Number(user.id)));
    const p = call?.participants.get(Number(user.id));
    if (!p) return;
    Object.assign(p.user, { name: user.name, language: user.language, voice: user.voice });
    broadcastState(call);
  };

  async function endCall(call, reason) {
    if (!calls.has(call.id)) return;
    clearTimeout(call.ringTimer);
    calls.delete(call.id);
    activeByConversation.delete(call.conversationId);
    for (const [userId, p] of call.participants) {
      closeRecognizer(p);
      if (callOfUser.get(userId) === call.id) callOfUser.delete(userId);
    }
    const ids = await chat.memberIds(call.conversationId).catch(() => []);
    for (const id of ids) io.to(`user:${id}`).emit('call:ended', { callId: call.id, reason });
    io.in(room(call)).socketsLeave(room(call));
  }

  async function leave(call, userId, reason = 'left') {
    if (!call || !call.participants.has(userId)) return;
    const p = call.participants.get(userId);
    closeRecognizer(p);
    call.participants.delete(userId);
    if (callOfUser.get(userId) === call.id) callOfUser.delete(userId);
    io.sockets.sockets.get(p.socketId)?.leave(room(call));
    const remaining = call.participants.size;
    // A one-to-one call ends when either side hangs up; a group call when the last person leaves
    // (or when only one person is left after others had joined).
    if (call.type === 'direct' || remaining === 0 || (remaining === 1 && call.connectedAt)) {
      await endCall(call, reason);
    } else {
      broadcastState(call);
    }
  }

  async function join(call, user, socket) {
    const current = callOfUser.get(user.id);
    if (current && current !== call.id) await leave(calls.get(current), user.id);
    const existing = call.participants.get(user.id);
    if (existing && existing.socketId !== socket.id) io.sockets.sockets.get(existing.socketId)?.leave(room(call));
    call.participants.set(user.id, { user: { id: Number(user.id), name: user.name, language: user.language, voice: user.voice }, socketId: socket.id, muted: false });
    callOfUser.set(user.id, call.id);
    socket.join(room(call));
    if (call.participants.size >= 2 && !call.connectedAt) {
      call.connectedAt = new Date().toISOString();
      clearTimeout(call.ringTimer);
    }
    // Stop the ringing on the user's other devices.
    io.to(`user:${user.id}`).emit('call:answered', { callId: call.id });
    broadcastState(call);
  }

  function getCall(callId, userId, { participant = false } = {}) {
    const call = calls.get(String(callId));
    if (!call) throw new HttpError(404, 'call_not_found');
    if (participant && !call.participants.has(userId)) throw new HttpError(403, 'not_in_call');
    return call;
  }

  const handlers = {
    async 'call:start'(socket, user, { conversationId }) {
      const convId = Number(conversationId);
      const conv = await chat.getConversation(user, convId); // also checks membership
      const existingId = activeByConversation.get(convId);
      if (existingId && calls.has(existingId)) {
        const call = calls.get(existingId);
        await join(call, user, socket);
        return { call: stateOf(call) };
      }
      const others = conv.members.filter((m) => m.id !== Number(user.id));
      const online = others.filter((m) => (io.sockets.adapter.rooms.get(`user:${m.id}`)?.size || 0) > 0);
      if (online.length === 0) throw new HttpError(409, 'nobody_online');

      const call = {
        id: crypto.randomUUID(),
        conversationId: convId,
        type: conv.type,
        name: conv.type === 'group' ? conv.name : null,
        startedBy: Number(user.id),
        startedAt: new Date().toISOString(),
        connectedAt: null,
        participants: new Map(),
      };
      calls.set(call.id, call);
      activeByConversation.set(convId, call.id);
      await join(call, user, socket);
      call.ringTimer = setTimeout(() => {
        if (!call.connectedAt) endCall(call, 'no_answer');
      }, RING_TIMEOUT_MS);

      const invite = {
        callId: call.id,
        conversation: { id: convId, type: conv.type, name: conv.type === 'group' ? conv.name : user.name },
        from: { id: Number(user.id), name: user.name, language: user.language },
      };
      for (const m of others) io.to(`user:${m.id}`).emit('call:incoming', invite);
      return { call: stateOf(call) };
    },

    async 'call:accept'(socket, user, { callId }) {
      const call = getCall(callId, user.id);
      await chat.assertMember(call.conversationId, user.id);
      await join(call, user, socket);
      return { call: stateOf(call) };
    },

    async 'call:decline'(_socket, user, { callId }) {
      const call = getCall(callId, user.id);
      await chat.assertMember(call.conversationId, user.id);
      if (call.type === 'direct' && !call.connectedAt) await endCall(call, 'declined');
      return {};
    },

    async 'call:leave'(_socket, user, { callId }) {
      const call = calls.get(String(callId));
      if (call) await leave(call, Number(user.id), 'hangup');
      return {};
    },

    async 'call:mute'(_socket, user, { callId, muted }) {
      const call = getCall(callId, Number(user.id), { participant: true });
      call.participants.get(Number(user.id)).muted = Boolean(muted);
      broadcastState(call);
      return {};
    },

    /** Live (not yet final) words, shown to the others as a "speaking…" caption. */
    async 'call:interim'(socket, user, { callId, text }) {
      const call = getCall(callId, Number(user.id), { participant: true });
      socket.to(room(call)).emit('call:interim', {
        callId: call.id, userId: Number(user.id), text: String(text || '').slice(0, 300),
      });
      return {};
    },

    /**
     * WebRTC signalling for the live voice (offer/answer/ICE), passed between two
     * participants of the same call. The audio itself goes peer to peer.
     */
    async 'call:signal'(_socket, user, { callId, to, data }) {
      const call = getCall(callId, Number(user.id), { participant: true });
      const target = call.participants.get(Number(to));
      if (!target || Number(to) === Number(user.id)) throw new HttpError(404, 'not_in_call');
      if (!data || typeof data !== 'object' || JSON.stringify(data).length > 20_000) throw new HttpError(400, 'invalid_signal');
      io.sockets.sockets.get(target.socketId)?.emit('call:signal', { callId: call.id, from: Number(user.id), data });
      return {};
    },

    /** A finished phrase recognised in the browser: translate it for every participant and deliver it. */
    async 'call:phrase'(_socket, user, { callId, text }) {
      const call = getCall(callId, Number(user.id), { participant: true });
      await deliverPhrase(call, user, text);
      return {};
    },
  };

  /**
   * The "agent": a finished phrase is translated into every listener's language,
   * turned into speech on the server, and sent to each listener as text + audio
   * in one message, so their phone can play it at once.
   */
  async function deliverPhrase(call, user, rawText) {
    const phrase = cleanPhrase(String(rawText || '').slice(0, MAX_PHRASE), user.language);
    if (!phrase || isDuplicate(user.id, phrase)) {
      // Nothing will be delivered: clear the "speaking…" caption the others may still show,
      // otherwise the dropped noise stays on their screen as stray words.
      const p = call.participants.get(Number(user.id));
      const s = p && io.sockets.sockets.get(p.socketId);
      if (s) s.to(room(call)).emit('call:interim', { callId: call.id, userId: Number(user.id), text: '' });
      return;
    }
    const payloads = await chat.sendMessage(user, call.conversationId, phrase, 'speech');
    const voice = user.voice || 'female';
    const audioByLang = new Map();
    if (ttsAvailable()) {
      const langs = new Set();
      for (const [userId] of call.participants) {
        const m = payloads.get(userId);
        if (m && userId !== Number(user.id) && !m.translationFailed) langs.add(m.lang);
      }
      await Promise.all([...langs].map(async (lang) => {
        const sample = [...payloads.values()].find((m) => m.lang === lang);
        audioByLang.set(lang, await withTimeout(synthesize(sample.text, lang, voice).catch(() => null), TTS_WAIT_MS));
      }));
    }
    for (const [userId, p] of call.participants) {
      const message = payloads.get(userId);
      if (!message) continue;
      const mine = userId === Number(user.id);
      io.sockets.sockets.get(p.socketId)?.emit('call:phrase', {
        ...message, callId: call.id, voice, mine, audio: mine ? undefined : audioByLang.get(message.lang) || undefined,
      });
    }
  }

  /** Raw microphone audio for server-side recognition (Azure). */
  function onAudio(socket, { callId, chunk } = {}) {
    if (!serverSttAvailable() || !chunk) return;
    if (process.env.DEBUG_AUDIO) console.log('[audio] chunk', socket.data.userId, chunk.length ?? chunk.byteLength);
    const userId = socket.data.userId;
    const call = calls.get(String(callId));
    const p = call?.participants.get(userId);
    if (!p || p.socketId !== socket.id || p.muted || (p.sttFailedUntil || 0) > Date.now()) return;
    if (p.recognizer && p.recognizer.lang !== p.user.language) closeRecognizer(p);
    if (!p.recognizer) {
      const speaker = p.user;
      p.recognizer = createRecognizer(speaker.language, {
        onInterim: (text) => socket.to(room(call)).emit('call:interim', { callId: call.id, userId, text: text.slice(0, 300) }),
        onPhrase: (text) => {
          socket.to(room(call)).emit('call:interim', { callId: call.id, userId, text: '' });
          deliverPhrase(call, { ...speaker, id: userId }, text).catch((err) => console.error('[calls] phrase', err));
        },
        onError: (msg) => {
          console.warn('[stt]', msg);
          socket.emit('call:stt-error', { callId: call.id });
          p.sttFailedUntil = Date.now() + 60_000;
          closeRecognizer(p);
        },
      });
    }
    p.recognizer.write(chunk);
  }

  io.on('connection', (socket) => {
    const userId = socket.data.userId;
    socket.on('call:audio', (payload) => { try { onAudio(socket, payload); } catch (err) { console.error('[calls] audio', err); } });
    for (const [event, handler] of Object.entries(handlers)) {
      socket.on(event, async (payload = {}, ack) => {
        try {
          const user = await loadUser(userId);
          user.id = Number(user.id);
          const result = await handler(socket, user, payload || {});
          if (typeof ack === 'function') ack({ ok: true, ...result });
        } catch (err) {
          if (!(err instanceof HttpError)) console.error(`[calls] ${event}`, err);
          if (typeof ack === 'function') ack({ ok: false, error: err instanceof HttpError ? err.code : 'server_error' });
        }
      });
    }

    socket.on('disconnect', () => {
      const callId = callOfUser.get(userId);
      const call = callId && calls.get(callId);
      if (call && call.participants.get(userId)?.socketId === socket.id) leave(call, userId, 'disconnected');
    });
  });
}
