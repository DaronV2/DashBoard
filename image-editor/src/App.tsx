import {
  ArrowDownToLine,
  FlipHorizontal2,
  FlipVertical2,
  FileImage,
  Grid2X2,
  ImagePlus,
  RotateCcw,
  RotateCw,
  FileText,
  Undo2,
  Redo2,
  WandSparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from "react";
import {
  DEFAULT_EDIT,
  commitEdit,
  createHistory,
  outputDimensions,
  redoEdit,
  undoEdit,
  validateImageDimensions,
  validateImageFile,
  type EditAction,
  type EditHistory,
} from "./model";

interface OpenImage {
  bitmap: ImageBitmap;
  name: string;
  width: number;
  height: number;
}

type ExportFormat = "image/png" | "image/jpeg" | "image/webp";

const EXPORTS: { type: ExportFormat; label: string; extension: string }[] = [
  { type: "image/png", label: "PNG", extension: "png" },
  { type: "image/jpeg", label: "JPEG", extension: "jpg" },
  { type: "image/webp", label: "WebP", extension: "webp" },
];

function renderImage(
  canvas: HTMLCanvasElement,
  image: OpenImage,
  edit: EditHistory["present"],
) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas n’est pas disponible dans ce navigateur.");
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.filter = `${edit.grayscale ? "grayscale(1) " : ""}brightness(${edit.brightness}%)`;
  const dimensions = outputDimensions(image.width, image.height, edit.rotation);
  const scale = Math.min(canvas.width / dimensions.width, canvas.height / dimensions.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((edit.rotation * Math.PI) / 180);
  context.scale(scale * (edit.flipX ? -1 : 1), scale * (edit.flipY ? -1 : 1));
  context.drawImage(image.bitmap, -image.width / 2, -image.height / 2);
  context.filter = "none";
  context.setTransform(1, 0, 0, 1, 0, 0);
}

function renderExport(image: OpenImage, edit: EditHistory["present"], type: ExportFormat): Promise<Blob> {
  const output = document.createElement("canvas");
  const size = outputDimensions(image.width, image.height, edit.rotation);
  output.width = size.width;
  output.height = size.height;
  const context = output.getContext("2d");
  if (!context) return Promise.reject(new Error("Impossible de préparer l’export dans ce navigateur."));
  if (type === "image/jpeg") {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, output.width, output.height);
  }
  context.filter = `${edit.grayscale ? "grayscale(1) " : ""}brightness(${edit.brightness}%)`;
  context.translate(output.width / 2, output.height / 2);
  context.rotate((edit.rotation * Math.PI) / 180);
  context.scale(edit.flipX ? -1 : 1, edit.flipY ? -1 : 1);
  context.drawImage(image.bitmap, -image.width / 2, -image.height / 2);
  return new Promise((resolve, reject) => {
    output.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Le navigateur n’a pas pu encoder l’image."));
    }, type, 0.92);
  });
}

function App() {
  const fileInput = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<OpenImage | null>(null);
  const [image, setImage] = useState<OpenImage | null>(null);
  const [history, setHistory] = useState<EditHistory>(() => createHistory());
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState("Importe une image pour commencer. Elle reste dans ce navigateur.");
  const [messageKind, setMessageKind] = useState<"info" | "success" | "error">("info");
  const [exporting, setExporting] = useState(false);
  const [profile, setProfile] = useState({ name: "Espace local", email: "Administrateur" });
  const edit = history.present;
  const outputSize = image ? outputDimensions(image.width, image.height, edit.rotation) : null;

  useEffect(() => {
    let active = true;
    fetch("/auth/status", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("État de session indisponible.");
        if (!response.headers.get("content-type")?.includes("application/json")) return null;
        return response.json();
      })
      .then((status: { user?: { name?: string; email?: string } | null } | null) => {
        if (!active || !status?.user) return;
        const name = status.user.name?.trim();
        const email = status.user.email?.trim();
        setProfile({
          name: name || email || "Compte Google",
          email: email || "Compte connecté",
        });
      })
      .catch((error: unknown) => {
        if (active) console.error("Impossible de charger le profil Orbit :", error);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!image || !canvasRef.current) return;
    try {
      renderImage(canvasRef.current, image, edit);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Impossible d’afficher cette image.");
      setMessageKind("error");
    }
  }, [image, edit]);

  const importFile = useCallback(async (file?: File) => {
    if (!file) return;
    const fileError = validateImageFile(file);
    if (fileError) {
      setMessage(fileError);
      setMessageKind("error");
      return;
    }

    setBusy(true);
    setMessage(`Ouverture de ${file.name}…`);
    setMessageKind("info");
    try {
      const bitmap = await createImageBitmap(file);
      const dimensionError = validateImageDimensions(bitmap.width, bitmap.height);
      if (dimensionError) {
        bitmap.close();
        throw new Error(dimensionError);
      }
      imageRef.current?.bitmap.close();
      const nextImage = { bitmap, name: file.name, width: bitmap.width, height: bitmap.height };
      imageRef.current = nextImage;
      setImage(nextImage);
      setHistory(createHistory(DEFAULT_EDIT));
      setMessage(`${file.name} est prête. L’image n’a pas quitté ton appareil.`);
      setMessageKind("success");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Impossible d’ouvrir cette image.");
      setMessageKind("error");
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }, []);

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    void importFile(event.target.files?.[0]);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    void importFile(event.dataTransfer.files[0]);
  };

  const apply = (action: EditAction) => setHistory((current) => commitEdit(current, action));
  const undo = () => setHistory((current) => undoEdit(current));
  const redo = () => setHistory((current) => redoEdit(current));

  useEffect(() => {
    const handleKeys = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select, [contenteditable=true]")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
        event.preventDefault();
        fileInput.current?.click();
      }
    };
    window.addEventListener("keydown", handleKeys);
    return () => window.removeEventListener("keydown", handleKeys);
  }, []);

  const exportImage = async (type: ExportFormat) => {
    if (!image || exporting) return;
    setExporting(true);
    try {
      const blob = await renderExport(image, edit, type);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const extension = EXPORTS.find((format) => format.type === type)?.extension || "png";
      const baseName = image.name.replace(/\.[^.]+$/, "") || "image";
      link.href = url;
      link.download = `${baseName}-edited.${extension}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(`Image exportée en ${extension.toUpperCase()}.`);
      setMessageKind("success");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "L’export a échoué.");
      setMessageKind("error");
    } finally {
      setExporting(false);
    }
  };

  const onBrightnessKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") event.currentTarget.blur();
  };

  return (
    <div className="editor-shell">
      <aside className="orbit-sidebar">
        <a className="orbit-brand" href="/" aria-label="Orbit, accueil">
          <span className="orbit-brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
          <span>orbit<span className="orbit-brand-period">.</span></span>
        </a>
        <p className="orbit-workspace-label">ESPACE DE TRAVAIL</p>
        <a className="orbit-workspace-switch" href="/" aria-label="Retour à l’espace Orbit">
          <span className="orbit-workspace-avatar">{profile.name.slice(0, 1).toLocaleUpperCase("fr")}</span>
          <span className="orbit-workspace-copy"><strong>Mon espace</strong><small>Plan personnel</small></span>
          <span className="orbit-chevron" aria-hidden="true">⌄</span>
        </a>
        <nav className="orbit-navigation" aria-label="Navigation principale">
          <a className="orbit-nav-link" href="/#overview"><Grid2X2 size={16} aria-hidden="true" />Vue d’ensemble</a>
          <a className="orbit-nav-link" href="/#applications"><FileImage size={16} aria-hidden="true" />Applications</a>
          <a className="orbit-nav-link" href="/pdf" title="Ouvrir PDF Studio"><FileText size={16} aria-hidden="true" />PDF Studio<span className="orbit-nav-tag">LOCAL</span></a>
          <a className="orbit-nav-link active" href="/image-editor/" aria-current="page"><WandSparkles size={16} aria-hidden="true" />Éditeur image</a>
        </nav>
        <div className="orbit-sidebar-bottom">
          <div className="orbit-help-card">
            <span className="orbit-help-star" aria-hidden="true">✦</span>
            <strong>Atelier privé</strong>
            <p>Tes images sont traitées localement dans ce navigateur.</p>
            <span className="orbit-help-label">AUCUN ENVOI DE FICHIER</span>
          </div>
          <div className="orbit-user-profile">
            <span className="orbit-profile-avatar">{profile.name.slice(0, 1).toLocaleUpperCase("fr")}</span>
            <span className="orbit-profile-copy"><strong>{profile.name}</strong><small>{profile.email}</small></span>
            <a className="orbit-logout-link" href="/auth/logout" aria-label="Se déconnecter" title="Se déconnecter">↪</a>
          </div>
        </div>
      </aside>

      <main className="editor-main">
        <header className="orbit-topbar">
          <div className="orbit-breadcrumbs"><a href="/">Espace de travail</a><span>/</span><strong>Éditeur image</strong></div>
          <div className="orbit-topbar-actions">
            <span className="orbit-live"><i />Traitement local</span>
            <span className="orbit-topbar-avatar">{profile.name.slice(0, 1).toLocaleUpperCase("fr")}</span>
          </div>
        </header>

        <section className="editor-content">
          <div className="editor-page-heading">
            <div>
              <p className="editor-eyebrow"><span /> TON ATELIER CRÉATIF</p>
              <h1>Éditeur <span>image</span></h1>
              <p className="editor-subtitle">Importe, transforme et exporte — tes fichiers restent sur ton appareil.</p>
            </div>
            <span className="editor-privacy-badge"><i /> PRIVÉ PAR CONCEPTION</span>
          </div>

      <section className="editor-toolbar" aria-label="Outils d’édition">
        <div className="tool-group">
          <button className="tool-button import-button" type="button" onClick={() => fileInput.current?.click()} disabled={busy}>
            <ImagePlus size={17} aria-hidden="true" />Importer une image
          </button>
          <input
            ref={fileInput}
            className="visually-hidden"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Fichier image à importer"
            onChange={onFileChange}
          />
          <span className="toolbar-divider" />
          <button className="tool-button" type="button" aria-label="Annuler" title="Annuler (Ctrl+Z)" disabled={!history.past.length || busy} onClick={undo}><Undo2 size={17} />Annuler</button>
          <button className="tool-button icon-only" type="button" aria-label="Rétablir" title="Rétablir (Ctrl+Shift+Z)" disabled={!history.future.length || busy} onClick={redo}><Redo2 size={17} /></button>
        </div>
        <div className="tool-group transform-tools">
          <button className="tool-button icon-only" type="button" aria-label="Tourner à gauche" title="Tourner à gauche" disabled={!image || busy} onClick={() => apply({ type: "rotate", degrees: -90 })}><RotateCcw size={17} /></button>
          <button className="tool-button icon-only" type="button" aria-label="Tourner à droite" title="Tourner à droite" disabled={!image || busy} onClick={() => apply({ type: "rotate", degrees: 90 })}><RotateCw size={17} /></button>
          <button className="tool-button icon-only" type="button" aria-label="Retourner horizontalement" title="Retourner horizontalement" disabled={!image || busy} onClick={() => apply({ type: "flip-x" })}><FlipHorizontal2 size={17} /></button>
          <button className="tool-button icon-only" type="button" aria-label="Retourner verticalement" title="Retourner verticalement" disabled={!image || busy} onClick={() => apply({ type: "flip-y" })}><FlipVertical2 size={17} /></button>
          <button className={`tool-button ${edit.grayscale ? "selected" : ""}`} type="button" aria-pressed={edit.grayscale} disabled={!image || busy} onClick={() => apply({ type: "grayscale" })}>N&B</button>
          <button className="tool-button" type="button" disabled={!image || busy} onClick={() => apply({ type: "reset" })}>Réinitialiser</button>
          <label className="brightness-control">
            <span>Luminosité {edit.brightness}%</span>
            <input
              type="range"
              min="50"
              max="150"
              step="1"
              value={edit.brightness}
              aria-label="Luminosité"
              disabled={!image || busy}
              onChange={(event) => apply({ type: "brightness", value: Number(event.currentTarget.value) })}
              onKeyDown={onBrightnessKeyDown}
            />
          </label>
        </div>
        <div className="tool-group export-tools" aria-label="Exporter l’image">
          {EXPORTS.map(({ type, label }) => (
            <button key={type} className="export-button" type="button" aria-label={`Exporter en ${label}`} disabled={!image || exporting || busy} onClick={() => void exportImage(type)}>
              {exporting ? "…" : <><ArrowDownToLine size={15} aria-hidden="true" />{label}</>}
            </button>
          ))}
        </div>
      </section>

      <section
        className={`workspace ${dragging ? "drag-active" : ""} ${image ? "has-image" : ""}`}
        aria-label="Espace de travail image"
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        {image ? (
          <div className="canvas-wrap">
            <canvas ref={canvasRef} width={1200} height={760} aria-label={`Aperçu de ${image.name}`} />
          </div>
        ) : (
          <button className="dropzone" type="button" onClick={() => fileInput.current?.click()} disabled={busy}>
            <span className="drop-icon"><ImagePlus size={26} aria-hidden="true" /></span>
            <strong>{busy ? "Ouverture de l’image…" : "Dépose une image ici"}</strong>
            <span>ou clique pour parcourir tes fichiers</span>
            <small>PNG, JPEG ou WebP · jusqu’à 25 Mo et 40 mégapixels</small>
          </button>
        )}
      </section>

      <footer className="editor-footer">
        <p role="status" aria-live="polite" className={`status-message ${messageKind}`}>{message}</p>
        <div className="image-meta">
          {image && <><span className="file-name" title={image.name}>{image.name}</span><span>{image.width} × {image.height} px</span><span>Sortie : {outputSize?.width} × {outputSize?.height} px</span></>}
          {!image && <span>Ouvrir une nouvelle image à tout moment avec Ctrl+O</span>}
        </div>
        <span className="privacy-note">Les images restent dans la mémoire de cet onglet.</span>
      </footer>
        </section>
      </main>
    </div>
  );
}

export default App;
