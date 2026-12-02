import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { t, errorText, langInfo } from '../i18n.js';
import { AuthForm } from './AuthPage.jsx';

export default function JoinPage({ token, user, lang, onLangChange, onAuthed, onDone, rememberInvite }) {
  const s = t(lang);
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api(`/invites/${token}`).then(setInvite).catch((err) => setError(errorText(lang, err.code)));
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!user) rememberInvite();
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  const join = async () => {
    setBusy(true);
    setError('');
    try {
      const { conversationId } = await api(`/invites/${token}/accept`, { method: 'POST' });
      onDone(conversationId);
    } catch (err) {
      setError(errorText(lang, err.code));
      setBusy(false);
    }
  };

  return (
    <div className="join-page">
      <div className="brand"><span className="logo-mark" /> Voicely</div>
      <div className="card join-card">
        <h2>{s.joinTitle}</h2>
        {invite && (
          <p className="join-detail">
            {invite.type === 'group'
              ? s.joinGroup(invite.groupName, invite.memberCount)
              : s.joinDirect(invite.inviter.name)}
            <br />
            <span className="muted small">{langInfo(invite.inviter.language).flag} {invite.inviter.name}</span>
          </p>
        )}
        {error && <div className="error">{error}</div>}
        {user && invite && <button className="btn primary" onClick={join} disabled={busy}>{s.join}</button>}
        {(error || !invite) && <button className="btn" onClick={() => onDone(null)}>{s.back}</button>}
        {!user && invite && <p className="muted center">{s.joinLogin}</p>}
      </div>
      {!user && invite && <AuthForm lang={lang} onLangChange={onLangChange} onAuthed={onAuthed} compact />}
    </div>
  );
}
