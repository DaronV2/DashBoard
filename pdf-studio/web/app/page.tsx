"use client";

import { Combine, FileImage, FileText, Trash2, Upload } from "lucide-react";
import { ChangeEvent, CSSProperties, DragEvent, FormEvent, useEffect, useMemo, useState } from "react";

type Output = {
  id: string;
  revision: number;
  operation: string;
  sha256: string;
  filename: string;
  download_url: string;
  delivery_outcome?: string;
  created_at?: string;
};

type DocumentItem = {
  id: string;
  name: string;
  mime_type: string;
  sha256: string;
  page_count: number;
  warnings: string[];
  created_at: string;
  expires_at: string;
  download_url: string;
  outputs: Output[];
};

type PendingFile = { id: string; file: File };
type ActionMode = "convert" | "merge";

type Tool = "merge" | "split" | "reorder" | "rotate" | "compress" | "watermark" | "redact" | "ocr" | "annotate";

const tools: { id: Tool; label: string }[] = [
  { id: "merge", label: "Fusionner" }, { id: "split", label: "Scinder" },
  { id: "reorder", label: "Réorganiser" }, { id: "rotate", label: "Pivoter" },
  { id: "compress", label: "Compresser" }, { id: "watermark", label: "Filigrane" },
  { id: "redact", label: "Caviarder" }, { id: "ocr", label: "OCR" },
  { id: "annotate", label: "Annoter" },
];
const imageExtensions = new Set([".bmp", ".jpg", ".jpeg", ".png", ".tif", ".tiff"]);
const officeExtensions = new Set([".doc", ".docx", ".odt", ".odp", ".ods", ".ppt", ".pptx", ".rtf", ".xls", ".xlsx"]);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(`/pdf/api${path}`, { ...init, headers, cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.detail;
    throw new Error(typeof detail === "string" ? detail : "Requête impossible. Vérifie le fichier et réessaie.");
  }
  return payload as T;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(new Date(value));
}

function shortenHash(value: string) {
  return `${value.slice(0, 12)}…${value.slice(-8)}`;
}

function fileExtension(name: string) {
  return name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toUpperCase() : "FILE";
}

function fileSuffix(file: File) {
  return `.${file.name.split(".").pop()?.toLowerCase() || ""}`;
}

function isPdfFile(file: File) {
  return fileSuffix(file) === ".pdf";
}

function isImageFile(file: File) {
  return imageExtensions.has(fileSuffix(file));
}

function isOfficeFile(file: File) {
  return officeExtensions.has(fileSuffix(file));
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} Mo`;
}

function downloadOutput(output: Output) {
  window.location.assign(`/pdf/api${output.download_url}`);
}

export default function Home() {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [activeId, setActiveId] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [actionMode, setActionMode] = useState<ActionMode>("convert");
  const [isDragging, setIsDragging] = useState(false);
  const [tool, setTool] = useState<Tool>("compress");
  const [page, setPage] = useState(1);
  const [ranges, setRanges] = useState("1-1");
  const [pageOrder, setPageOrder] = useState("1");
  const [rotation, setRotation] = useState(90);
  const [text, setText] = useState("");
  const [terms, setTerms] = useState("");
  const [language, setLanguage] = useState("eng+fra");
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [showAudit, setShowAudit] = useState(false);
  const [audit, setAudit] = useState<Record<string, unknown>[]>([]);
  const [signerEmail, setSignerEmail] = useState("");
  const [signaturePosition, setSignaturePosition] = useState({ x: 0.64, y: 0.82 });
  const [inviteUrl, setInviteUrl] = useState("");
  const [signatureMode, setSignatureMode] = useState(false);

  const active = documents.find((document) => document.id === activeId) || null;
  const selectedDocuments = useMemo(() => documents.filter((document) => selectedIds.includes(document.id)), [documents, selectedIds]);
  const visibleTools = active?.mime_type.startsWith("image/") ? tools.filter((item) => item.id === "merge") : tools;
  const hasConvertiblePendingFiles = pendingFiles.some(({ file }) => isImageFile(file) || isOfficeFile(file));
  const hasOfficePendingFiles = pendingFiles.some(({ file }) => isOfficeFile(file));
  const hasOnlyPdfPendingFiles = pendingFiles.length > 0 && pendingFiles.every(({ file }) => isPdfFile(file));
  const canMergePendingFiles = pendingFiles.length >= 2 && pendingFiles.every(({ file }) => isPdfFile(file) || isImageFile(file));

  async function loadDocuments() {
    setLoading(true);
    setLoadError("");
    try {
      const result = await api<{ documents: DocumentItem[] }>("/documents");
      setDocuments(result.documents);
      setActiveId((current) => result.documents.some((item) => item.id === current) ? current : "");
      setSelectedIds((current) => current.filter((id) => result.documents.some((item) => item.id === id)));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "L’API locale ne répond pas.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadDocuments(); }, []);

  useEffect(() => {
    if (active) {
      setPage(1);
      setPageOrder(Array.from({ length: active.page_count }, (_, index) => index + 1).join(","));
      setRanges(active.page_count ? `1-${active.page_count}` : "");
      if (active.mime_type.startsWith("image/")) setTool("merge");
    }
  }, [activeId]);

  function queueFiles(files: File[]) {
    const supported = files.filter((file) => isPdfFile(file) || isImageFile(file) || (actionMode === "convert" && isOfficeFile(file)));
    const availableSlots = Math.max(0, 12 - pendingFiles.length);
    const additions = supported.slice(0, availableSlots);
    if (additions.length) {
      setPendingFiles((current) => [...current, ...additions.map((file) => ({ id: crypto.randomUUID(), file }))]);
      setNotice("");
    }
    if (supported.length < files.length) {
      setNotice(actionMode === "merge" ? "La fusion accepte uniquement les PDF et les images." : "Format non pris en charge.");
    } else if (additions.length < supported.length) {
      setNotice("Tu peux sélectionner jusqu’à 12 fichiers à la fois.");
    }
  }

  function onFileInput(event: ChangeEvent<HTMLInputElement>) {
    queueFiles(Array.from(event.currentTarget.files || []));
    event.currentTarget.value = "";
  }

  async function importPendingFiles(mergeAfterUpload: boolean) {
    const queuedFiles = [...pendingFiles];
    if (!queuedFiles.length) return;
    if (mergeAfterUpload && queuedFiles.length < 2) {
      setNotice("Sélectionne au moins deux fichiers pour créer un PDF fusionné.");
      return;
    }

    setBusy("staging");
    setNotice("");
    const importedIds: string[] = [];
    try {
      for (const queued of queuedFiles) {
        const data = new FormData();
        data.append("file", queued.file);
        const result = await api<{ document: DocumentItem }>("/documents", { method: "POST", body: data });
        importedIds.push(result.document.id);
        setPendingFiles((current) => current.filter((item) => item.id !== queued.id));
      }

      if (mergeAfterUpload) {
        const result = await api<{ outputs: Output[] }>("/operations", {
          method: "POST",
          body: JSON.stringify({ operation: "merge", document_ids: importedIds }),
        });
        setNotice(`PDF créé : ${result.outputs[0]?.filename || "la fusion est prête"}.`);
      } else {
        setNotice("Fichier ajouté à la bibliothèque.");
      }
      await loadDocuments();
      setSelectedIds(importedIds);
    } catch (error) {
      if (importedIds.length) {
        await loadDocuments();
        setSelectedIds(importedIds);
      }
      setNotice(error instanceof Error ? error.message : "Import impossible.");
    } finally {
      setBusy("");
    }
  }

  async function convertPendingFiles() {
    const queuedFiles = [...pendingFiles];
    if (!queuedFiles.length) return;
    if (!queuedFiles.some(({ file }) => !isPdfFile(file))) {
      setNotice("Ces fichiers sont déjà au format PDF.");
      return;
    }

    setBusy("converting");
    setNotice("");
    const importedIds: string[] = [];
    let convertedCount = 0;
    try {
      for (const queued of queuedFiles) {
        const data = new FormData();
        data.append("file", queued.file);
        if (isPdfFile(queued.file)) {
          const result = await api<{ document: DocumentItem }>("/documents", { method: "POST", body: data });
          importedIds.push(result.document.id);
        } else {
          const result = await api<{ document: DocumentItem; output: Output }>("/convert", { method: "POST", body: data });
          importedIds.push(result.document.id);
          downloadOutput(result.output);
          convertedCount += 1;
        }
        setPendingFiles((current) => current.filter((item) => item.id !== queued.id));
      }

      setNotice(`${convertedCount} fichier${convertedCount > 1 ? "s" : ""} converti${convertedCount > 1 ? "s" : ""} en PDF. Téléchargement lancé.`);
      await loadDocuments();
      setSelectedIds(importedIds);
    } catch (error) {
      if (importedIds.length) {
        await loadDocuments();
        setSelectedIds(importedIds);
      }
      setNotice(error instanceof Error ? error.message : "Conversion impossible.");
    } finally {
      setBusy("");
    }
  }

  async function runOperation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ids = tool === "merge" ? selectedIds : active ? [active.id] : [];
    if (!ids.length || (tool === "merge" && ids.length < 2)) {
      setNotice(tool === "merge" ? "Sélectionne au moins deux PDF ou images." : "Choisis d’abord un document.");
      return;
    }
    setBusy(tool);
    setNotice("");
    try {
      const payload = {
        operation: tool,
        document_ids: ids,
        ranges,
        page_order: pageOrder.split(",").map((value) => Number(value.trim())).filter(Number.isFinite),
        rotation,
        text,
        terms: terms.split(/\n|,/).map((value) => value.trim()).filter(Boolean),
        language,
        page,
      };
      const result = await api<{ outputs: Output[] }>("/operations", { method: "POST", body: JSON.stringify(payload) });
      setNotice(`${result.outputs.length} version${result.outputs.length === 1 ? "" : "s"} créée${result.outputs.length === 1 ? "" : "s"}.`);
      await loadDocuments();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Transformation impossible.");
    } finally {
      setBusy("");
    }
  }

  async function createInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active) return;
    setBusy("signature");
    setInviteUrl("");
    try {
      const result = await api<{ invite_url: string }>(`/documents/${active.id}/signatures`, {
        method: "POST",
        body: JSON.stringify({ signer_email: signerEmail, page, x: signaturePosition.x, y: signaturePosition.y, width: 0.28, height: 0.08 }),
      });
      setInviteUrl(result.invite_url);
      setNotice("Lien d’invitation créé. Aucun courriel n’est envoyé automatiquement.");
      await loadDocuments();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Invitation impossible.");
    } finally {
      setBusy("");
    }
  }

  async function removeDocument(document: DocumentItem) {
    if (!window.confirm(`Supprimer l’original et toutes ses sorties : ${document.name} ?`)) return;
    setBusy("delete");
    try {
      await api(`/documents/${document.id}`, { method: "DELETE" });
      setNotice("Original et sorties supprimés. L’événement d’audit est conservé.");
      await loadDocuments();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Suppression impossible.");
    } finally {
      setBusy("");
    }
  }

  async function toggleAudit() {
    if (showAudit) { setShowAudit(false); return; }
    try {
      const result = await api<{ events: Record<string, unknown>[] }>("/audit");
      setAudit(result.events);
      setShowAudit(true);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Journal indisponible.");
    }
  }

  function placeSignature(event: DragEvent<HTMLDivElement>) {
    if (signatureMode) {
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = Math.max(0, Math.min(0.72, (event.clientX - bounds.left) / bounds.width - 0.14));
      const y = Math.max(0, Math.min(0.92, (event.clientY - bounds.top) / bounds.height - 0.04));
      setSignaturePosition({ x, y });
    }
  }

  async function copyInvite() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Presse-papiers indisponible.");
      await navigator.clipboard.writeText(inviteUrl);
      setNotice("Lien d’invitation copié.");
    } catch {
      setNotice(`Copie indisponible dans ce navigateur. Lien : ${inviteUrl}`);
    }
  }

  const previewStyle = {
    left: `${signaturePosition.x * 100}%`, top: `${signaturePosition.y * 100}%`,
  } as CSSProperties;

  return (
      <div className="studio-content">
        <section className="low-stakes" role="note">
          <span className="warning-mark">!</span>
          <p><strong>Usage à faible enjeu uniquement.</strong> Ce stockage et ces signatures simples ne conviennent pas aux documents réglementés, juridiques critiques ou sensibles.</p>
        </section>

        <div className="page-title-row">
          <div><div className="eyebrow"><span className="eyebrow-line"></span>ESPACE PRIVÉ · STOCKAGE LOCAL</div><h1>PDF <em>Studio</em></h1><p className="subtitle">Tes originaux restent intacts. Chaque transformation crée une nouvelle version.</p></div>
          <div className="page-heading-actions">
            <a className="export-button" href="/pdf/api/backup" download>Exporter la sauvegarde <span aria-hidden="true">↓</span></a>
            <button className="audit-button" type="button" onClick={() => void toggleAudit()}>{showAudit ? "Fermer le journal" : "Journal d’audit"}</button>
          </div>
        </div>

        {notice && <div className="notice" role="status"><span>{notice}</span><button aria-label="Effacer le message" onClick={() => setNotice("")}>×</button></div>}
        {loadError && <div className="error-panel" role="alert"><div><strong>Connexion locale indisponible</strong><p>{loadError}</p><small>Vérifie que les services PDF Studio sont démarrés.</small></div><button className="outline-button" onClick={() => void loadDocuments()}>Réessayer</button></div>}

        {showAudit && <section className="audit-panel"><div className="section-head"><div><p className="kicker">JOURNAL APPEND-ONLY</p><h2>Événements récents</h2></div><span className="muted">{audit.length} entrées</span></div>
          {audit.length ? <div className="audit-list">{audit.map((entry) => <div className="audit-row" key={String(entry.id)}><time>{new Date(String(entry.occurred_at)).toLocaleString("fr-FR")}</time><strong>{String(entry.event_type)}</strong><code>{entry.document_hash ? shortenHash(String(entry.document_hash)) : "—"}</code></div>)}</div> : <p className="muted">Aucun événement pour le moment.</p>}
        </section>}

        <div className="workbench">
          <aside className="library-pane">
            <div className="section-head library-heading"><div><p className="kicker">BIBLIOTHÈQUE</p><h2>Documents <span>{documents.length}</span></h2></div><button className="refresh-button" type="button" title="Actualiser" onClick={() => void loadDocuments()}>↻</button></div>
            {loading ? <div className="loading-state"><span className="spinner"></span>Chargement de la bibliothèque</div> : documents.length === 0 ? <div className="empty-library"><span>⌁</span><strong>Rien ici pour l’instant</strong><p>Ajoute des PDF ou des images pour commencer. Ils seront conservés dans ton dossier local.</p></div> : <div className="document-list">{documents.map((document) => <article className={`document-row${activeId === document.id ? " is-active" : ""}`} key={document.id}>
                <input className="select-document" type="checkbox" aria-label={`Sélectionner ${document.name} pour fusion`} disabled={document.mime_type !== "application/pdf" && !document.mime_type.startsWith("image/")} checked={selectedIds.includes(document.id)} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...current, document.id] : current.filter((id) => id !== document.id))} />
                <button className="document-select" type="button" onClick={() => setActiveId(document.id)}><span className="pdf-badge">{document.mime_type.startsWith("image/") ? fileExtension(document.name) : document.mime_type === "application/pdf" ? "PDF" : "DOC"}</span><span className="document-copy"><strong title={document.name}>{document.name}</strong><small>{document.page_count || "—"} pages · {formatDate(document.created_at)}</small></span></button>
              <a className="download-original" href={`/pdf/api${document.download_url}`} title="Télécharger l’original" aria-label={`Télécharger l’original ${document.name}`}>↓</a>
            </article>)}</div>}
            <div className="storage-note"><strong>Conservation automatique</strong><span>Fichiers supprimés après 30 jours. Télécharge ou exporte une sauvegarde avant expiration.</span></div>
          </aside>

          <section className="editor-pane">
            <div className="editor-heading"><div><p className="kicker">ATELIER PDF</p><h2>{active ? active.name : "Préparer un document"}</h2></div>{active && <button className="delete-button icon-button" type="button" title="Supprimer l’original" aria-label={`Supprimer ${active.name}`} disabled={Boolean(busy)} onClick={() => void removeDocument(active)}><Trash2 size={16} aria-hidden="true" /></button>}</div>

            <section className="action-mode" aria-label="Action à effectuer">
              <p>Que veux-tu faire ?</p>
              <div className="action-mode-options" role="radiogroup" aria-label="Mode de traitement">
                <button type="button" role="radio" aria-checked={actionMode === "convert"} className={actionMode === "convert" ? "active" : ""} onClick={() => setActionMode("convert")}><FileText size={16} aria-hidden="true" /><span>Convertir</span></button>
                <button type="button" role="radio" aria-checked={actionMode === "merge"} className={actionMode === "merge" ? "active" : ""} onClick={() => setActionMode("merge")}><Combine size={16} aria-hidden="true" /><span>Fusionner</span></button>
              </div>
            </section>

            <label className={`center-drop-zone${active ? " compact" : ""}${isDragging ? " is-dragging" : ""}`} onDragOver={(event) => { event.preventDefault(); setIsDragging(true); }} onDragLeave={() => setIsDragging(false)} onDrop={(event) => { event.preventDefault(); setIsDragging(false); queueFiles(Array.from(event.dataTransfer.files)); }}>
              <input type="file" multiple accept={actionMode === "convert" ? "application/pdf,.pdf,.jpg,.jpeg,.png,.tif,.tiff,.bmp,.doc,.docx,.odt,.odp,.ods,.ppt,.pptx,.rtf,.xls,.xlsx" : "application/pdf,.pdf,.jpg,.jpeg,.png,.tif,.tiff,.bmp"} onChange={onFileInput} />
              <span className="center-drop-icon"><Upload size={22} aria-hidden="true" /></span>
              <span className="center-drop-copy"><strong>{isDragging ? "Dépose les fichiers" : actionMode === "convert" ? "Choisis les fichiers à convertir" : "Choisis les fichiers à fusionner"}</strong><small>{actionMode === "convert" ? "Images et fichiers Office vers PDF · 100 Mo par fichier" : "PDF et images · 100 Mo par fichier"}</small></span>
              <span className="center-drop-browse">Parcourir</span>
            </label>

            {pendingFiles.length > 0 && <section className="pending-files central-pending-files" aria-label="Fichiers sélectionnés">
              <div className="pending-files-heading"><span>{pendingFiles.length} fichier{pendingFiles.length > 1 ? "s" : ""} prêt{pendingFiles.length > 1 ? "s" : ""}</span><small>Retire ceux que tu ne veux pas garder.</small></div>
              <div className="pending-file-list">{pendingFiles.map(({ id, file }) => {
                const isImage = isImageFile(file);
                const FileIcon = isImage ? FileImage : FileText;
                return <article className="pending-file-row" key={id}>
                  <span className={`pending-file-type${isImage ? " image" : ""}`}><FileIcon size={16} aria-hidden="true" /></span>
                  <span className="pending-file-copy"><strong title={file.name}>{file.name}</strong><small>{fileExtension(file.name)} · {formatBytes(file.size)}</small></span>
                  <button className="pending-file-remove" type="button" title={`Retirer ${file.name}`} aria-label={`Retirer ${file.name}`} onClick={() => setPendingFiles((current) => current.filter((item) => item.id !== id))}><Trash2 size={16} aria-hidden="true" /></button>
                </article>;
              })}</div>
              <div className="pending-file-actions">
                {actionMode === "convert" && hasOnlyPdfPendingFiles && <button className="merge-files-button" type="button" disabled={Boolean(busy)} onClick={() => void importPendingFiles(false)}><Upload size={15} aria-hidden="true" />{busy === "staging" ? "Import en cours…" : "Ajouter à la bibliothèque"}</button>}
                {actionMode === "convert" && hasConvertiblePendingFiles && <button className="convert-files-button" type="button" disabled={Boolean(busy)} onClick={() => void convertPendingFiles()}><FileText size={16} aria-hidden="true" />{busy === "converting" ? "Conversion en cours…" : "Convertir en PDF"}</button>}
                {actionMode === "merge" && <button className="merge-files-button" type="button" disabled={Boolean(busy) || !canMergePendingFiles} title={canMergePendingFiles ? "Fusionner les fichiers sélectionnés en un PDF" : "Sélectionne au moins deux PDF ou images"} onClick={() => void importPendingFiles(true)}><Combine size={16} aria-hidden="true" />{busy === "staging" ? "Fusion en cours…" : "Fusionner en PDF"}</button>}
              </div>
              {actionMode === "merge" && pendingFiles.length < 2 && <small className="pending-file-hint">Ajoute au moins deux PDF ou images pour les fusionner.</small>}
              {actionMode === "merge" && hasOfficePendingFiles && <small className="pending-file-hint">Les fichiers Office ne sont acceptés qu’en mode conversion.</small>}
            </section>}

            {active ? <>
              {active.warnings.length > 0 && <details className="warning-details"><summary>À vérifier avant transformation <span>{active.warnings.length}</span></summary><ul>{active.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></details>}
              <div className="preview-layout">
                <div className="preview-wrap" onClick={placeSignature} title="Clique sur la page pour placer le champ de signature">
                  {active.page_count > 0 ? <img className="page-preview" src={`/pdf/api/documents/${active.id}/pages/${page}/preview`} alt={`Aperçu de la page ${page}`} /> : <div className="preview-unavailable">Aperçu indisponible pour ce PDF chiffré.</div>}
                  {active.page_count > 0 && signatureMode && <div className="signature-preview" style={previewStyle}>Signature</div>}
                  {active.page_count > 1 && <div className="page-navigation"><button type="button" disabled={page <= 1} onClick={(event) => { event.stopPropagation(); setPage((value) => Math.max(1, value - 1)); }}>←</button><span>Page {page} / {active.page_count}</span><button type="button" disabled={page >= active.page_count} onClick={(event) => { event.stopPropagation(); setPage((value) => Math.min(active.page_count, value + 1)); }}>→</button></div>}
                </div>
                <div className="document-meta"><span className="meta-label">ORIGINAL IMMUTABLE</span><code>{shortenHash(active.sha256)}</code><a href={`/pdf/api${active.download_url}`} className="original-link">Télécharger l’original ↗</a><span className="expiry-date">Expire le {formatDate(active.expires_at)}</span></div>
              </div>

              <div className="tool-section">
                <div className="section-head"><div><p className="kicker">TRANSFORMATIONS</p><h3>Choisir une opération</h3></div><span className="muted">Sorties versionnées</span></div>
                <div className="tool-tabs" role="tablist" aria-label="Opérations PDF">{visibleTools.map((item) => <button key={item.id} type="button" role="tab" aria-selected={tool === item.id} className={tool === item.id ? "active" : ""} onClick={() => setTool(item.id)}>{item.label}</button>)}</div>
                <form className="operation-form" onSubmit={runOperation}>
                  {tool === "merge" && <div className="field-note">Coche au moins deux PDF ou images dans la bibliothèque. L’ordre de sélection détermine l’ordre des pages.</div>}
                  {tool === "split" && <label className="field">Plages à extraire <input value={ranges} onChange={(event) => setRanges(event.target.value)} placeholder="1-3;4-6" /><small>Sépare les fichiers par « ; », les pages par « , ».</small></label>}
                  {tool === "reorder" && <label className="field">Nouvel ordre des pages <input value={pageOrder} onChange={(event) => setPageOrder(event.target.value)} placeholder="3,1,2" /><small>Chaque numéro de page apparaît une seule fois.</small></label>}
                  {tool === "rotate" && <label className="field">Rotation <select value={rotation} onChange={(event) => setRotation(Number(event.target.value))}><option value={90}>90° horaire</option><option value={180}>180°</option><option value={270}>270° horaire</option></select><small>Appliquée à toutes les pages.</small></label>}
                  {tool === "watermark" && <label className="field">Texte du filigrane <input value={text} onChange={(event) => setText(event.target.value)} maxLength={150} placeholder="CONFIDENTIEL" /></label>}
                  {tool === "redact" && <label className="field">Texte exact à caviarder <textarea value={terms} onChange={(event) => setTerms(event.target.value)} maxLength={1000} placeholder="Un terme par ligne" rows={3} /><small>Le contenu trouvé est retiré de la nouvelle version. L’original reste intact.</small></label>}
                  {tool === "ocr" && <label className="field">Langues OCR <select value={language} onChange={(event) => setLanguage(event.target.value)}><option value="eng+fra">Français + anglais</option><option value="fra">Français</option><option value="eng">Anglais</option></select><small>OCR local avec Tesseract.</small></label>}
                  {tool === "annotate" && <label className="field">Note de page <textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={500} placeholder="Écrire une annotation" rows={2} /><small>Ajoutée à la page affichée.</small></label>}
                  <button className="run-button" type="submit" disabled={Boolean(busy) || loading || (tool === "merge" && selectedIds.length < 2)}>{busy === tool ? <><span className="spinner light"></span>Traitement…</> : tool === "merge" ? `Fusionner ${selectedIds.length} fichiers en PDF` : `Créer la version · ${tools.find((item) => item.id === tool)?.label}`}</button>
                </form>
              </div>

              <details className="signature-section" onToggle={(event) => setSignatureMode(event.currentTarget.open)}><summary><span><p className="kicker">SIGNATURE SIMPLE</p><strong>Placer un champ et inviter</strong></span><span className="expand-mark">+</span></summary>
                <div className="signature-content"><p>Le champ encadré dans l’aperçu suit la position choisie. Clique sur la page pour le déplacer. Le lien est local et doit être transmis manuellement.</p>
                  <form className="signature-form" onSubmit={createInvite}><label className="field">Courriel du signataire<input type="email" required value={signerEmail} onChange={(event) => setSignerEmail(event.target.value)} placeholder="signataire@exemple.fr" /></label><div className="position-fields"><label className="field">X %<input type="number" min="0" max="72" value={Math.round(signaturePosition.x * 100)} onChange={(event) => setSignaturePosition((current) => ({ ...current, x: Math.min(0.72, Math.max(0, Number(event.target.value) / 100)) }))} /></label><label className="field">Y %<input type="number" min="0" max="92" value={Math.round(signaturePosition.y * 100)} onChange={(event) => setSignaturePosition((current) => ({ ...current, y: Math.min(0.92, Math.max(0, Number(event.target.value) / 100)) }))} /></label></div><button className="outline-button" type="submit" disabled={Boolean(busy) || active.page_count === 0}>{busy === "signature" ? "Création…" : "Créer le lien d’invitation"}</button></form>
                  {inviteUrl && <div className="invite-result"><code>{inviteUrl}</code><button type="button" onClick={() => void copyInvite()}>Copier le lien</button></div>}
                  <div className="signature-warning">Signature manuscrite ou qualifiée non fournie. Consentement horodaté, PDF final scellé par empreinte SHA-256. Ne pas utiliser pour un acte réglementé.</div>
                </div>
              </details>

              <section className="outputs-section"><div className="section-head"><div><p className="kicker">HISTORIQUE</p><h3>Versions créées</h3></div><span className="muted">{active.outputs.length} sorties</span></div>
                {active.outputs.length ? <div className="output-list">{active.outputs.map((output) => <div className="output-row" key={output.id}><span className="version-number">v{String(output.revision).padStart(3, "0")}</span><span className="output-copy"><strong>{output.filename || output.operation}</strong><code>SHA-256 · {shortenHash(output.sha256)}</code></span><a className="output-download" href={`/pdf/api${output.download_url}`} download aria-label={`Télécharger ${output.filename || output.operation}`} title="Télécharger la sortie">↓</a></div>)}</div> : <div className="no-outputs">Les nouvelles versions apparaîtront ici. L’original ne sera jamais modifié.</div>}
              </section>
            </> : pendingFiles.length === 0 ? <div className="editor-empty"><span className="welcome-glyph">PDF</span><h2>Aucun document ouvert</h2></div> : null}
          </section>
        </div>
        <footer className="footer-line"><span>PDF Studio · stockage local</span><span>Pas de compte · pas de télémétrie · pas d’envoi à un fournisseur</span></footer>
      </div>
  );
}