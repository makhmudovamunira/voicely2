import { useEffect, useState, useCallback } from 'react';
import { api, getToken, setToken } from './api.js';
import AuthPage from './components/AuthPage.jsx';
import ChatApp from './components/ChatApp.jsx';
import JoinPage from './components/JoinPage.jsx';

const UI_LANG_KEY = 'voicely_ui_lang';
const PENDING_INVITE_KEY = 'voicely_pending_invite';

function inviteTokenFromPath() {
  const m = window.location.pathname.match(/^\/join\/([\w-]+)/);
  return m ? m[1] : null;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(Boolean(getToken()));
  const [guestLang, setGuestLang] = useState(localStorage.getItem(UI_LANG_KEY) || 'uz');
  const [inviteToken, setInviteToken] = useState(inviteTokenFromPath() || sessionStorage.getItem(PENDING_INVITE_KEY));
  const [openConversation, setOpenConversation] = useState(null);

  const lang = user?.language || guestLang;

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // Logging in as someone else in another tab replaces the saved login: reload so
  // this tab never acts as a different user than it shows.
  useEffect(() => {
    const onStorage = (e) => { if (e.key === 'voicely_token') window.location.reload(); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (!getToken()) return;
    api('/me')
      .then(({ user }) => setUser(user))
      .catch(() => setToken(null))
      .finally(() => setLoading(false));
  }, []);

  const changeGuestLang = (l) => {
    setGuestLang(l);
    localStorage.setItem(UI_LANG_KEY, l);
  };

  const onAuthed = ({ user, token }) => {
    setToken(token);
    setUser(user);
  };

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    setOpenConversation(null);
  }, []);

  const finishInvite = useCallback((conversationId) => {
    sessionStorage.removeItem(PENDING_INVITE_KEY);
    setInviteToken(null);
    window.history.replaceState(null, '', '/');
    if (conversationId) setOpenConversation(conversationId);
  }, []);

  if (loading) return <div className="splash"><div className="logo-mark big" /></div>;

  if (inviteToken) {
    return (
      <JoinPage
        token={inviteToken}
        user={user}
        lang={lang}
        onLangChange={changeGuestLang}
        onAuthed={onAuthed}
        onDone={finishInvite}
        rememberInvite={() => sessionStorage.setItem(PENDING_INVITE_KEY, inviteToken)}
      />
    );
  }

  if (!user) return <AuthPage lang={lang} onLangChange={changeGuestLang} onAuthed={onAuthed} />;

  return (
    <ChatApp
      user={user}
      onUserChange={setUser}
      onLogout={logout}
      initialConversation={openConversation}
    />
  );
}
