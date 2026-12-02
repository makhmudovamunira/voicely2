import { useState } from 'react';
import { api } from '../api.js';
import { t, errorText } from '../i18n.js';
import Modal from './Modal.jsx';
import LangSelect from './LangSelect.jsx';

export default function SettingsModal({ user, onClose, onSaved, onLogout }) {
  const [name, setName] = useState(user.name);
  const [language, setLanguage] = useState(user.language);
  const [voice, setVoice] = useState(user.voice || 'female');
  const [error, setError] = useState('');
  const s = t(language);

  const save = async (e) => {
    e.preventDefault();
    try {
      const data = await api('/me', { method: 'PATCH', body: { name, language, voice } });
      onSaved(data.user);
      onClose();
    } catch (err) {
      setError(errorText(language, err.code));
    }
  };

  return (
    <Modal title={s.settings} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label>
          {s.name}
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
        </label>
        <label className="lang-label">{s.myLanguage}</label>
        <LangSelect value={language} onChange={setLanguage} />
        <label className="lang-label">{s.myVoice}</label>
        <div className="lang-select">
          {['female', 'male'].map((v) => (
            <button type="button" key={v} className={voice === v ? 'active' : ''} onClick={() => setVoice(v)}>
              {v === 'female' ? '👩' : '👨'} {s[v]}
            </button>
          ))}
        </div>
        <p className="muted small">{user.email}</p>
        {error && <div className="error">{error}</div>}
        <button className="btn primary">{s.save}</button>
        <button type="button" className="btn danger-ghost" onClick={onLogout}>{s.logout}</button>
      </form>
    </Modal>
  );
}
