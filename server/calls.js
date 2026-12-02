import crypto from 'node:crypto';
import { query } from './db.js';
import * as chat from './chat.js';
import { HttpError } from './auth.js';

// Live calls are kept in memory (one server instance). Each phrase a speaker
// says is recognised to text in their browser, sent here, translated into every
// listener's language, and spoken to each listener in their own language.

const RING_TIMEOUT_MS = 45_000;
const MAX_PHRASE = 1000;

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
    for (const userId of call.participants.keys()) {
      if (callOfUser.get(userId) === call.id) callOfUser.delete(userId);
    }
    const ids = await chat.memberIds(call.conversationId).catch(() => []);
    for (const id of ids) io.to(`user:${id}`).emit('call:ended', { callId: call.id, reason });
    io.in(room(call)).socketsLeave(room(call));
  }

  async function leave(call, userId, reason = 'left') {
    if (!call || !call.participants.has(userId)) return;
    const p = call.participants.get(userId);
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

    /** A finished phrase: translate it for every participant and deliver it. */
    async 'call:phrase'(_socket, user, { callId, text }) {
      const call = getCall(callId, Number(user.id), { participant: true });
      const phrase = String(text || '').trim().slice(0, MAX_PHRASE);
      if (!phrase) return {};
      const payloads = await chat.sendMessage(user, call.conversationId, phrase, 'speech');
      for (const [userId, p] of call.participants) {
        const message = payloads.get(userId);
        if (!message) continue;
        io.sockets.sockets.get(p.socketId)?.emit('call:phrase', {
          ...message, callId: call.id, voice: user.voice || 'female', mine: userId === Number(user.id),
        });
      }
      return {};
    },
  };

  io.on('connection', (socket) => {
    const userId = socket.data.userId;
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
