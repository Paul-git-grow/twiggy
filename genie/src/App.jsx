import React, { useEffect, useState } from 'react';
import { getToken, setToken, me } from './api.js';
import Auth from './Auth.jsx';
import Chat from './Chat.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(!!getToken());

  useEffect(() => {
    if (!getToken()) return;
    me().then((r) => setUser(r.user)).catch(() => setToken(null)).finally(() => setChecking(false));
  }, []);

  const logout = () => { setToken(null); setUser(null); };
  if (checking) return <div className="center muted">Loading…</div>;
  return user ? <Chat user={user} onUserChange={setUser} onLogout={logout} /> : <Auth onAuthed={(token, u) => { setToken(token); setUser(u); }} />;
}
