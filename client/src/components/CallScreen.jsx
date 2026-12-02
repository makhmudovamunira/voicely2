import { useEffect, useRef, useState } from 'react';
import { t, langInfo, errorText } from '../i18n.js';
import { canRecognize, Listener, SpeechQueue } from '../voice.js';
import { translateInBrowser } from '../translate.js';
import { Avatar } from './GroupInfoModal.jsx';

export default function CallScreen({ call, user, socket, subscribe, onHangup }) {
  const s = t(user.language);
  const [muted, setMuted] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [headphones, setHeadphones] = useState(false);
  const [micState, setMicState] = useState('off');
  const [myInterim, setMyInterim] = useState('');
  const [interims, setInterims] = useState({});
  const [lines, setLines] = useState([]);
  const [speakingId, setSpeakingId] = useState(null);
  const [error, setError] = useState(canRecognize ? '' : s.needChrome);
  const [now, setNow] = useState(Date.now());
  const listener = useRef(null);
  const queue = useRef(null);
  const headphonesRef = useRef(headphones);
  const lastInterimSent = useRef(0);
  const listRef = useRef(null);

  const connected = call.participants.length >= 2 || Boolean(call.connectedAt);
  const others = call.participants.filter((p) => p.id !== user.id);

  useEffect(() => { headphonesRef.current = headphones; }, [headphones]);

  // Microphone → text → server
  useEffect(() => {
    const l = new Listener(user.language, {
      onInterim: (text) => {
        setMyInterim(text);
        const ts = Date.now();
        if (text && ts - lastInterimSent.current > 350) {
          lastInterimSent.current = ts;
          socket.emit('call:interim', { callId: call.callId, text });
        }
      },
      onPhrase: (text) => {
        setMyInterim('');
        socket.emit('call:phrase', { callId: call.callId, text });
      },
      onError: () => setError(s.micBlocked),
      onState: setMicState,
    });
    listener.current = l;
    const q = new SpeechQueue({
      onStart: () => { if (!headphonesRef.current) l.pause(); },
      onIdle: () => { l.resume(); setSpeakingId(null); },
    });
    queue.current = q;
    return () => { l.destroy(); q.clear(); };
  }, [call.callId, user.language, socket]); // eslint-disable-line react-hooks/exhaustive-deps

  // Only listen once someone else is on the call, and not while muted.
  useEffect(() => {
    const l = listener.current;
    if (!l) return;
    if (connected && !muted) l.start(); else l.stop();
  }, [connected, muted]);

  useEffect(() => { queue.current?.setEnabled(voiceOn); }, [voiceOn]);
  useEffect(() => { if (headphones) listener.current?.resume(); }, [headphones]);

  // Phrases from the others → speak them in my language
  useEffect(() => subscribe((type, payload) => {
    if (payload?.callId !== call.callId) return;
    if (type === 'call:phrase') {
      if (payload.mine || !payload.translationFailed) {
        setLines((list) => [...list, payload]);
        if (!payload.mine) {
          setInterims((m) => ({ ...m, [payload.sender.id]: '' }));
          setSpeakingId(payload.sender.id);
          queue.current?.push(payload.text, payload.lang, payload.voice);
        }
        return;
      }
      // The server could not translate: translate here, and never speak the
      // untranslated words with a voice of the wrong language.
      setInterims((m) => ({ ...m, [payload.sender.id]: '' }));
      const pending = { ...payload, text: payload.original, pendingTranslation: true };
      setLines((list) => [...list, pending]);
      translateInBrowser(payload.original, payload.lang, payload.originalLang).then((translated) => {
        const done = translated
          ? { ...payload, text: translated, translated: true, translationFailed: false }
          : { ...payload, text: payload.original, failedTranslation: true };
        setLines((list) => list.map((m) => (m.id === payload.id ? done : m)));
        if (translated) {
          setSpeakingId(payload.sender.id);
          queue.current?.push(translated, payload.lang, payload.voice);
        } else {
          setError(s.translationDown);
        }
      });
    } else if (type === 'call:interim') {
      setInterims((m) => ({ ...m, [payload.userId]: payload.text }));
    }
  }), [call.callId, subscribe]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, interims, myInterim]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    socket.emit('call:mute', { callId: call.callId, muted: next });
  };

  const title = call.type === 'group' ? call.name : others[0]?.name || call.name || '';
  const elapsed = call.connectedAt ? formatDuration(now - new Date(call.connectedAt).getTime()) : null;
  const liveOthers = Object.entries(interims).filter(([, text]) => text);

  return (
    <div className="call-screen">
      <header className="call-top">
        <div className="call-title">{title}</div>
        <div className="call-status">{connected ? elapsed || '00:00' : s.calling}</div>
      </header>

      <div className="call-people">
        {call.participants.map((p) => {
          const active = p.id === user.id ? Boolean(myInterim) : Boolean(interims[p.id]) || speakingId === p.id;
          return (
            <div key={p.id} className={`person ${active ? 'speaking' : ''}`}>
              <div className="person-avatar"><Avatar name={p.name} /></div>
              <div className="person-name">{p.id === user.id ? s.you : p.name} {p.muted ? '🔇' : ''}</div>
              <div className="person-lang">{langInfo(p.language).flag} {langInfo(p.language).name}</div>
            </div>
          );
        })}
        {!connected && <div className="person waiting"><div className="dots"><span /><span /><span /></div></div>}
      </div>

      {connected && others[0] && call.type === 'direct' && (
        <p className="call-hint">{s.callHint(user.language, others[0].name, others[0].language)}</p>
      )}
      {connected && call.type === 'group' && <p className="call-hint">{s.groupHint}</p>}

      <div className="call-transcript" ref={listRef}>
        {lines.length === 0 && !myInterim && liveOthers.length === 0 && (
          <p className="muted center small">{connected ? s.noTranscript : ''}</p>
        )}
        {lines.map((m) => (
          <div key={m.id} className={`line ${m.mine ? 'mine' : ''} ${m.pendingTranslation ? 'live' : ''} ${m.failedTranslation ? 'failed' : ''}`}>
            {!m.mine && <div className="who">{m.sender.name}</div>}
            <div className="said">{m.text}</div>
            {m.translated && <div className="orig">{langInfo(m.originalLang).flag} {m.original}</div>}
            {m.failedTranslation && <div className="orig">⚠️ {s.notTranslated}</div>}
          </div>
        ))}
        {liveOthers.map(([id, text]) => (
          <div key={`i${id}`} className="line live">
            <div className="who">{call.participants.find((p) => String(p.id) === id)?.name}</div>
            <div className="said">{text}…</div>
          </div>
        ))}
        {myInterim && <div className="line mine live"><div className="said">{myInterim}…</div></div>}
      </div>

      {error && <div className="call-error" onClick={() => setError('')}>{error}</div>}
      <div className="mic-state small">
        {muted ? s.micMuted : micState === 'listening' ? `🎙️ ${s.speakNow}` : micState === 'paused' ? `🔊 ${s.listeningPaused}` : ''}
      </div>
      {connected && lines.length === 0 && <p className="muted small center tip">{s.tip}</p>}

      <div className="call-controls">
        <button className={`round-btn ${muted ? 'off' : ''}`} onClick={toggleMute} title={muted ? s.unmute : s.mute} aria-label={muted ? s.unmute : s.mute}>
          {muted ? '🔇' : '🎙️'}
        </button>
        <button className={`round-btn ${voiceOn ? '' : 'off'}`} onClick={() => setVoiceOn(!voiceOn)} title={voiceOn ? s.voiceOn : s.voiceOff} aria-label={voiceOn ? s.voiceOn : s.voiceOff}>
          {voiceOn ? '🔊' : '🔈'}
        </button>
        <button className={`round-btn ${headphones ? 'on' : ''}`} onClick={() => setHeadphones(!headphones)} title={s.headphonesHint} aria-label={s.headphones}>
          🎧
        </button>
        <button className="round-btn hangup" onClick={onHangup} title={s.hangup} aria-label={s.hangup}>📞</button>
      </div>
    </div>
  );
}

export function callErrorText(lang, code) {
  return errorText(lang, code);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const sec = String(total % 60).padStart(2, '0');
  return `${m}:${sec}`;
}
