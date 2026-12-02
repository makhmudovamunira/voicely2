import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { t, langInfo, errorText } from '../i18n.js';
import GroupInfoModal, { Avatar } from './GroupInfoModal.jsx';
import MessageBubble from './MessageBubble.jsx';

export default function ContactView({ conversationId, summary, user, onBack, onLeft, onCall, inCall }) {
  const s = t(user.language);
  const [conv, setConv] = useState(null);
  const [history, setHistory] = useState([]);
  const [showInfo, setShowInfo] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api(`/conversations/${conversationId}`).then(setConv).catch((err) => setError(errorText(user.language, err.code)));
    api(`/conversations/${conversationId}/messages?limit=30`).then(setHistory).catch(() => {});
    api(`/conversations/${conversationId}/read`, { method: 'POST' }).catch(() => {});
  }, [conversationId, user.language, inCall]);

  const leave = async () => {
    if (!window.confirm(s.leaveConfirm)) return;
    await api(`/conversations/${conversationId}/leave`, { method: 'POST' });
    onLeft();
  };

  const isGroup = conv?.type === 'group';
  const other = conv && !isGroup ? conv.members.find((m) => m.id !== user.id) : null;
  const active = summary?.activeCall;

  let status = '';
  if (active) status = `📞 ${s.inCall}`;
  else if (other) status = summary?.online ? `● ${s.online}` : s.offlineUser;
  else if (isGroup) status = `${conv.members.length} · ${[...new Set(conv.members.map((m) => langInfo(m.language).flag))].join(' ')}`;

  return (
    <div className="contact-view">
      <header className="chat-head">
        <button className="icon-btn back" onClick={onBack} aria-label={s.back}>←</button>
        <div className="flex1" />
        {conv && <button className="btn small" onClick={() => setShowInfo(true)}>{isGroup ? `＋ ${s.invite}` : 'ⓘ'}</button>}
      </header>

      <div className="contact-body">
        {error && <div className="error">{error}</div>}
        {conv && (
          <section className="contact-hero">
            <div className={`big-avatar ${summary?.online || active ? 'online' : ''}`}>
              <Avatar name={conv.name} group={isGroup} />
            </div>
            <h2>{conv.name}</h2>
            <div className={`muted ${summary?.online ? 'online-text' : ''}`}>{status}</div>
            <p className="call-hint">
              {other ? s.callHint(user.language, other.name, other.language) : s.groupHint}
            </p>
            <button className="call-btn" onClick={() => onCall(conversationId)} disabled={inCall}>
              📞 {active ? s.joinCall : s.call}
            </button>
          </section>
        )}

        <section className="history">
          <h4>{s.history}</h4>
          {history.length === 0 && <p className="muted small">{s.noHistory}</p>}
          {history.map((m) => (
            <MessageBubble key={m.id} message={m} mine={m.sender?.id === user.id} lang={user.language} showSender={isGroup && m.sender?.id !== user.id} />
          ))}
        </section>
      </div>

      {showInfo && conv && (
        <GroupInfoModal lang={user.language} conversation={conv} me={user} onClose={() => setShowInfo(false)} onLeave={leave} />
      )}
    </div>
  );
}
