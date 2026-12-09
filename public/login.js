const message = document.querySelector("#login-message");
const loginButton = document.querySelector("#login-button");
const errors = {
  cancelled: "La connexion a été annulée.",
  not_allowed: "Ce compte Google n’est pas autorisé à accéder à cet espace.",
  not_configured: "La connexion Google n’est pas encore configurée sur le serveur.",
};

const error = new URLSearchParams(window.location.search).get("error");
if (errors[error]) {
  message.textContent = errors[error];
  message.hidden = false;
}

fetch("/auth/status", { cache: "no-store" })
  .then((response) => response.json())
  .then((status) => {
    if (!status.configured) {
      message.textContent = "La connexion Google n’est pas encore configurée sur le serveur.";
      message.hidden = false;
      loginButton.hidden = true;
    }
  })
  .catch((requestError) => {
    console.error("Impossible de vérifier la configuration de connexion :", requestError);
  });
