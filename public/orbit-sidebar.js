(() => {
  const template = document.createElement("template");
  template.innerHTML = `
    <link rel="stylesheet" href="/orbit-sidebar.css">
    <aside aria-label="Orbit">
      <a class="brand" href="/" aria-label="Orbit, accueil">
        <span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        <span>orbit<span class="brand-period">.</span></span>
      </a>
      <div class="workspace-label">ESPACE DE TRAVAIL</div>
      <div class="workspace">
        <span class="workspace-avatar" data-initial>O</span>
        <span class="workspace-copy"><strong>Mon espace</strong><small>Plan personnel</small></span>
        <span class="chevron" aria-hidden="true">⌄</span>
      </div>
      <nav aria-label="Navigation principale">
        <a class="nav-link" data-page="dashboard" href="/#overview" title="Vue d’ensemble" aria-label="Vue d’ensemble">
          <span class="nav-icon grid-icon" aria-hidden="true"><i></i><i></i><i></i><i></i></span>Vue d’ensemble
        </a>
        <a class="nav-link" data-page="applications" href="/#applications" title="Applications" aria-label="Applications">
          <span class="nav-icon apps-icon" aria-hidden="true"></span>Applications<span class="app-count" data-count></span>
        </a>
        <a class="nav-link" data-page="pdf" href="/pdf" title="PDF Studio" aria-label="PDF Studio">
          <span class="nav-icon pdf-icon" aria-hidden="true">P</span>PDF Studio<span class="nav-tag">LOCAL</span>
        </a>
        <a class="nav-link" data-page="image-editor" href="/image-editor/" title="Éditeur image" aria-label="Éditeur image">
          <span class="nav-icon image-icon" aria-hidden="true">✦</span>Éditeur image
        </a>
      </nav>
      <div class="sidebar-bottom">
        <section class="help-card">
          <span class="help-star" aria-hidden="true">✦</span>
          <strong>Tes outils, au même endroit</strong>
          <p>Surveille tes applications et retrouve tes ateliers privés dans Orbit.</p>
          <a href="/#applications">Voir le tableau <span aria-hidden="true">↗</span></a>
        </section>
        <div class="user-profile">
          <span class="profile-avatar" data-initial>O</span>
          <span class="profile-copy"><strong data-name>Espace local</strong><small data-email>Administrateur</small></span>
          <a class="logout" data-logout href="/auth/logout" aria-label="Se déconnecter" title="Se déconnecter">↪</a>
        </div>
      </div>
    </aside>`;

  class OrbitSidebar extends HTMLElement {
    static get observedAttributes() {
      return ["active-page", "app-count", "authenticated", "profile-email", "profile-name"];
    }

    connectedCallback() {
      if (!this.shadowRoot) this.attachShadow({ mode: "open" }).append(template.content.cloneNode(true));
      this.onHashChange = () => this.render();
      window.addEventListener("hashchange", this.onHashChange);
      this.render();
      void this.loadProfile();
    }

    disconnectedCallback() {
      window.removeEventListener("hashchange", this.onHashChange);
    }

    attributeChangedCallback() {
      this.render();
    }

    async loadProfile() {
      try {
        const response = await fetch("/auth/status", { cache: "no-store" });
        if (!response.ok) throw new Error(`État de session indisponible (${response.status}).`);
        const status = await response.json();
        if (status.user) {
          this.serverUser = status.user;
          this.render();
        }
      } catch (error) {
        console.error("Impossible de charger le profil dans la navigation Orbit :", error);
      }
    }

    render() {
      const root = this.shadowRoot;
      if (!root) return;
      const serverUser = this.serverUser;
      const name = this.getAttribute("profile-name") || serverUser?.name || "Espace local";
      const email = this.getAttribute("profile-email") || serverUser?.email || "Administrateur";
      const initial = name.trim().slice(0, 1).toLocaleUpperCase("fr") || "O";
      const authenticated = this.hasAttribute("authenticated")
        ? this.getAttribute("authenticated") === "true"
        : Boolean(serverUser);
      root.querySelectorAll("[data-name]").forEach((element) => { element.textContent = name; });
      root.querySelectorAll("[data-email]").forEach((element) => { element.textContent = email; });
      root.querySelectorAll("[data-initial]").forEach((element) => { element.textContent = initial; });
      root.querySelector("[data-count]").textContent = this.getAttribute("app-count") || "0";
      root.querySelector("[data-logout]").toggleAttribute("hidden", !authenticated);
      document.querySelectorAll("[data-orbit-initial]").forEach((element) => { element.textContent = initial; });
      const activePage = this.getAttribute("active-page") === "dashboard" && location.hash === "#applications"
        ? "applications"
        : this.getAttribute("active-page") || "dashboard";
      root.querySelectorAll("[data-page]").forEach((link) => {
        if (link.getAttribute("data-page") === activePage) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });
    }
  }

  if (!customElements.get("orbit-sidebar")) customElements.define("orbit-sidebar", OrbitSidebar);
})();
