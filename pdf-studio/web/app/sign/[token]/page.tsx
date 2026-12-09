"use client";

import { FormEvent, use, useEffect, useState } from "react";

type Invitation = { document_name: string; signer_email: string; page: number; expires_at: string; document_url: string; warning: string };

export default function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ sealed: boolean; sha256?: string; download_url?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/pdf/api/signatures/${token}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "Ce lien n’est plus disponible.");
        setInvitation(data);
      })
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setLoading(false));
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/pdf/api/signatures/${token}/consent`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signer_name: name, consent }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Le consentement n’a pas pu être enregistré.");
      setResult(data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Une erreur est survenue.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="sign-shell"><div className="sign-panel">
    <p className="kicker">CONSENTEMENT DU SIGNATAIRE</p><h1>Signature <em>simple</em></h1>
    {loading ? <p className="muted">Vérification du lien…</p> : error && !invitation ? <div className="error-panel" role="alert">{error}</div> : invitation && result ? <div className="sign-success"><span className="success-mark">✓</span><h2>{result.sealed ? "Document scellé" : "Consentement enregistré"}</h2><p>{result.sealed ? "Le PDF final est prêt et son empreinte a été ajoutée au journal local." : "En attente du consentement des autres signataires."}</p>{result.sha256 && <code>SHA-256 · {result.sha256}</code>}{result.download_url && <a className="run-button" href={`/pdf/api${result.download_url}`} download>Télécharger le PDF final</a>}</div> : invitation && <>
      <div className="invite-document"><span className="pdf-badge">PDF</span><div><strong>{invitation.document_name}</strong><small>Page {invitation.page} · invitation pour {invitation.signer_email}</small></div></div>
      <p className="sign-disclaimer">Il s’agit d’une signature simple non qualifiée et non réglementée. Elle ne constitue pas une vérification d’identité. À réserver aux usages à faible enjeu.</p>
      <iframe className="sign-document-view" src={`/pdf/api${invitation.document_url}`} title={`Document à signer : ${invitation.document_name}`} />
      <form className="sign-form" onSubmit={submit}><label className="field">Nom complet<input required minLength={2} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label><label className="consent-check"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /><span>Je consens à signer le document indiqué et à enregistrer ce consentement avec son horodatage.</span></label>{error && <div className="form-error" role="alert">{error}</div>}<button className="run-button" type="submit" disabled={busy || !consent}>{busy ? "Enregistrement…" : "Consigner mon consentement"}</button></form>
      <p className="expiry-date">Lien valable jusqu’au {new Date(invitation.expires_at).toLocaleString("fr-FR")}</p>
    </>}
  </div><footer className="footer-line"><span>Traitement sur l’instance locale de l’expéditeur</span><span>Aucune vérification d’identité</span></footer></section>;
}