import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PDF Studio local",
  description: "Outils PDF personnels, fichiers conservés en local.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fr">
      <body>
        <div className="app-shell pdf-shell">
          <aside className="sidebar">
            <a className="brand" href="/" aria-label="Orbit, accueil">
              <span className="brand-mark" aria-hidden="true"><span></span><span></span><span></span><span></span></span>
              <span>orbit<span className="brand-period">.</span></span>
            </a>

            <div className="workspace-label">ESPACE DE TRAVAIL</div>
            <div className="workspace-switch" aria-label="Espace personnel">
              <span className="workspace-avatar">J</span>
              <span className="workspace-copy"><strong>Mon espace</strong><small>Plan personnel</small></span>
              <span className="chevron">⌄</span>
            </div>

            <nav className="navigation" aria-label="Navigation principale">
              <a className="nav-link" href="/"><span className="nav-icon grid-icon" aria-hidden="true"></span>Vue d’ensemble</a>
              <a className="nav-link" href="/#applications"><span className="nav-icon app-icon" aria-hidden="true"></span>Applications</a>
              <a className="nav-link active" href="/pdf" aria-current="page"><span className="nav-icon pdf-icon" aria-hidden="true">P</span>PDF Studio<span className="nav-count pdf-local-label">LOCAL</span></a>
            </nav>

            <div className="sidebar-bottom">
              <div className="help-card">
                <div className="help-orbit" aria-hidden="true">✦</div>
                <strong>Documents en local</strong>
                <p>Les originaux restent sur cette machine et ne sont jamais remplacés.</p>
                <a href="/">Retour au tableau <span aria-hidden="true">↗</span></a>
              </div>
              <div className="user-profile">
                <div className="profile-avatar">J</div>
                <div className="profile-copy"><strong>Jean</strong><small>Espace personnel</small></div>
              </div>
            </div>
          </aside>

          <main className="main-content pdf-main">
            <header className="topbar">
              <div className="breadcrumbs"><a href="/">Espace de travail</a><span className="crumb-separator">/</span><strong>PDF Studio</strong></div>
              <div className="topbar-actions">
                <div className="live-indicator"><span className="live-dot"></span>Traitement local</div>
                <a className="icon-button dashboard-return" href="/" aria-label="Retour au dashboard" title="Retour au dashboard">↗</a>
                <div className="topbar-avatar">J</div>
              </div>
            </header>
            <section className="page-content pdf-page-content">{children}</section>
          </main>
        </div>
      </body>
    </html>
  );
}