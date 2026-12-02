import { useState } from 'react';
import { t } from '../i18n.js';
import { canSpeak, speakPhrase } from '../voice.js';

export default function MessageBubble({ message, mine, showSender, lang }) {
  const s = t(lang);
  const [showOriginal, setShowOriginal] = useState(false);
  const text = showOriginal ? message.original : message.text;
  // An untranslated message holds the original words: read them in their own language.
  const speakLang = showOriginal || message.translationFailed ? message.originalLang : message.lang;
  const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div className={`msg ${mine ? 'mine' : ''} ${message.pending ? 'pending' : ''} ${message.failed ? 'failed' : ''}`}>
      <div className="bubble">
        {showSender && message.sender && <div className="sender">{message.sender.name}</div>}
        <div className="text">{text}</div>
        <div className="meta">
          {message.translated && (
            <button className="link tiny" onClick={() => setShowOriginal(!showOriginal)}
              title={showOriginal ? s.showTranslation : s.showOriginal}>
              🌐 {showOriginal ? s.showTranslation : s.translatedFrom(message.originalLang)}
            </button>
          )}
          {canSpeak && !message.pending && (
            <button className="icon-btn tiny" onClick={() => speakPhrase(text, speakLang)} title={s.listen} aria-label={s.listen}>🔊</button>
          )}
          <span className="time">{message.failed ? '⚠️' : message.pending ? '…' : time}</span>
        </div>
      </div>
    </div>
  );
}
