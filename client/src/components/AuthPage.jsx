import { useState } from 'react';
import { api } from '../api.js';
import { t, errorText } from '../i18n.js';
import LangSelect from './LangSelect.jsx';

export function AuthForm({ lang, onLangChange, onAuthed, compact = false }) {
  const s = t(lang);
  const [mode, setMode] = useState('register');
  const [form, setForm] = useState({ name: '', email: '', password: '', code: '' });
  const [step, setStep] = useState('form');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const handle = (data) => {
    if (data.needsVerification) {
      setStep('verify');
      setForm((f) => ({ ...f, code: '' }));
    } else {
      onAuthed(data);
    }
  };

  const run = async (fn) => {
    setError('');
    setInfo('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(errorText(lang, err.code));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      if (mode === 'register') {
        handle(await api('/auth/register', { method: 'POST', body: { name: form.name, email: form.email, password: form.password, language: lang } }));
      } else {
        handle(await api('/auth/login', { method: 'POST', body: { email: form.email, password: form.password } }));
      }
    });
  };

  const verify = (e) => {
    e.preventDefault();
    run(async () => handle(await api('/auth/verify', { method: 'POST', body: { email: form.email, code: form.code } })));
  };

  const resend = () =>
    run(async () => {
      await api('/auth/resend', { method: 'POST', body: { email: form.email } });
      setInfo(s.resent);
    });

  if (step === 'verify') {
    return (
      <form className="card auth-card" onSubmit={verify}>
        <h2>{s.verifyTitle}</h2>
        <p className="muted">{s.verifyText(form.email)}</p>
        <label>
          {s.code}
          <input className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, '') })} autoFocus />
        </label>
        {error && <div className="error">{error}</div>}
        {info && <div className="info">{info}</div>}
        <button className="btn primary" disabled={busy || form.code.length !== 6}>{s.confirm}</button>
        <div className="row-between">
          <button type="button" className="link" onClick={() => setStep('form')}>{s.back}</button>
          <button type="button" className="link" onClick={resend} disabled={busy}>{s.resend}</button>
        </div>
      </form>
    );
  }

  return (
    <form className={`card auth-card ${compact ? 'compact' : ''}`} onSubmit={submit}>
      <div className="tabs">
        <button type="button" className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>{s.register}</button>
        <button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>{s.login}</button>
      </div>
      {mode === 'register' && (
        <>
          <label className="lang-label">{s.myLanguage}</label>
          <LangSelect value={lang} onChange={onLangChange} />
          <label>
            {s.name}
            <input value={form.name} onChange={set('name')} autoComplete="name" required maxLength={60} />
          </label>
        </>
      )}
      <label>
        {s.email}
        <input type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
      </label>
      <label>
        {s.password}
        <input type="password" value={form.password} onChange={set('password')} minLength={6} required
          autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="btn primary" disabled={busy}>{mode === 'register' ? s.register : s.login}</button>
      <p className="muted center small">
        {mode === 'register' ? s.haveAccount : s.noAccount}{' '}
        <button type="button" className="link" onClick={() => setMode(mode === 'register' ? 'login' : 'register')}>
          {mode === 'register' ? s.login : s.register}
        </button>
      </p>
    </form>
  );
}

export default function AuthPage({ lang, onLangChange, onAuthed }) {
  const s = t(lang);
  return (
    <div className="auth-page">
      <section className="hero">
        <div className="brand"><span className="logo-mark" /> Voicely</div>
        <h1>{s.tagline}</h1>
        <ul>
          {s.heroPoints.map((p) => <li key={p}>{p}</li>)}
        </ul>
        <div className="demo-bubbles" aria-hidden="true">
          <div className="bubble-demo left">🇺🇿 Salom! Qalaysan?</div>
          <div className="bubble-demo right">🇷🇺 Привет! Как дела?</div>
          <div className="bubble-demo left">🇬🇧 Hi! How are you?</div>
          <div className="bubble-demo right">🇹🇷 Merhaba! Nasılsın?</div>
        </div>
      </section>
      <section className="auth-side">
        <AuthForm lang={lang} onLangChange={onLangChange} onAuthed={onAuthed} />
      </section>
    </div>
  );
}
