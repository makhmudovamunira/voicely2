import { useState } from 'react';
import { api } from '../api.js';
import { t, errorText } from '../i18n.js';

export default function InviteLink({ lang, conversationId = null }) {
  const s = t(lang);
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const create = async () => {
    setError('');
    try {
      const data = await api('/invites', { method: 'POST', body: { conversationId } });
      setUrl(data.url.startsWith('http') ? data.url : window.location.origin + data.url);
    } catch (err) {
      setError(errorText(lang, err.code));
    }
  };

  const copy = async () => {
    await navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const share = () => navigator.share?.({ title: 'Voicely', url }).catch(() => {});

  if (!url) {
    return (
      <>
        <button className="btn" onClick={create}>🔗 {s.createLink}</button>
        {error && <div className="error">{error}</div>}
      </>
    );
  }
  return (
    <div className="invite-link">
      <input readOnly value={url} onFocus={(e) => e.target.select()} />
      <div className="row">
        <button className="btn primary" onClick={copy}>{copied ? s.copied : s.copy}</button>
        {navigator.share && <button className="btn" onClick={share}>{s.share}</button>}
      </div>
      <p className="muted small">{s.linkValid}</p>
    </div>
  );
}
