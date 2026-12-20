import type { Metadata } from "next";
import Script from "next/script";
import "./globals.css";

export const metadata: Metadata = {
  title: "PDF Studio local",
  description: "Outils PDF personnels, fichiers conservés en local.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fr">
      <head>
        <link rel="stylesheet" href="/orbit-shell.css" />
      </head>
      <body>
        <div className="app-shell pdf-shell">
          <orbit-sidebar active-page="pdf" />

          <main className="main-content pdf-main">
            <header className="orbit-page-header topbar">
              <div className="breadcrumbs"><a href="/">Espace de travail</a><span className="crumb-separator">/</span><strong>PDF Studio</strong></div>
              <div className="topbar-actions">
                <div className="live-indicator"><span className="live-dot"></span>Traitement local</div>
                <a className="icon-button dashboard-return" href="/" aria-label="Retour au dashboard" title="Retour au dashboard">↗</a>
                <div className="topbar-avatar" data-orbit-initial>O</div>
              </div>
            </header>
            <section className="page-content pdf-page-content">{children}</section>
          </main>
        </div>
        <Script src="/orbit-sidebar.js" strategy="beforeInteractive" />
      </body>
    </html>
  );
}
