import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

interface AppCheck {
  status: "online" | "offline" | "error" | "pending";
  code?: number | null;
  error?: string | null;
  latency?: number | null;
  checkedAt?: string | null;
}

interface VercelDeployment {
  status: string;
  message?: string | null;
  createdAt?: string | null;
  inspectorUrl?: string | null;
}

interface MonitoredApp {
  id: string;
  name: string;
  url: string;
  healthPath?: string;
  favicon?: string | null;
  check?: AppCheck | null;
  vercelProjectId?: string;
  vercel?: VercelDeployment | null;
}

interface User {
  name: string;
  email: string;
}

interface AuthStatus {
  user: User | null;
}

interface ApiError {
  error?: string;
}

interface ApiResponse<T> {
  data: T;
  response: Response;
}

const VERCEL_STATES: Record<string, [string, string]> = {
  READY: ["Production prête", "online"],
  BUILDING: ["Build en cours", "checking"],
  INITIALIZING: ["Initialisation", "checking"],
  QUEUED: ["En attente de build", "checking"],
  ERROR: ["Échec du déploiement", "offline"],
  CANCELED: ["Déploiement annulé", "offline"],
  BLOCKED: ["Déploiement bloqué", "offline"],
  UNKNOWN: ["État Vercel inconnu", "pending"],
  NONE: ["Aucun déploiement de production", "pending"],
  UNCONFIGURED: ["Jeton Vercel non configuré", "pending"],
  API_ERROR: ["API Vercel inaccessible", "error"],
};

async function api<T>(url: string, options: RequestInit = {}): Promise<ApiResponse<T>> {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  let data: T & ApiError;
  try {
    data = await response.json() as T & ApiError;
  } catch {
    throw new Error("Le serveur a renvoyé une réponse invalide.");
  }
  if (!response.ok) throw new Error(data.error || "La requête a échoué.");
  return { data, response };
}

function formatTime(value?: string | null): string {
  if (!value) return "En attente";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "En attente"
    : new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(date);
}

function friendlyHost(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

function statusDetails(app: MonitoredApp): { text: string; className: string } {
  if (!app.check) return { text: "En attente", className: "pending" };
  if (app.check.status === "online") return { text: "En ligne", className: "online" };
  if (app.check.status === "error") return { text: "Erreur HTTP", className: "error" };
  if (app.check.status === "pending") return { text: "Vérification…", className: "checking" };
  return { text: "Hors ligne", className: "offline" };
}

function Icon({ name }: { name: "refresh" | "search" | "eye" }) {
  if (name === "search") {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>;
  }
  if (name === "eye") {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.5" /></svg>;
  }
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.7 9a7 7 0 0 1 11.6-2L20 12M4 12l2.7 5a7 7 0 0 0 11.6-2" /></svg>;
}

function Brand() {
  return (
    <a className="brand" href="/" aria-label="Orbit, accueil">
      <span className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span>
      <span>orbit<span className="brand-period">.</span></span>
    </a>
  );
}

function LoginPage() {
  const [message, setMessage] = useState("");
  const [configured, setConfigured] = useState(true);

  useEffect(() => {
    document.title = "Connexion — Orbit";
    const errors: Record<string, string> = {
      cancelled: "La connexion a été annulée.",
      not_allowed: "Ce compte Google n’est pas autorisé à accéder à cet espace.",
      not_configured: "La connexion Google n’est pas encore configurée sur le serveur.",
    };
    const error = new URLSearchParams(window.location.search).get("error");
    if (error && errors[error]) setMessage(errors[error]);

    fetch("/auth/status", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Impossible de vérifier la configuration de connexion.");
        return response.json() as Promise<{ configured: boolean }>;
      })
      .then((status) => {
        setConfigured(status.configured);
        if (!status.configured) setMessage("La connexion Google n’est pas encore configurée sur le serveur.");
      })
      .catch((error: unknown) => {
        console.error("Impossible de vérifier la configuration de connexion :", error);
        setMessage("Impossible de vérifier la configuration de connexion.");
      });
  }, []);

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <Brand />
        <h1 id="login-title">Connexion privée</h1>
        <p className="description">Connecte-toi avec un compte Google autorisé pour accéder à ton espace.</p>
        {message && <p className="message" role="status">{message}</p>}
        {configured && (
          <a className="google-button" href="/auth/login">
            <span className="google-mark" aria-hidden="true">G</span>
            Continuer avec Google
          </a>
        )}
        <p className="footnote">Seuls les comptes ajoutés à la liste d’accès peuvent se connecter.</p>
      </section>
    </main>
  );
}

function AppCard({ app, onConfigure, onDelete }: {
  app: MonitoredApp;
  onConfigure: (app: MonitoredApp) => void;
  onDelete: (app: MonitoredApp) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const status = statusDetails(app);
  const vercelState = app.vercelProjectId
    ? (VERCEL_STATES[app.vercel?.status.toUpperCase() || "UNKNOWN"] || VERCEL_STATES.UNKNOWN)
    : null;
  const check = app.check;
  const httpText = check?.code ? `HTTP ${check.code}` : check?.error || "Pas encore vérifiée";
  const latency = check?.latency != null ? `${check.latency} ms` : "—";
  const vercelMessage = app.vercel?.message;

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("click", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("click", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  return (
    <article className={`app-card${status.className === "offline" || status.className === "error" ? " error-card" : ""}`}>
      <div className="app-card-top">
        <div className="app-identity">
          <span className={`app-logo${!app.favicon || faviconFailed ? app.url.toLowerCase().includes("vercel.app") ? " vercel" : "" : ""}`}
            aria-label={app.url.toLowerCase().includes("vercel.app") && (!app.favicon || faviconFailed) ? "Vercel" : undefined}>
            {app.favicon && !faviconFailed
              ? <img className="app-favicon" src={app.favicon} alt="" onError={() => setFaviconFailed(true)} />
              : app.url.toLowerCase().includes("vercel.app") ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 23 22H1L12 3Z" /></svg> : app.name.slice(0, 1)}
          </span>
          <div className="app-name-wrap">
            <h3 className="app-name" title={app.name}>{app.name}</h3>
            <a className="app-url" href={app.url} target="_blank" rel="noopener noreferrer" title={app.url}>{friendlyHost(app.url)} <span aria-hidden="true">↗</span></a>
          </div>
        </div>
        <div className="menu-wrap" ref={menuRef}>
          <button className="card-menu-button" type="button" aria-label={`Options pour ${app.name}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>···</button>
          {menuOpen && (
            <div className="menu-popover" role="menu">
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onConfigure(app); }}>{app.vercelProjectId ? "Modifier Vercel" : "Configurer Vercel"}</button>
              <button type="button" role="menuitem" data-delete={app.id} onClick={() => { setMenuOpen(false); onDelete(app); }}>Supprimer</button>
            </div>
          )}
        </div>
      </div>
      <div className="app-status-row">
        <span className={`status-pill ${status.className}`}>{status.text}</span>
        <span className="http-label">{httpText}</span>
      </div>
      <div className="app-details">
        <div><span className="detail-label">TEMPS DE RÉPONSE</span><span className="detail-value latency">{latency}</span></div>
        <div><span className="detail-label">DERNIÈRE VÉRIFICATION</span><span className="detail-value">{formatTime(check?.checkedAt)}</span></div>
      </div>
      {vercelState && (
        <div className="vercel-details">
          <div><span className="detail-label">DÉPLOIEMENT VERCEL</span><span className={`status-pill ${vercelState[1]}`}>{vercelState[0]}</span></div>
          <div><span className="detail-label">{vercelMessage ? "INFORMATION" : "DERNIER DÉPLOIEMENT"}</span><span className="detail-value">{vercelMessage || formatTime(app.vercel?.createdAt)}</span></div>
          {app.vercel?.inspectorUrl && <a className="vercel-inspector" href={app.vercel.inspectorUrl} target="_blank" rel="noopener noreferrer">Voir dans Vercel ↗</a>}
        </div>
      )}
    </article>
  );
}

function Dashboard() {
  const [applications, setApplications] = useState<MonitoredApp[]>([]);
  const [profile, setProfile] = useState<User>({ name: "Espace local", email: "Administrateur" });
  const [authenticated, setAuthenticated] = useState(false);
  const [query, setQuery] = useState("");
  const [sortAscending, setSortAscending] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dotArtVisible, setDotArtVisible] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<MonitoredApp | null>(null);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [vercelConfigured, setVercelConfigured] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [healthPath, setHealthPath] = useState("/");
  const [vercelProjectId, setVercelProjectId] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const checkingRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(""), 3200);
  }, []);

  const setAppList = useCallback((items: MonitoredApp[]) => setApplications(items), []);

  const checkApps = useCallback(async (showMessage = false) => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setRefreshing(true);
    try {
      const { data } = await api<{ apps: MonitoredApp[]; vercelConfigured: boolean }>("/api/check", { method: "POST" });
      setVercelConfigured(data.vercelConfigured);
      setAppList(data.apps);
      if (showMessage) showToast("Les statuts ont été actualisés.");
    } catch (error) {
      if (showMessage) showToast(error instanceof Error ? error.message : "La vérification a échoué.");
      else console.error("La vérification des applications a échoué :", error);
    } finally {
      checkingRef.current = false;
      setRefreshing(false);
    }
  }, [setAppList, showToast]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const response = await fetch("/auth/status", { cache: "no-store" });
      if (!response.ok) throw new Error("Impossible de vérifier la session.");
      const status = await response.json() as AuthStatus;
      if (!active) return;
      if (status.user) {
        setProfile(status.user);
        setAuthenticated(true);
      }
      const { data } = await api<{ apps: MonitoredApp[]; vercelConfigured: boolean }>("/api/apps");
      if (!active) return;
      setVercelConfigured(data.vercelConfigured);
      setAppList(data.apps);
      void checkApps();
    };
    void load().catch((error: unknown) => {
      if (active) showToast(`Impossible de charger les applications : ${error instanceof Error ? error.message : "erreur inconnue"}`);
    });

    const interval = window.setInterval(() => {
      if (!document.hidden) void checkApps();
    }, 60_000);
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
        console.error("Impossible d'enregistrer le service worker Orbit :", error);
      });
    }
    return () => {
      active = false;
      window.clearInterval(interval);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [checkApps, setAppList, showToast]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialogOpen && !dialog.open) dialog.showModal();
    if (!dialogOpen && dialog.open) dialog.close();
  }, [dialogOpen]);

  useEffect(() => {
    if (!dialogOpen) return;
    setName(editingApp?.name || "");
    setUrl(editingApp?.url || "");
    setHealthPath(editingApp?.healthPath || "/");
    setVercelProjectId(editingApp?.vercelProjectId || "");
    setFormError("");
    const input = dialogRef.current?.querySelector<HTMLInputElement>("#app-name");
    input?.focus();
  }, [dialogOpen, editingApp]);

  const filteredApps = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("fr");
    return applications
      .filter((app) => `${app.name} ${app.url}`.toLocaleLowerCase("fr").includes(normalizedQuery))
      .sort((a, b) => a.name.localeCompare(b.name, "fr") * (sortAscending ? 1 : -1));
  }, [applications, query, sortAscending]);

  const onlineCount = applications.filter((app) => app.check?.status === "online").length;
  const incidentCount = applications.filter((app) => app.check?.status === "offline" || app.check?.status === "error").length;
  const checks = applications.map((app) => app.check?.checkedAt).filter((value): value is string => Boolean(value)).sort();
  const onlineSummary = applications.length === 0
    ? "Aucune application ajoutée"
    : onlineCount === applications.length
      ? "Tout est opérationnel"
      : incidentCount > 0
        ? `${incidentCount} application${incidentCount > 1 ? "s" : ""} à vérifier`
        : "Vérifications en cours";
  const initial = profile.name.trim().slice(0, 1).toLocaleUpperCase("fr") || "G";

  const openDialog = (app: MonitoredApp | null = null) => {
    setEditingApp(app);
    setDialogOpen(true);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    setSaving(true);
    try {
      const body = editingApp
        ? { vercelProjectId }
        : { name, url, healthPath, vercelProjectId };
      const { data } = await api<{ app: MonitoredApp; vercelConfigured: boolean }>(
        editingApp ? `/api/apps/${encodeURIComponent(editingApp.id)}` : "/api/apps",
        { method: editingApp ? "PATCH" : "POST", body: JSON.stringify(body) },
      );
      setVercelConfigured(data.vercelConfigured);
      setApplications((current) => editingApp
        ? current.map((app) => app.id === editingApp.id ? data.app : app)
        : [...current, data.app]);
      setDialogOpen(false);
      showToast(editingApp ? "Projet Vercel mis à jour." : `${data.app.name} a été ajoutée à ton espace.`);
      if (!editingApp) void checkApps();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "La sauvegarde a échoué.");
    } finally {
      setSaving(false);
    }
  };

  const deleteApp = async (app: MonitoredApp) => {
    if (!window.confirm(`Supprimer « ${app.name} » de ton tableau de bord ?`)) return;
    try {
      await api(`/api/apps/${encodeURIComponent(app.id)}`, { method: "DELETE" });
      setApplications((current) => current.filter((item) => item.id !== app.id));
      showToast(`${app.name} a été supprimée.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "La suppression a échoué.");
    }
  };

  const toggleDotArt = () => setDotArtVisible((visible) => !visible);

  return (
    <>
      <div className={`app-shell${vercelConfigured ? " vercel-configured" : ""}`}>
        {dotArtVisible && <img className="dot-art-background" src="/dot-art.png" alt="" aria-hidden="true" />}
        <aside className="sidebar">
          <Brand />
          <div className="workspace-label">ESPACE DE TRAVAIL</div>
          <button className="workspace-switch" type="button" aria-label="Espace personnel">
            <span className="workspace-avatar">{initial}</span>
            <span className="workspace-copy"><strong>Mon espace</strong><small>Plan personnel</small></span>
            <span className="chevron">⌄</span>
          </button>
          <nav className="navigation" aria-label="Navigation principale">
            <a className="nav-link active" href="#overview" aria-current="page"><span className="nav-icon grid-icon" aria-hidden="true" />Vue d'ensemble</a>
            <a className="nav-link" href="#applications"><span className="nav-icon app-icon" aria-hidden="true" />Applications<span className="nav-count">{applications.length}</span></a>
            <a className="nav-link pdf-studio-link" href="/pdf" title="Ouvrir PDF Studio dans Orbit"><span className="nav-icon pdf-icon" aria-hidden="true">P</span>PDF Studio<span className="nav-count pdf-local-label">LOCAL</span></a>
            <a className="nav-link image-editor-link" href="/image-editor/" title="Ouvrir l’éditeur d’images"><span className="nav-icon image-icon" aria-hidden="true">✦</span>Éditeur image</a>
          </nav>
          <div className="sidebar-bottom">
            <div className="help-card">
              <div className="help-orbit" aria-hidden="true">✦</div>
              <strong>Tout est en orbite ?</strong>
              <p>Gardez un œil sur la disponibilité de vos applications, au même endroit.</p>
              <a href="#applications">Découvrir le tableau <span aria-hidden="true">↗</span></a>
            </div>
            <div className="user-profile">
              <div className="profile-avatar">{initial}</div>
              <div className="profile-copy"><strong>{profile.name}</strong><small>{profile.email}</small></div>
              {authenticated && <a className="more-button logout-link" href="/auth/logout" aria-label="Se déconnecter" title="Se déconnecter">↪</a>}
            </div>
          </div>
        </aside>

        <main className="main-content" id="overview">
          <header className="topbar">
            <div className="breadcrumbs"><span>Espace de travail</span><span className="crumb-separator">/</span><strong>Vue d'ensemble</strong></div>
            <div className="topbar-actions">
              <div className="live-indicator"><span className="live-dot" />Surveillance active</div>
              <button className="icon-button dot-art-toggle" type="button" aria-label={`${dotArtVisible ? "Masquer" : "Afficher"} le dot art`} aria-pressed={dotArtVisible} title={`${dotArtVisible ? "Masquer" : "Afficher"} le dot art`} onClick={toggleDotArt}><Icon name="eye" /></button>
              <button className={`icon-button${refreshing ? " is-loading" : ""}`} type="button" aria-label="Actualiser les statuts" title="Actualiser les statuts" disabled={refreshing} onClick={() => void checkApps(true)}><Icon name="refresh" /></button>
              <div className="topbar-avatar">{initial}</div>
            </div>
          </header>

          <section className="page-content">
            <div className="page-heading">
              <div>
                <div className="eyebrow"><span className="eyebrow-line" /> TON CENTRE DE CONTRÔLE</div>
                <h1>Tout roule, <span>{profile.name === "Espace local" ? "toi" : profile.name.split(/\s+/)[0]}</span>.</h1>
                <p className="page-subtitle">Voici ce qui se passe avec tes applications aujourd'hui.</p>
              </div>
              <button className="primary-button" type="button" onClick={() => openDialog()}><span className="plus-icon" aria-hidden="true">+</span> Ajouter une application</button>
            </div>

            <section className="summary-grid" aria-label="Résumé des applications">
              <article className="summary-card">
                <div className="summary-top"><span className="summary-label">APPLICATIONS</span><span className="summary-icon purple">◈</span></div>
                <div className="summary-value">{applications.length}</div>
                <div className="summary-foot">Applications surveillées <span className="foot-muted">· en temps réel</span></div>
              </article>
              <article className="summary-card">
                <div className="summary-top"><span className="summary-label">EN LIGNE</span><span className="summary-icon green">↗</span></div>
                <div className="summary-value">{onlineCount}<span className="value-unit">/ {applications.length}</span></div>
                <div className="summary-foot"><span className="status-text green-text">{onlineSummary}</span></div>
              </article>
              <article className="summary-card">
                <div className="summary-top"><span className="summary-label">INCIDENTS</span><span className="summary-icon amber">!</span></div>
                <div className="summary-value">{incidentCount}</div>
                <div className="summary-foot">Applications nécessitant une attention</div>
              </article>
              <article className="summary-card">
                <div className="summary-top"><span className="summary-label">DERNIÈRE VÉRIFICATION</span><span className="summary-icon blue">◷</span></div>
                <div className="summary-value summary-time">{checks.length ? formatTime(checks[checks.length - 1]) : "—"}</div>
                <div className="summary-foot">Vérification automatique toutes les 60 s</div>
              </article>
            </section>

            <section className="apps-section" id="applications">
              <div className="section-heading">
                <div><h2>Tes applications <span className="section-count">{applications.length}</span></h2><p>Un aperçu de leur disponibilité et de leurs performances.</p></div>
                <div className="section-tools">
                  <label className="search-box"><Icon name="search" /><input type="search" placeholder="Rechercher..." aria-label="Rechercher une application" value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
                  <button className="sort-button" type="button" aria-label="Trier par nom" onClick={() => setSortAscending((ascending) => !ascending)}>{sortAscending ? "Nom" : "Nom Z–A"} <span aria-hidden="true">⌄</span></button>
                </div>
              </div>
              <div className="app-grid" aria-live="polite">
                {filteredApps.map((app) => <AppCard key={app.id} app={app} onConfigure={openDialog} onDelete={(item) => void deleteApp(item)} />)}
              </div>
              {applications.length === 0 && (
                <div className="empty-state">
                  <div className="empty-art" aria-hidden="true"><span className="empty-star star-one">✦</span><span className="empty-star star-two">✧</span><div className="empty-planet"><span /></div><div className="empty-ring" /></div>
                  <h3>Ton univers commence ici</h3>
                  <p>Ajoute ta première application pour suivre sa disponibilité et son temps de réponse.</p>
                  <button className="primary-button" type="button" onClick={() => openDialog()}><span className="plus-icon" aria-hidden="true">+</span> Ajouter une application</button>
                </div>
              )}
              {applications.length > 0 && filteredApps.length === 0 && <div className="no-results">Aucune application ne correspond à ta recherche.</div>}
            </section>

            <footer className="page-footer">
              <span><span className="footer-dot" /> Les statuts sont vérifiés depuis ce tableau de bord.</span>
              <span>Données enregistrées sur cet appareil <span className="footer-divider">·</span> v1.0</span>
            </footer>
          </section>
        </main>
      </div>

      <dialog className="app-dialog" ref={dialogRef} aria-labelledby="dialog-title" onClose={() => setDialogOpen(false)} onCancel={() => setDialogOpen(false)}>
        <form onSubmit={(event) => void handleSubmit(event)}>
          <div className="dialog-heading">
            <div className="dialog-icon" aria-hidden="true">✦</div>
            <button className="dialog-close" type="button" aria-label="Fermer" onClick={() => setDialogOpen(false)}>×</button>
            <div className="eyebrow"><span className="eyebrow-line" />{editingApp ? "CONFIGURER VERCEL" : "NOUVELLE APPLICATION"}</div>
            <h2 id="dialog-title">{editingApp ? "Configurer Vercel" : "On l'ajoute ?"}</h2>
            <p>{editingApp ? "Renseigne l'ID ou le nom du projet Vercel à suivre pour cette application." : "Renseigne l'adresse publique de ton application pour commencer à la surveiller."}</p>
          </div>
          {!editingApp && <>
            <label className="form-label" htmlFor="app-name">Nom de l'application</label>
            <input className="form-input" id="app-name" name="name" type="text" maxLength={60} placeholder="Ex. Mon portfolio" required value={name} onChange={(event) => setName(event.currentTarget.value)} />
            <label className="form-label" htmlFor="app-url">URL publique</label>
            <div className="url-input-wrap"><span aria-hidden="true">↗</span><input className="form-input" id="app-url" name="url" type="url" placeholder="https://mon-app.vercel.app" required value={url} onChange={(event) => setUrl(event.currentTarget.value)} /></div>
            <label className="form-label" htmlFor="health-path">Chemin de vérification <span className="optional-label">optionnel</span></label>
            <input className="form-input" id="health-path" name="healthPath" type="text" value={healthPath} placeholder="/health" onChange={(event) => setHealthPath(event.currentTarget.value)} />
            <p className="field-hint">Par défaut, Orbit vérifie la page d'accueil toutes les 60 secondes.</p>
          </>}
          <label className="form-label" htmlFor="vercel-project">Projet Vercel <span className="optional-label">optionnel</span></label>
          <input className="form-input" id="vercel-project" name="vercelProjectId" type="text" maxLength={200} placeholder="ID ou nom du projet" value={vercelProjectId} onChange={(event) => setVercelProjectId(event.currentTarget.value)} />
          <p className="field-hint">Pour suivre le déploiement, configure aussi VERCEL_TOKEN sur le serveur Orbit.</p>
          {formError && <div className="form-error" role="alert">{formError}</div>}
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={() => setDialogOpen(false)}>Annuler</button>
            <button className="primary-button" type="submit" disabled={saving}>{saving ? "Enregistrement…" : editingApp ? "Enregistrer le projet" : "Ajouter l'application"} <span aria-hidden="true">→</span></button>
          </div>
        </form>
      </dialog>
      <div className={`toast${toast ? " visible" : ""}`} role="status" aria-live="polite">{toast}</div>
    </>
  );
}

export default function App() {
  return window.location.pathname === "/login" || window.location.pathname === "/login.html"
    ? <LoginPage />
    : <Dashboard />;
}
