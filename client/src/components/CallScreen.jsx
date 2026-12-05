import { useEffect, useRef, useState } from 'react';
import { t, langInfo, errorText } from '../i18n.js';
import { canRecognize, Listener, MicStreamer, SpeechQueue } from '../voice.js';
import { resolvePhrase } from '../translate.js';
import { canLiveVoice, VoiceLink } from '../rtc.js';
import { Avatar } from './GroupInfoModal.jsx';

// A phrase our recogniser heard mostly while the other side's voice was coming
// out of our loudspeaker is their voice, not ours: do not send it.
const ECHO_OVERLAP = 0.5;

export default function CallScreen({ call, user, socket, subscribe, onHangup, serverStt = false, iceServers = null, onSignals = null }) {
  const s = t(user.language);
  const [muted, setMuted] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [headphones, setHeadphones] = useState(false);
  const [liveVoice, setLiveVoice] = useState(canLiveVoice);
  const [liveState, setLiveState] = useState('off');
  const [notice, setNotice] = useState('');
  const link = useRef(null);
  const [micState, setMicState] = useState('off');
  const [myInterim, setMyInterim] = useState('');
  const [interims, setInterims] = useState({});
  const [lines, setLines] = useState([]);
  const [speakingId, setSpeakingId] = useState(null);
  // 'server': stream the mic to the server (Azure, every browser); 'browser': Chrome/Edge recognition.
  const [mode, setMode] = useState(serverStt ? 'server' : 'browser');
  const [error, setError] = useState(serverStt || canRecognize ? '' : s.needChrome);
  const [connectedAt, setConnectedAt] = useState(null);
  const [now, setNow] = useState(Date.now());
  const listener = useRef(null);
  const queue = useRef(null);
  const headphonesRef = useRef(headphones);
  const lastInterimSent = useRef(0);
  const interimShown = useRef(false);
  const listRef = useRef(null);

  const connected = call.participants.length >= 2 || Boolean(call.connectedAt);
  const others = call.participants.filter((p) => p.id !== user.id);

  useEffect(() => { headphonesRef.current = headphones; }, [headphones]);
  const connectedRef = useRef(false);
  const mutedRef = useRef(false);
  useEffect(() => { connectedRef.current = connected; mutedRef.current = muted; }, [connected, muted]);

  // The timer starts when the call is answered, measured on this device's own clock.
  useEffect(() => {
    if (connected && !connectedAt) setConnectedAt(Date.now());
  }, [connected, connectedAt]);

  // Microphone → (text) → server
  useEffect(() => {
    const onState = setMicState;
    const l = mode === 'server'
      ? new MicStreamer({
        onChunk: (chunk) => socket.emit('call:audio', { callId: call.callId, chunk }),
        onError: () => setError(s.micBlocked),
        onState,
      })
      : new Listener(user.language, {
        onInterim: (text) => {
          setMyInterim(text);
          const ts = Date.now();
          if (text && ts - lastInterimSent.current > 350) {
            lastInterimSent.current = ts;
            interimShown.current = true;
            socket.emit('call:interim', { callId: call.callId, text });
          } else if (!text && interimShown.current) {
            // Clear the caption on the other side too, or dropped noise stays there.
            interimShown.current = false;
            socket.emit('call:interim', { callId: call.callId, text: '' });
          }
        },
        onPhrase: (text, timing) => {
          setMyInterim('');
          const v = link.current;
          if (timing && v && !headphonesRef.current && v.activity.overlap(timing.startedAt, timing.endedAt) > ECHO_OVERLAP) {
            if (interimShown.current) { interimShown.current = false; socket.emit('call:interim', { callId: call.callId, text: '' }); }
            return;
          }
          interimShown.current = false;
          socket.emit('call:phrase', { callId: call.callId, text });
        },
        onError: (code) => {
          if (code === 'audio-capture' && link.current?.sending) {
            // This phone cannot share the microphone: keep the translation, stop sending the live voice.
            link.current.setSending(false);
            setNotice(s.micShared);
          } else if (code !== 'audio-capture') setError(s.micBlocked);
        },
        onState,
      });
    listener.current = l;
    const q = new SpeechQueue({
      onStart: () => { link.current?.setDucked(true); if (!headphonesRef.current) l.pause(); },
      onIdle: () => { link.current?.setDucked(false); l.resume(); setSpeakingId(null); },
    });
    queue.current = q;
    if (connectedRef.current && !mutedRef.current) l.start();
    return () => { l.destroy(); q.clear(); };
  }, [call.callId, user.language, socket, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Only listen once someone else is on the call, and not while muted.
  // These also re-run when the listener and queue are re-created (language change mid-call),
  // otherwise the new microphone listener would never start.
  useEffect(() => {
    const l = listener.current;
    if (!l) return;
    if (connected && !muted) l.start(); else l.stop();
  }, [connected, muted, call.callId, user.language]);

  // Live voice: the others' real voices, peer to peer, from the moment the call connects.
  useEffect(() => {
    if (!connected || !canLiveVoice) return undefined;
    const v = new VoiceLink({ socket, callId: call.callId, myId: user.id, iceServers, onState: setLiveState });
    link.current = v;
    const stop = onSignals ? onSignals(call.callId, (p) => v.handleSignal(p)) : () => {};
    return () => { stop(); v.destroy(); if (link.current === v) link.current = null; };
  }, [connected, call.callId, socket, user.id, iceServers, onSignals]);

  const peerKey = call.participants.map((p) => p.id).sort().join(',');
  useEffect(() => {
    link.current?.setPeers(call.participants.map((p) => p.id));
  }, [peerKey, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { link.current?.setMuted(muted); }, [muted, connected]);
  useEffect(() => { link.current?.setEnabled(liveVoice); }, [liveVoice, connected]);

  useEffect(() => { queue.current?.setEnabled(voiceOn); }, [voiceOn, call.callId, user.language]);
  useEffect(() => { if (headphones) listener.current?.resume(); }, [headphones, call.callId, user.language]);

  // Phrases from the others → speak them in my language
  useEffect(() => subscribe((type, payload) => {
    if (payload?.callId !== call.callId) return;
    if (type === 'call:stt-error') {
      if (canRecognize) setMode('browser'); else setError(s.micBlocked);
      return;
    }
    if (type === 'call:phrase') {
      if (!payload.mine) setInterims((m) => ({ ...m, [payload.sender.id]: '' }));
      if (payload.mine || !payload.translationFailed) {
        setLines((list) => [...list, payload]);
      } else {
        // The server could not translate: show the original while this browser tries.
        setLines((list) => [...list, { ...payload, text: payload.original, pendingTranslation: true }]);
      }
      resolvePhrase(payload).then(({ line, speak }) => {
        if (payload.translationFailed && !payload.mine) {
          setLines((list) => list.map((m) => (m.id === payload.id ? line : m)));
          if (!speak) setError(s.translationDown);
        }
        if (speak) {
          setSpeakingId(payload.sender.id);
          queue.current?.push(speak.text, speak.lang, payload.voice);
        }
      });
    } else if (type === 'call:interim') {
      setInterims((m) => ({ ...m, [payload.userId]: payload.text }));
    }
  }), [call.callId, subscribe, s]);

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
  const elapsed = connectedAt ? formatDuration(now - connectedAt) : null;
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
      {notice && !error && <div className="call-notice small" onClick={() => setNotice('')}>{notice}</div>}
      <div className="mic-state small">
        {muted ? s.micMuted : micState === 'listening' ? `🎙️ ${s.speakNow}` : micState === 'paused' ? `🔊 ${s.listeningPaused}` : ''}
        {connected && canLiveVoice && liveState === 'connected' && <span className="live-badge"> · 🟢 {s.liveVoiceConnected}</span>}
        {connected && canLiveVoice && liveState === 'failed' && <span className="live-badge"> · {s.liveVoiceFailed}</span>}
      </div>
      {connected && lines.length === 0 && <p className="muted small center tip">{s.tip}</p>}

      <div className="call-controls">
        <button className={`round-btn ${muted ? 'off' : ''}`} onClick={toggleMute} title={muted ? s.unmute : s.mute} aria-label={muted ? s.unmute : s.mute}>
          {muted ? '🔇' : '🎙️'}
        </button>
        <button className={`round-btn ${voiceOn ? '' : 'off'}`} onClick={() => setVoiceOn(!voiceOn)} title={voiceOn ? s.voiceOn : s.voiceOff} aria-label={voiceOn ? s.voiceOn : s.voiceOff}>
          {voiceOn ? '🔊' : '🔈'}
        </button>
        {canLiveVoice && (
          <button className={`round-btn ${liveVoice ? 'on' : 'off'}`} onClick={() => setLiveVoice(!liveVoice)} title={s.liveVoiceHint} aria-label={liveVoice ? s.liveVoiceOn : s.liveVoiceOff}>
            🗣️
          </button>
        )}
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
