import { useState } from 'react';
import { api } from '../api.js';
import { t, errorText } from '../i18n.js';
import Modal from './Modal.jsx';
import InviteLink from './InviteLink.jsx';

export default function NewChatModal({ lang, onClose, onCreated }) {
  const s = t(lang);
  const [tab, setTab] = useState('direct');
  const [email, setEmail] = useState('');
  const [groupName, setGroupName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(lang, err.code));
    } finally {
      setBusy(false);
    }
  };

  const startDirect = (e) => {
    e.preventDefault();
    run(async () => onCreated((await api('/conversations/direct', { method: 'POST', body: { email } })).id));
  };

  const createGroup = (e) => {
    e.preventDefault();
    run(async () => onCreated((await api('/conversations/group', { method: 'POST', body: { name: groupName } })).id, true));
  };

  return (
    <Modal title={s.newChat} onClose={onClose}>
      <div className="tabs">
        <button className={tab === 'direct' ? 'active' : ''} onClick={() => { setTab('direct'); setError(''); }}>👤 {s.direct}</button>
        <button className={tab === 'group' ? 'active' : ''} onClick={() => { setTab('group'); setError(''); }}>👥 {s.group}</button>
      </div>
      {tab === 'direct' ? (
        <>
          <form className="stack" onSubmit={startDirect}>
            <label>
              {s.byEmail}
              <input type="email" placeholder={s.friendEmail} value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            </label>
            {error && <div className="error">{error}</div>}
            <button className="btn primary" disabled={busy}>{s.start}</button>
          </form>
          <div className="divider" />
          <p className="muted small">{s.personalInvite}</p>
          <InviteLink lang={lang} />
        </>
      ) : (
        <form className="stack" onSubmit={createGroup}>
          <label>
            {s.groupName}
            <input value={groupName} onChange={(e) => setGroupName(e.target.value)} required maxLength={80} autoFocus />
          </label>
          {error && <div className="error">{error}</div>}
          <button className="btn primary" disabled={busy}>{s.create}</button>
        </form>
      )}
    </Modal>
  );
}
