import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { t, langInfo, errorText } from '../i18n.js';
import { canRecognize, startRecognition } from '../voice.js';
import { Avatar } from './GroupInfoModal.jsx';
import GroupInfoModal from './GroupInfoModal.jsx';
import MessageBubble from './MessageBubble.jsx';

export default function ChatView({ conversationId, user, socket, subscribe, onBack, onLeft }) {
  const s = t(user.language);
  const [conv, setConv] = useState(null);
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(null);
  const [listening, setListening] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);
  const stickToBottom = useRef(true);
  const stopRec = useRef(null);
  const lastTypingSent = useRef(0);
  const typingTimer = useRef(null);

  const markRead = useCallback(() => {
    api(`/conversations/${conversationId}/read`, { method: 'POST' }).catch(() => {});
  }, [conversationId]);

  useEffect(() => {
    api(`/conversations/${conversationId}`).then(setConv).catch((err) => setError(errorText(user.language, err.code)));
    api(`/conversations/${conversationId}/messages`).then((list) => {
      setMessages(list);
      setHasMore(list.length >= 50);
      stickToBottom.current = true;
    });
    markRead();
  }, [conversationId, user.language, markRead]);

  useEffect(() => subscribe((type, payload) => {
    if (type === 'conversations') {
      api(`/conversations/${conversationId}`).then(setConv).catch(() => {});
      return;
    }
    if (payload.conversationId !== conversationId) return;
    if (type === 'message') {
      setMessages((list) => (list.some((m) => m.id === payload.id) ? list : [...list, payload]));
      if (payload.sender?.id !== user.id) { setTyping(null); markRead(); }
    } else if (type === 'typing' && payload.user.id !== user.id) {
      setTyping(payload.user.name);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => setTyping(null), 3000);
    }
  }), [conversationId, subscribe, user.id, markRead]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, typing]);

  useEffect(() => () => { stopRec.current?.(); clearTimeout(typingTimer.current); }, []);

  const onScroll = () => {
    const el = listRef.current;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const loadMore = async () => {
    const el = listRef.current;
    const prevHeight = el.scrollHeight;
    const older = await api(`/conversations/${conversationId}/messages?before=${messages[0].id}`);
    setHasMore(older.length >= 50);
    stickToBottom.current = false;
    setMessages((list) => [...older, ...list]);
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - prevHeight; });
  };

  const send = (e) => {
    e?.preventDefault();
    const body = text.trim();
    if (!body) return;
    stopRec.current?.();
    setText('');
    const clientId = `tmp-${Date.now()}`;
    const temp = {
      id: clientId, conversationId, sender: { id: user.id, name: user.name }, original: body, originalLang: user.language,
      text: body, lang: user.language, translated: false, createdAt: new Date().toISOString(), pending: true,
    };
    stickToBottom.current = true;
    setMessages((list) => [...list, temp]);
    socket.timeout(15000).emit('message:send', { conversationId, text: body, clientId }, (err, res) => {
      setMessages((list) => {
        if (err || !res?.ok) return list.map((m) => (m.id === clientId ? { ...m, pending: false, failed: true } : m));
        const withoutTemp = list.filter((m) => m.id !== clientId);
        return withoutTemp.some((m) => m.id === res.message.id) ? withoutTemp : [...withoutTemp, res.message];
      });
    });
  };

  const onChange = (e) => {
    setText(e.target.value);
    const now = Date.now();
    if (now - lastTypingSent.current > 2000) {
      lastTypingSent.current = now;
      socket?.emit('typing', { conversationId });
    }
  };

  const toggleMic = () => {
    if (!canRecognize) { setError(s.voiceUnsupported); return; }
    if (listening) { stopRec.current?.(); return; }
    setError('');
    const prefix = text ? `${text} ` : '';
    setListening(true);
    stopRec.current = startRecognition(user.language, {
      onText: (spoken) => setText(prefix + spoken),
      onEnd: () => { setListening(false); stopRec.current = null; },
      onError: (code) => { if (code === 'not-allowed' || code === 'language-not-supported') setError(s.voiceUnsupported); },
    });
  };

  const leave = async () => {
    if (!window.confirm(s.leaveConfirm)) return;
    await api(`/conversations/${conversationId}/leave`, { method: 'POST' });
    onLeft();
  };

  const isGroup = conv?.type === 'group';
  const other = conv && !isGroup ? conv.members.find((m) => m.id !== user.id) : null;

  return (
    <div className="chat-view">
      <header className="chat-head">
        <button className="icon-btn back" onClick={onBack} aria-label={s.back}>←</button>
        {conv && (
          <button className="chat-title" onClick={() => setShowInfo(true)}>
            <Avatar name={conv.name} group={isGroup} />
            <div>
              <div className="name">{conv.name}</div>
              <div className="muted small">
                {typing ? s.typing(typing)
                  : isGroup ? `${conv.members.length} · ${[...new Set(conv.members.map((m) => langInfo(m.language).flag))].join(' ')}`
                  : other ? `${langInfo(other.language).flag} ${s.writesIn(other.language)}` : ''}
              </div>
            </div>
          </button>
        )}
        {isGroup && <button className="btn small" onClick={() => setShowInfo(true)}>＋ {s.invite}</button>}
      </header>

      <div className="messages" ref={listRef} onScroll={onScroll}>
        {hasMore && <button className="btn small load-more" onClick={loadMore}>{s.loadMore}</button>}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
          const mine = m.sender?.id === user.id;
          return (
            <div key={m.id}>
              {newDay && <div className="day-sep"><span>{dayLabel(m.createdAt, s)}</span></div>}
              <MessageBubble
                message={m}
                mine={mine}
                lang={user.language}
                showSender={isGroup && !mine && (newDay || prev?.sender?.id !== m.sender?.id)}
              />
            </div>
          );
        })}
      </div>

      {error && <div className="error inline" onClick={() => setError('')}>{error}</div>}
      <form className="composer" onSubmit={send}>
        <button type="button" className={`icon-btn mic ${listening ? 'live' : ''}`} onClick={toggleMic}
          title={listening ? s.listening : s.speak} aria-label={s.speak}>🎤</button>
        <textarea
          rows={1}
          value={text}
          placeholder={listening ? s.listening : s.typeMessage}
          onChange={onChange}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) send(e); }}
          maxLength={4000}
        />
        <button className="icon-btn send" disabled={!text.trim()} aria-label={s.send}>➤</button>
      </form>

      {showInfo && conv && (
        <GroupInfoModal lang={user.language} conversation={conv} me={user} onClose={() => setShowInfo(false)} onLeave={leave} />
      )}
    </div>
  );
}

function dayLabel(iso, s) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return s.today;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return s.yesterday;
  return d.toLocaleDateString();
}
