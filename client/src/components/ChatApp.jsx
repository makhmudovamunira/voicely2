import { useCallback, useEffect, useRef, useState } from 'react';
import { api, connectSocket } from '../api.js';
import { t, langInfo } from '../i18n.js';
import { Avatar } from './GroupInfoModal.jsx';
import ChatView from './ChatView.jsx';
import NewChatModal from './NewChatModal.jsx';
import SettingsModal from './SettingsModal.jsx';

export default function ChatApp({ user, onUserChange, onLogout, initialConversation }) {
  const s = t(user.language);
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(initialConversation);
  const [filter, setFilter] = useState('');
  const [modal, setModal] = useState(null);
  const [connected, setConnected] = useState(true);
  const socketRef = useRef(null);
  const listeners = useRef(new Set());

  const loadConversations = useCallback(() => {
    api('/conversations').then(setConversations).catch(() => {});
  }, []);

  useEffect(() => {
    loadConversations();
    const socket = connectSocket();
    socketRef.current = socket;
    socket.on('connect', () => { setConnected(true); loadConversations(); });
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', (err) => { if (err.message === 'unauthorized') onLogout(); });
    socket.on('conversations:changed', () => { loadConversations(); listeners.current.forEach((fn) => fn('conversations', null)); });
    socket.on('message', (m) => listeners.current.forEach((fn) => fn('message', m)));
    socket.on('typing', (e) => listeners.current.forEach((fn) => fn('typing', e)));
    return () => socket.disconnect();
  }, [loadConversations, onLogout]);

  // A language change re-translates the list.
  useEffect(() => { loadConversations(); }, [user.language, loadConversations]);

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  const openConversation = (id) => {
    setActiveId(id);
    setConversations((list) => list.map((c) => (c.id === id ? { ...c, unread: 0 } : c)));
  };

  const filtered = conversations.filter((c) => c.name?.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className={`chat-app ${activeId ? 'has-active' : ''}`}>
      <aside className="sidebar">
        <header className="sidebar-head">
          <div className="brand"><span className="logo-mark" /> Voicely</div>
          <button className="me-btn" onClick={() => setModal('settings')} title={s.settings}>
            <span className="flag">{langInfo(user.language).flag}</span>
            <Avatar name={user.name} />
          </button>
        </header>
        <div className="sidebar-tools">
          <input className="search" placeholder={s.search} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button className="btn primary new-chat" onClick={() => setModal('new')}>＋ {s.newChat}</button>
        </div>
        {!connected && <div className="offline">{s.offline}</div>}
        <ul className="conv-list">
          {filtered.length === 0 && <li className="empty muted">{s.noChats}</li>}
          {filtered.map((c) => (
            <li key={c.id}>
              <button className={`conv ${c.id === activeId ? 'active' : ''}`} onClick={() => openConversation(c.id)}>
                <Avatar name={c.name} group={c.type === 'group'} />
                <div className="conv-body">
                  <div className="conv-top">
                    <span className="conv-name">
                      {c.name}
                      {c.other && <span className="flag small">{langInfo(c.other.language).flag}</span>}
                      {c.type === 'group' && <span className="muted small"> · {c.memberCount}</span>}
                    </span>
                    {c.lastMessage && <span className="conv-time">{shortTime(c.lastMessage.createdAt, s)}</span>}
                  </div>
                  <div className="conv-bottom">
                    <span className="conv-last">
                      {c.lastMessage ? `${c.lastMessage.senderId === user.id ? `${s.you}: ` : ''}${c.lastMessage.text}` : ''}
                    </span>
                    {c.unread > 0 && c.id !== activeId && <span className="badge">{c.unread}</span>}
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <main className="main">
        {activeId ? (
          <ChatView
            key={`${activeId}:${user.language}`}
            conversationId={activeId}
            user={user}
            socket={socketRef.current}
            subscribe={subscribe}
            onBack={() => setActiveId(null)}
            onLeft={() => { setActiveId(null); loadConversations(); }}
          />
        ) : (
          <div className="placeholder">
            <span className="logo-mark big" />
            <p>{s.selectChat}</p>
          </div>
        )}
      </main>

      {modal === 'new' && (
        <NewChatModal
          lang={user.language}
          onClose={() => setModal(null)}
          onCreated={(id) => { setModal(null); loadConversations(); openConversation(id); }}
        />
      )}
      {modal === 'settings' && (
        <SettingsModal user={user} onClose={() => setModal(null)} onSaved={onUserChange} onLogout={onLogout} />
      )}
    </div>
  );
}

function shortTime(iso, s) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return s.yesterday;
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
}
