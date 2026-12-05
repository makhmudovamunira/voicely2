import { useCallback, useEffect, useRef, useState } from 'react';
import { api, connectSocket } from '../api.js';
import { t, langInfo, errorText } from '../i18n.js';
import { startRingtone, stopRingtone, unlockAudio, setServerVoice } from '../voice.js';
import { Avatar } from './GroupInfoModal.jsx';
import ContactView from './ContactView.jsx';
import NewChatModal from './NewChatModal.jsx';
import SettingsModal from './SettingsModal.jsx';
import IncomingCall from './IncomingCall.jsx';
import CallScreen from './CallScreen.jsx';

export default function ChatApp({ user, onUserChange, onLogout, initialConversation }) {
  const s = t(user.language);
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(initialConversation);
  const [filter, setFilter] = useState('');
  const [modal, setModal] = useState(null);
  const [connected, setConnected] = useState(true);
  const [call, setCall] = useState(null);
  const [incoming, setIncoming] = useState(null);
  const [toast, setToast] = useState('');
  const [serverStt, setServerStt] = useState(false);
  const [iceServers, setIceServers] = useState(null);
  // Live-voice signals can arrive before the call screen is ready (the caller
  // sends its offer the moment we accept): keep them until it is.
  const signalBuffer = useRef([]);
  const signalSink = useRef(null);
  const socketRef = useRef(null);
  const listeners = useRef(new Set());
  const callRef = useRef(null);
  const incomingRef = useRef(null);

  // The socket must survive a language change: reconnecting would drop a live call.
  const langRef = useRef(user.language);
  useEffect(() => { langRef.current = user.language; }, [user.language]);
  useEffect(() => { callRef.current = call; }, [call]);
  useEffect(() => { incomingRef.current = incoming; }, [incoming]);

  const showToast = useCallback((text) => {
    setToast(text);
    setTimeout(() => setToast(''), 4000);
  }, []);

  const loadConversations = useCallback(() => {
    api('/conversations').then(setConversations).catch(() => {});
  }, []);

  useEffect(() => {
    api('/config').then((c) => { setServerVoice(Boolean(c.serverVoice)); setServerStt(Boolean(c.serverStt)); setIceServers(c.iceServers || null); }).catch(() => {});
  }, []);

  useEffect(() => {
    loadConversations();
    const socket = connectSocket();
    socketRef.current = socket;
    const emit = (type, payload) => listeners.current.forEach((fn) => fn(type, payload));
    socket.on('connect', () => { setConnected(true); loadConversations(); });
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', (err) => { if (err.message === 'unauthorized') onLogout(); });
    socket.on('conversations:changed', loadConversations);

    socket.on('call:incoming', (invite) => {
      if (callRef.current) return; // already on a call
      setIncoming(invite);
      startRingtone();
      loadConversations();
    });
    socket.on('call:answered', ({ callId }) => {
      if (incomingRef.current?.callId === callId && callRef.current?.callId !== callId) {
        setIncoming(null);
        stopRingtone();
      }
    });
    socket.on('call:state', (state) => {
      if (callRef.current?.callId === state.callId) setCall(state);
    });
    socket.on('call:ended', ({ callId, reason }) => {
      if (incomingRef.current?.callId === callId) { setIncoming(null); stopRingtone(); }
      if (callRef.current?.callId === callId) {
        setCall(null);
        const ended = t(langRef.current).ended;
        showToast(ended[reason] || ended.hangup);
      }
      loadConversations();
    });
    socket.on('call:phrase', (p) => emit('call:phrase', p));
    socket.on('call:interim', (p) => emit('call:interim', p));
    socket.on('call:stt-error', (p) => emit('call:stt-error', p));
    socket.on('call:signal', (p) => {
      if (signalSink.current) signalSink.current(p);
      else signalBuffer.current = [...signalBuffer.current.slice(-100), p];
    });
    return () => { socket.disconnect(); stopRingtone(); };
  }, [loadConversations, onLogout, showToast]);

  useEffect(() => { loadConversations(); }, [user.language, loadConversations]);

  /**
   * The call screen's live voice takes the signals: first the ones that arrived
   * before it was ready, then each new one. Returns a function to stop.
   */
  const onSignals = useCallback((callId, fn) => {
    const early = signalBuffer.current.filter((p) => p.callId === callId);
    signalBuffer.current = [];
    const sink = (p) => { if (p.callId === callId) fn(p); };
    signalSink.current = sink;
    early.forEach(fn);
    return () => { if (signalSink.current === sink) signalSink.current = null; };
  }, []);

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  const startCall = (conversationId) => {
    unlockAudio();
    socketRef.current.timeout(10000).emit('call:start', { conversationId }, (err, res) => {
      if (err || !res?.ok) return showToast(errorText(user.language, res?.error || 'network'));
      setCall(res.call);
      loadConversations();
    });
  };

  const acceptCall = () => {
    const inv = incoming;
    unlockAudio();
    stopRingtone();
    setIncoming(null);
    socketRef.current.timeout(10000).emit('call:accept', { callId: inv.callId }, (err, res) => {
      if (err || !res?.ok) return showToast(errorText(user.language, res?.error || 'network'));
      setCall(res.call);
      setActiveId(inv.conversation.id);
    });
  };

  const declineCall = () => {
    socketRef.current.emit('call:decline', { callId: incoming.callId });
    stopRingtone();
    setIncoming(null);
  };

  const hangup = () => {
    if (call) socketRef.current.emit('call:leave', { callId: call.callId });
    setCall(null);
    loadConversations();
  };

  const openConversation = (id) => {
    setActiveId(id);
    setConversations((list) => list.map((c) => (c.id === id ? { ...c, unread: 0 } : c)));
  };

  const filtered = conversations.filter((c) => c.name?.toLowerCase().includes(filter.toLowerCase()));
  const activeSummary = conversations.find((c) => c.id === activeId);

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
            <li key={c.id} className="conv-row">
              <button className={`conv ${c.id === activeId ? 'active' : ''}`} onClick={() => openConversation(c.id)}>
                <span className="avatar-wrap">
                  <Avatar name={c.name} group={c.type === 'group'} />
                  {c.online && <span className="dot" />}
                </span>
                <div className="conv-body">
                  <div className="conv-top">
                    <span className="conv-name">
                      {c.name}
                      {c.other && <span className="flag small">{langInfo(c.other.language).flag}</span>}
                      {c.type === 'group' && <span className="muted small"> · {c.memberCount}</span>}
                    </span>
                  </div>
                  <div className="conv-bottom">
                    <span className={`conv-last ${c.activeCall ? 'live' : ''}`}>
                      {c.activeCall ? `📞 ${s.inCall}` : c.type === 'direct' ? (c.online ? s.online : s.offlineUser) : s.group}
                    </span>
                  </div>
                </div>
              </button>
              <button className="quick-call" onClick={() => startCall(c.id)} disabled={Boolean(call)} title={c.activeCall ? s.joinCall : s.call} aria-label={s.call}>📞</button>
            </li>
          ))}
        </ul>
      </aside>

      <main className="main">
        {activeId ? (
          <ContactView
            key={`${activeId}:${user.language}`}
            conversationId={activeId}
            summary={activeSummary}
            user={user}
            inCall={Boolean(call)}
            onCall={startCall}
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

      {call && <CallScreen call={call} user={user} serverStt={serverStt} iceServers={iceServers} socket={socketRef.current} subscribe={subscribe} onSignals={onSignals} onHangup={hangup} />}
      {incoming && !call && <IncomingCall invite={incoming} lang={user.language} onAccept={acceptCall} onDecline={declineCall} />}
      {toast && <div className="toast">{toast}</div>}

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
