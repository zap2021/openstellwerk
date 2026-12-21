import { useCallback, useEffect, useState } from "react";
import { api, type SessionUser } from "./api";
import { LogoMark } from "./logo";
import { mayLeave } from "./unsaved";

interface Session { required: boolean; authenticated: boolean; users?: boolean; user?: SessionUser }

export function useSession() {
  const [session, setSession] = useState<Session>();
  const [offline, setOffline] = useState(false);
  const refresh = useCallback(() => {
    void api<Session>("GET", "/api/session").then((s) => { setSession(s); setOffline(false); }, (e: Error & { status?: number }) => {
      // Without an answer nobody knows whether a login is needed: ask again instead of guessing "no". 404: a very old server.
      if (e.status === 404) setSession({ required: false, authenticated: true }); else setOffline(true);
    });
  }, []);
  useEffect(() => {
    if (!offline) return;
    const h = setInterval(refresh, 3000);
    return () => clearInterval(h);
  }, [offline, refresh]);
  useEffect(() => {
    refresh();
    const lost = () => setSession((s) => (s ? { ...s, authenticated: false } : s));
    window.addEventListener("openstellwerk-unauthorized", lost);
    return () => window.removeEventListener("openstellwerk-unauthorized", lost);
  }, [refresh]);
  const logout = () => { void mayLeave().then((ok) => { if (ok) void api("POST", "/api/logout").catch(() => undefined).then(refresh); }); };
  return { known: !!session, offline, required: !!session?.required, usersMode: !!session?.users, user: session?.user, authenticated: !!session?.authenticated, refresh, logout };
}

export function Login({ onDone, usersMode }: { onDone: () => void; usersMode?: boolean }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState<string>();
  useEffect(() => { api<{ version: string }>("GET", "/api/version").then((v) => setVersion(v.version), () => {}); }, []);
  const submit = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    api("POST", "/api/login", usersMode ? { name, password } : { password })
      .then(onDone)
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };
  return (
    <form className="login" onSubmit={submit}>
      <div className="login-logo">
        <LogoMark />
        <h1><span className="logo-short" aria-hidden="true">OpSt</span><span className="logo-name">OpenStellwerk</span></h1>
      </div>
      {version && <small className="version" title="Installierte Version">v{version}</small>}
      {usersMode && <label>Benutzername
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="username" />
      </label>}
      <label>Passwort
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={!usersMode} autoComplete="current-password" />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="active" type="submit" disabled={busy || !password || (usersMode && !name.trim())}>Anmelden</button>
      {location.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(location.hostname) && (
        <p className="hint">Die Verbindung ist nicht verschlüsselt (kein HTTPS). Das Passwort ist im Netz mitlesbar.</p>
      )}
    </form>
  );
}
