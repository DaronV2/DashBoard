from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import zipfile
from contextlib import asynccontextmanager
from contextlib import suppress
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

import fitz
import ocrmypdf
import pikepdf
import psycopg
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

DATABASE_URL = os.environ.get("DATABASE_URL", "")
DATA_DIR = Path(os.environ.get("DATA_DIR", "./data")).resolve()
ORIGINALS_DIR = DATA_DIR / "originals"
OUTPUTS_DIR = DATA_DIR / "outputs"
TMP_DIR = DATA_DIR / "tmp"
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
DOCUMENT_TTL_DAYS = 30
OFFICE_EXTENSIONS = {".doc", ".docx", ".odt", ".odp", ".ods", ".ppt", ".pptx", ".rtf", ".xls", ".xlsx"}
IMAGE_FILETYPES = {".bmp": "bmp", ".jpg": "jpeg", ".jpeg": "jpeg", ".png": "png", ".tif": "tiff", ".tiff": "tiff"}
OPERATIONS = {"merge", "split", "reorder", "rotate", "compress", "watermark", "redact", "ocr", "annotate"}


class OperationRequest(BaseModel):
    operation: Literal["merge", "split", "reorder", "rotate", "compress", "watermark", "redact", "ocr", "annotate"]
    document_ids: list[str] = Field(min_length=1, max_length=12)
    pages: list[int] = Field(default_factory=list, max_length=5000)
    page_order: list[int] = Field(default_factory=list, max_length=5000)
    ranges: str = Field(default="", max_length=2000)
    rotation: int = 90
    text: str = Field(default="", max_length=500)
    terms: list[str] = Field(default_factory=list, max_length=30)
    language: str = "eng+fra"
    page: int = 1
    x: float = 0.5
    y: float = 0.5


class SignatureFieldRequest(BaseModel):
    signer_email: str = Field(min_length=5, max_length=254)
    page: int = Field(ge=1)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(default=0.28, gt=0, le=1)
    height: float = Field(default=0.08, gt=0, le=1)


class ConsentRequest(BaseModel):
    signer_name: str = Field(min_length=2, max_length=120)
    consent: bool


def connect() -> psycopg.Connection:
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL n'est pas configurée.")
    return psycopg.connect(DATABASE_URL, row_factory=dict_row)


def initialize_database() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    schema = """
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, mime_type TEXT NOT NULL,
      original_path TEXT NOT NULL, original_sha256 TEXT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0, warnings JSONB NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL,
      deleted_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS operations (
      id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id),
      revision INTEGER NOT NULL, operation TEXT NOT NULL, output_path TEXT,
      output_sha256 TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      delivery_outcome TEXT NOT NULL DEFAULT 'ready', metadata JSONB NOT NULL DEFAULT '{}',
      UNIQUE(document_id, revision)
    );
    CREATE TABLE IF NOT EXISTS events (
      id BIGSERIAL PRIMARY KEY, occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      event_type TEXT NOT NULL, document_id TEXT, document_hash TEXT,
      operation_id TEXT, details JSONB NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS signature_invites (
      id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id),
      token_hash TEXT NOT NULL UNIQUE, signer_email TEXT NOT NULL, page INTEGER NOT NULL,
      x DOUBLE PRECISION NOT NULL, y DOUBLE PRECISION NOT NULL,
      width DOUBLE PRECISION NOT NULL, height DOUBLE PRECISION NOT NULL,
      signer_name TEXT, consent_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ
    );
    CREATE OR REPLACE FUNCTION pdf_events_are_immutable() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'events are append-only'; END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS events_no_mutation ON events;
    CREATE TRIGGER events_no_mutation BEFORE UPDATE OR DELETE ON events
      FOR EACH ROW EXECUTE FUNCTION pdf_events_are_immutable();
    """
    with connect() as connection:
        connection.execute(schema)
    expire_documents()


def add_event(
    connection: psycopg.Connection,
    event_type: str,
    document_id: str | None = None,
    document_hash: str | None = None,
    operation_id: str | None = None,
    details: dict | None = None,
) -> None:
    connection.execute(
        "INSERT INTO events(event_type, document_id, document_hash, operation_id, details) VALUES (%s, %s, %s, %s, %s)",
        (event_type, document_id, document_hash, operation_id, Jsonb(details or {})),
    )


def safe_filename(value: str) -> str:
    leaf = value.replace("\\", "/").split("/")[-1]
    cleaned = re.sub(r"[^A-Za-z0-9._ -]", "_", leaf).strip(" .")
    cleaned = re.sub(r"\s+", " ", cleaned)[:120]
    return cleaned or "document.pdf"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def inspect_pdf(data: bytes) -> tuple[int, list[str]]:
    warnings: list[str] = []
    try:
        with pikepdf.open(io.BytesIO(data), password="") as pdf:
            count = len(pdf.pages)
            if pdf.is_encrypted:
                warnings.append("PDF chiffré : les transformations peuvent supprimer ou modifier le chiffrement.")
            has_fonts = any(page.obj.get("/Resources", {}).get("/Font") for page in pdf.pages)
            if has_fonts:
                warnings.append("Les polices et leur rendu peuvent changer lors d'une réécriture ou conversion du PDF.")
            form = pdf.Root.get("/AcroForm")
            if form and form.get("/Fields"):
                warnings.append("Ce PDF contient des champs de formulaire ; certaines opérations peuvent les altérer.")

                def has_signature(fields) -> bool:
                    return any(field.get("/FT") == "/Sig" or has_signature(field.get("/Kids", [])) for field in fields)

                if has_signature(form["/Fields"]):
                    warnings.append("Une signature numérique est présente ; toute transformation invalidera probablement sa validation.")
            return count, warnings
    except pikepdf.PasswordError:
        return 0, ["PDF chiffré ou protégé : il est conservé tel quel, mais les opérations nécessitent un fichier déverrouillé."]
    except (pikepdf.PdfError, ValueError) as error:
        raise HTTPException(422, "Le fichier ne semble pas être un PDF valide.") from error


def get_document(document_id: str) -> dict:
    with connect() as connection:
        record = connection.execute(
            "SELECT * FROM documents WHERE id = %s AND deleted_at IS NULL", (document_id,)
        ).fetchone()
    if not record:
        raise HTTPException(404, "Document introuvable ou supprimé.")
    return record


def document_payload(record: dict) -> dict:
    with connect() as connection:
        outputs = connection.execute(
            "SELECT id, revision, operation, output_sha256, created_at, delivery_outcome, metadata "
            "FROM operations WHERE document_id = %s AND output_path IS NOT NULL ORDER BY revision DESC",
            (record["id"],),
        ).fetchall()
    return {
        "id": record["id"], "name": record["name"], "mime_type": record["mime_type"],
        "sha256": record["original_sha256"], "page_count": record["page_count"],
        "warnings": record["warnings"], "created_at": record["created_at"].isoformat(),
        "expires_at": record["expires_at"].isoformat(), "download_url": f"/documents/{record['id']}/download",
        "preview_url": f"/documents/{record['id']}/pages/1/preview", "outputs": [
            {
                **output,
                "sha256": output["output_sha256"],
                "filename": output["metadata"].get("filename"),
                "created_at": output["created_at"].isoformat(),
                "download_url": f"/operations/{output['id']}/download",
            }
            for output in outputs
        ],
    }


def store_document(name: str, mime_type: str, content: bytes) -> dict:
    safe_name = safe_filename(name)
    extension = Path(safe_name).suffix.lower()
    is_pdf = content.startswith(b"%PDF-") or extension == ".pdf"
    is_image = extension in IMAGE_FILETYPES
    if not is_pdf and not is_image and extension not in OFFICE_EXTENSIONS:
        raise HTTPException(415, "Format non accepté. Choisis un PDF, une image ou un fichier Office pris en charge.")
    document_id = str(uuid.uuid4())
    page_count = 0
    warnings: list[str] = []
    if is_pdf:
        if not content.startswith(b"%PDF-"):
            raise HTTPException(422, "Le fichier PDF est invalide.")
        page_count, warnings = inspect_pdf(content)
    elif is_image:
        try:
            with fitz.open(stream=content, filetype=IMAGE_FILETYPES[extension]) as image:
                page_count = len(image)
            if page_count == 0:
                raise ValueError("L’image ne contient aucune page.")
        except Exception as error:
            raise HTTPException(422, "L’image est illisible ou son format n’est pas pris en charge.") from error
    else:
        warnings.append("La conversion Office peut substituer des polices ou modifier la mise en page.")
    if not mime_type or mime_type == "application/octet-stream":
        mime_type = "application/pdf" if is_pdf else (
            f"image/{'jpeg' if extension in {'.jpg', '.jpeg'} else 'tiff' if extension in {'.tif', '.tiff'} else extension[1:]}"
            if is_image else "application/octet-stream"
        )
    directory = ORIGINALS_DIR / document_id
    directory.mkdir(parents=True, exist_ok=False)
    original_path = directory / safe_name
    original_path.write_bytes(content)
    document_hash = sha256(content)
    with connect() as connection:
        connection.execute(
            "INSERT INTO documents(id, name, mime_type, original_path, original_sha256, page_count, warnings, expires_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (document_id, safe_name, mime_type, str(original_path), document_hash, page_count,
             Jsonb(warnings), datetime.now(timezone.utc) + timedelta(days=DOCUMENT_TTL_DAYS)),
        )
        add_event(connection, "document_added", document_id, document_hash, details={"name": safe_name, "mime_type": mime_type})
    return get_document(document_id)


def parse_page_ranges(value: str, page_count: int) -> list[list[int]]:
    groups: list[list[int]] = []
    for group in value.split(";"):
        pages: list[int] = []
        for token in group.split(","):
            token = token.strip()
            if not token:
                continue
            match = re.fullmatch(r"(\d+)(?:\s*-\s*(\d+))?", token)
            if not match:
                raise HTTPException(422, "Plage invalide. Exemple : 1-3;4-6.")
            start = int(match.group(1))
            end = int(match.group(2) or start)
            if start < 1 or end < start or end > page_count:
                raise HTTPException(422, f"La plage {token} dépasse les {page_count} pages du document.")
            pages.extend(range(start, end + 1))
        if pages:
            groups.append(pages)
    if not groups:
        raise HTTPException(422, "Indique au moins une plage de pages.")
    return groups


def image_to_pdf(source_path: Path) -> bytes:
    try:
        with fitz.open(source_path) as image:
            return image.convert_to_pdf()
    except Exception as error:
        raise HTTPException(422, "L’image ne peut pas être convertie en PDF.") from error


def pike_transform(source_paths: list[Path], operation: str, request: OperationRequest) -> bytes:
    output = io.BytesIO()
    if operation == "merge":
        merged = pikepdf.Pdf.new()
        for source_path in source_paths:
            if source_path.suffix.lower() in IMAGE_FILETYPES:
                with pikepdf.open(io.BytesIO(image_to_pdf(source_path))) as source:
                    merged.pages.extend(source.pages)
            else:
                with pikepdf.open(source_path) as source:
                    merged.pages.extend(source.pages)
        merged.save(output, compress_streams=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)
        return output.getvalue()

    with pikepdf.open(source_paths[0]) as source:
        if operation == "reorder":
            order = request.page_order
            if len(order) != len(source.pages) or sorted(order) != list(range(1, len(source.pages) + 1)):
                raise HTTPException(422, "L'ordre doit contenir chaque page une seule fois, numérotée à partir de 1.")
            reordered = pikepdf.Pdf.new()
            for number in order:
                reordered.pages.append(source.pages[number - 1])
            reordered.save(output, compress_streams=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)
            return output.getvalue()
        if operation == "rotate":
            if request.rotation not in {90, 180, 270, -90, -180, -270}:
                raise HTTPException(422, "La rotation doit être un multiple de 90 degrés.")
            selected = set(request.pages or range(1, len(source.pages) + 1))
            if any(page < 1 or page > len(source.pages) for page in selected):
                raise HTTPException(422, "Une page sélectionnée n'existe pas.")
            for number in selected:
                page = source.pages[number - 1]
                page.obj["/Rotate"] = (int(page.obj.get("/Rotate", 0)) + request.rotation) % 360
        source.save(output, compress_streams=True, recompress_flate=operation == "compress",
                    object_stream_mode=pikepdf.ObjectStreamMode.generate)
    return output.getvalue()


def fitz_transform(source_path: Path, operation: str, request: OperationRequest) -> bytes:
    document = fitz.open(source_path)
    if operation == "watermark":
        if not request.text.strip():
            raise HTTPException(422, "Écris le texte du filigrane.")
        for page in document:
            box = page.rect
            page.insert_textbox(fitz.Rect(24, box.height / 2 - 22, box.width - 24, box.height / 2 + 22),
                                request.text.strip(), fontsize=28, color=(0.73, 0.19, 0.13), align=1, overlay=True)
    elif operation == "annotate":
        if not request.text.strip() or request.page > len(document):
            raise HTTPException(422, "Choisis une page et écris une note.")
        page = document[request.page - 1]
        point = fitz.Point(max(0, min(page.rect.width, request.x * page.rect.width)),
                           max(0, min(page.rect.height, request.y * page.rect.height)))
        page.add_text_annot(point, request.text.strip())
    elif operation == "redact":
        terms = [term.strip() for term in request.terms if term.strip()]
        if not terms:
            raise HTTPException(422, "Indique au moins un texte exact à caviarder.")
        redactions = 0
        for page in document:
            for term in terms:
                for rectangle in page.search_for(term):
                    page.add_redact_annot(rectangle, fill=(0, 0, 0), cross_out=False)
                    redactions += 1
        if not redactions:
            raise HTTPException(422, "Aucun texte correspondant trouvé ; aucune sortie n'a été créée.")
        for page in document:
            page.apply_redactions(images=2, graphics=1)
    result = document.tobytes(garbage=4, deflate=True, encryption=fitz.PDF_ENCRYPT_KEEP)
    document.close()
    return result


def ocr_transform(source_path: Path, language: str) -> bytes:
    if not re.fullmatch(r"[a-z]{3}(?:\+[a-z]{3})*", language):
        raise HTTPException(422, "Codes de langue OCR invalides. Exemple : eng+fra.")
    with tempfile.TemporaryDirectory(prefix="ocr-", dir=TMP_DIR) as directory:
        output_path = Path(directory) / "searchable.pdf"
        try:
            ocrmypdf.ocr(source_path, output_path, language=language, skip_text=True,
                         output_type="pdf", optimize=1, progress_bar=False)
        except Exception as error:
            raise HTTPException(422, "OCR indisponible pour ce document. Vérifie la langue et réessaie.") from error
        return output_path.read_bytes()


def make_outputs(document: dict, request: OperationRequest, source_paths: list[Path]) -> list[dict]:
    if request.operation == "merge" and len(source_paths) < 2:
        raise HTTPException(422, "Sélectionne au moins deux PDF à fusionner.")
    if request.operation != "merge" and len(source_paths) != 1:
        raise HTTPException(422, "Cette opération s'applique à un seul document à la fois.")
    outputs: list[tuple[str, bytes]] = []
    if request.operation == "split":
        if not document["page_count"]:
            raise HTTPException(422, "Le document chiffré ne peut pas être découpé.")
        groups = parse_page_ranges(request.ranges, document["page_count"])
        with pikepdf.open(source_paths[0]) as source:
            for index, pages in enumerate(groups, start=1):
                split_pdf = pikepdf.Pdf.new()
                for number in pages:
                    split_pdf.pages.append(source.pages[number - 1])
                output = io.BytesIO()
                split_pdf.save(output, compress_streams=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)
                outputs.append((f"part-{index}", output.getvalue()))
    elif request.operation in {"watermark", "redact", "annotate"}:
        outputs.append((request.operation, fitz_transform(source_paths[0], request.operation, request)))
    elif request.operation == "ocr":
        outputs.append(("searchable", ocr_transform(source_paths[0], request.language)))
    else:
        outputs.append((request.operation, pike_transform(source_paths, request.operation, request)))

    result: list[dict] = []
    for label, content in outputs:
        output_hash = sha256(content)
        operation_id = str(uuid.uuid4())
        with connect() as connection:
            revision = connection.execute(
                "SELECT COALESCE(MAX(revision), 0) + 1 AS revision FROM operations WHERE document_id = %s",
                (document["id"],),
            ).fetchone()["revision"]
            stem = Path(document["name"]).stem
            filename = safe_filename(f"v{revision:03d}-{request.operation}-{label}-{stem}.pdf")
            output_path = OUTPUTS_DIR / document["id"] / filename
            output_path.parent.mkdir(parents=True, exist_ok=True)
            temporary_path = output_path.with_suffix(".tmp")
            temporary_path.write_bytes(content)
            os.replace(temporary_path, output_path)
            connection.execute(
                "INSERT INTO operations(id, document_id, revision, operation, output_path, output_sha256, metadata) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                (operation_id, document["id"], revision, request.operation, str(output_path), output_hash,
                 Jsonb({"filename": filename, "label": label})),
            )
            add_event(connection, "operation_created", document["id"], output_hash, operation_id,
                      {"operation": request.operation, "revision": revision, "filename": filename})
        result.append({"id": operation_id, "revision": revision, "operation": request.operation,
                       "sha256": output_hash, "filename": filename, "download_url": f"/operations/{operation_id}/download"})
    return result


def store_conversion(document: dict, operation: str, output: bytes, event_type: str) -> dict:
    page_count, warnings = inspect_pdf(output)
    operation_id = str(uuid.uuid4())
    output_hash = sha256(output)
    source_path = Path(document["original_path"])
    with connect() as connection:
        revision = connection.execute(
            "SELECT COALESCE(MAX(revision), 0) + 1 AS revision FROM operations WHERE document_id = %s",
            (document["id"],),
        ).fetchone()["revision"]
        filename = safe_filename(f"v{revision:03d}-{operation}-{source_path.stem}.pdf")
        output_path = OUTPUTS_DIR / document["id"] / filename
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(output)
        connection.execute(
            "INSERT INTO operations(id, document_id, revision, operation, output_path, output_sha256, metadata) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s)",
            (operation_id, document["id"], revision, operation, str(output_path), output_hash,
             Jsonb({"filename": filename, "page_count": page_count, "warnings": warnings})),
        )
        add_event(connection, event_type, document["id"], output_hash, operation_id,
                  {"revision": revision, "filename": filename, "warnings": warnings})
    return {"id": operation_id, "revision": revision, "operation": operation, "sha256": output_hash,
            "filename": filename, "warnings": warnings, "download_url": f"/operations/{operation_id}/download"}


def convert_office(document: dict) -> dict:
    source_path = Path(document["original_path"])
    if source_path.suffix.lower() not in OFFICE_EXTENSIONS:
        raise HTTPException(415, "La conversion Office attend un document Office.")
    conversion_dir = Path(tempfile.mkdtemp(prefix="office-", dir=TMP_DIR))
    profile_dir = conversion_dir / "profile"
    command = ["libreoffice", f"-env:UserInstallation=file://{profile_dir}", "--headless", "--convert-to", "pdf",
               "--outdir", str(conversion_dir), str(source_path)]
    try:
        try:
            completed = subprocess.run(command, capture_output=True, text=True, timeout=120, check=False)
        except (FileNotFoundError, subprocess.TimeoutExpired) as error:
            raise HTTPException(503, "LibreOffice est indisponible ou a dépassé le délai de conversion.") from error
        pdf_path = conversion_dir / f"{source_path.stem}.pdf"
        if completed.returncode != 0 or not pdf_path.exists():
            raise HTTPException(422, "LibreOffice n'a pas pu convertir ce fichier. Vérifie le format et réessaie.")
        return store_conversion(document, "office-to-pdf", pdf_path.read_bytes(), "office_converted")
    finally:
        shutil.rmtree(conversion_dir, ignore_errors=True)


def convert_image(document: dict) -> dict:
    source_path = Path(document["original_path"])
    if source_path.suffix.lower() not in IMAGE_FILETYPES:
        raise HTTPException(415, "La conversion image attend un format pris en charge.")
    return store_conversion(document, "image-to-pdf", image_to_pdf(source_path), "image_converted")


def expire_documents() -> None:
    if not DATABASE_URL:
        return
    with connect() as connection:
        expired = connection.execute(
            "SELECT id, original_path, original_sha256 FROM documents WHERE deleted_at IS NULL AND expires_at <= now()"
        ).fetchall()
        for record in expired:
            shutil.rmtree(ORIGINALS_DIR / record["id"], ignore_errors=True)
            shutil.rmtree(OUTPUTS_DIR / record["id"], ignore_errors=True)
            connection.execute("UPDATE documents SET deleted_at = now() WHERE id = %s", (record["id"],))
            add_event(connection, "document_expired", record["id"], record["original_sha256"],
                      details={"delivery_outcome": "expired_and_files_removed"})


@asynccontextmanager
async def lifespan(_: FastAPI):
    for attempt in range(30):
        try:
            initialize_database()
            break
        except psycopg.OperationalError:
            if attempt == 29:
                raise
            time.sleep(1)
    async def expiry_worker() -> None:
        while True:
            await asyncio.sleep(3600)
            await asyncio.to_thread(expire_documents)

    worker = asyncio.create_task(expiry_worker())
    try:
        yield
    finally:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker


app = FastAPI(title="PDF Studio local API", docs_url=None, redoc_url=None, lifespan=lifespan)


@app.get("/healthz")
def health() -> dict:
    with connect() as connection:
        connection.execute("SELECT 1")
    return {"status": "ok"}


@app.get("/documents")
def list_documents() -> dict:
    with connect() as connection:
        records = connection.execute(
            "SELECT * FROM documents WHERE deleted_at IS NULL ORDER BY created_at DESC"
        ).fetchall()
    return {"documents": [document_payload(record) for record in records]}


@app.post("/documents")
async def upload_document(file: UploadFile = File(...)) -> dict:
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if not content:
        raise HTTPException(400, "Le fichier est vide.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Fichier trop volumineux (maximum 100 Mo).")
    record = store_document(file.filename or "document.pdf", file.content_type or "", content)
    return {"document": document_payload(record)}


@app.get("/documents/{document_id}/download")
def download_original(document_id: str) -> FileResponse:
    record = get_document(document_id)
    path = Path(record["original_path"])
    if not path.is_file():
        raise HTTPException(410, "L'original a expiré ou a été supprimé.")
    with connect() as connection:
        add_event(connection, "original_downloaded", document_id, record["original_sha256"],
                  details={"delivery_outcome": "download_served"})
    return FileResponse(path, filename=record["name"], media_type=record["mime_type"],
                        headers={"Cache-Control": "private, no-store"})


@app.get("/documents/{document_id}/pages/{page_number}/preview")
def preview_page(document_id: str, page_number: int) -> StreamingResponse:
    record = get_document(document_id)
    if page_number < 1 or page_number > record["page_count"]:
        raise HTTPException(404, "Page introuvable.")
    try:
        with fitz.open(record["original_path"]) as document:
            pixmap = document[page_number - 1].get_pixmap(matrix=fitz.Matrix(0.65, 0.65), alpha=False)
            image = pixmap.tobytes("png")
    except Exception as error:
        raise HTTPException(422, "Aperçu indisponible pour ce document.") from error
    return StreamingResponse(io.BytesIO(image), media_type="image/png",
                             headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@app.post("/operations")
def create_operation(request: OperationRequest) -> dict:
    records = [get_document(document_id) for document_id in request.document_ids]
    if request.operation == "merge":
        if len(records) < 2 or any(
            record["mime_type"] != "application/pdf" and Path(record["original_path"]).suffix.lower() not in IMAGE_FILETYPES
            for record in records
        ):
            raise HTTPException(422, "Sélectionne au moins deux PDF ou images pris en charge.")
        source_paths = [Path(record["original_path"]) for record in records]
    else:
        if len(records) != 1 or records[0]["mime_type"] != "application/pdf":
            raise HTTPException(422, "Cette opération nécessite un seul PDF.")
        source_paths = [Path(records[0]["original_path"])]
    if any(not source.is_file() for source in source_paths):
        raise HTTPException(410, "Un fichier source n'est plus disponible.")
    for record in records:
        if record["page_count"] == 0:
            raise HTTPException(422, "Le PDF est chiffré ou illisible. Déverrouille-le avant transformation.")
    outputs = make_outputs(records[0], request, source_paths)
    return {"outputs": outputs}


@app.post("/convert")
async def convert_file(file: UploadFile = File(...)) -> dict:
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if not content:
        raise HTTPException(400, "Le fichier est vide.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Fichier trop volumineux (maximum 100 Mo).")
    name = safe_filename(file.filename or "document")
    extension = Path(name).suffix.lower()
    is_office = extension in OFFICE_EXTENSIONS
    is_image = extension in IMAGE_FILETYPES
    if not is_office and not is_image:
        raise HTTPException(415, "Choisis une image ou un document Office à convertir en PDF.")
    record = store_document(name, file.content_type or "", content)
    try:
        output = convert_office(record) if is_office else convert_image(record)
        return {"document": document_payload(record), "output": output}
    except HTTPException as error:
        with connect() as connection:
            event_type = "office_conversion_failed" if is_office else "image_conversion_failed"
            add_event(connection, event_type, record["id"], record["original_sha256"],
                      details={"delivery_outcome": "failed", "reason": error.detail})
        raise


@app.get("/operations/{operation_id}/download")
def download_output(operation_id: str) -> FileResponse:
    with connect() as connection:
        operation = connection.execute(
            "SELECT o.*, d.name FROM operations o JOIN documents d ON d.id = o.document_id "
            "WHERE o.id = %s AND d.deleted_at IS NULL", (operation_id,)
        ).fetchone()
        if operation and operation["output_path"]:
            add_event(connection, "output_downloaded", operation["document_id"], operation["output_sha256"], operation_id,
                      {"delivery_outcome": "download_served", "revision": operation["revision"]})
            connection.execute("UPDATE operations SET delivery_outcome = 'download_served' WHERE id = %s", (operation_id,))
    if not operation or not operation["output_path"]:
        raise HTTPException(404, "Sortie introuvable.")
    path = Path(operation["output_path"])
    if not path.is_file():
        raise HTTPException(410, "Cette sortie a expiré ou a été supprimée.")
    filename = operation["metadata"].get("filename", f"v{operation['revision']}-{operation['operation']}.pdf")
    return FileResponse(path, filename=filename, media_type="application/pdf",
                        headers={"Cache-Control": "private, no-store"})


@app.delete("/documents/{document_id}")
def delete_document(document_id: str) -> dict:
    record = get_document(document_id)
    with connect() as connection:
        connection.execute("UPDATE documents SET deleted_at = now() WHERE id = %s", (document_id,))
        add_event(connection, "document_deleted", document_id, record["original_sha256"],
                  details={"delivery_outcome": "originals_and_outputs_removed"})
    shutil.rmtree(ORIGINALS_DIR / document_id, ignore_errors=True)
    shutil.rmtree(OUTPUTS_DIR / document_id, ignore_errors=True)
    return {"deleted": True}


@app.get("/audit")
def audit_log() -> dict:
    with connect() as connection:
        records = connection.execute("SELECT * FROM events ORDER BY id DESC LIMIT 1000").fetchall()
    return {"events": [{**record, "occurred_at": record["occurred_at"].isoformat()} for record in records]}


@app.get("/backup")
def download_backup() -> StreamingResponse:
    with connect() as connection:
        add_event(connection, "backup_created", details={"delivery_outcome": "archive_streamed"})
        documents = connection.execute("SELECT * FROM documents ORDER BY created_at").fetchall()
        operations = connection.execute("SELECT * FROM operations ORDER BY created_at").fetchall()
        events = connection.execute("SELECT * FROM events ORDER BY id").fetchall()
        signatures = connection.execute(
            "SELECT id, document_id, signer_email, page, x, y, width, height, signer_name, consent_at, created_at, expires_at, used_at "
            "FROM signature_invites ORDER BY created_at"
        ).fetchall()
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        manifest = {"documents": [], "operations": [], "events": [], "signature_invites": []}
        for record in documents:
            item = {key: (value.isoformat() if isinstance(value, datetime) else value) for key, value in record.items()}
            original = Path(record["original_path"])
            if original.is_file():
                bundle.write(original, f"originals/{record['id']}/{safe_filename(record['name'])}")
            manifest["documents"].append(item)
        for record in operations:
            item = {key: (value.isoformat() if isinstance(value, datetime) else value) for key, value in record.items()}
            if record["output_path"] and Path(record["output_path"]).is_file():
                bundle.write(record["output_path"], f"outputs/{record['document_id']}/{Path(record['output_path']).name}")
            manifest["operations"].append(item)
        for record in events:
            manifest["events"].append({key: (value.isoformat() if isinstance(value, datetime) else value)
                                       for key, value in record.items()})
        for record in signatures:
            manifest["signature_invites"].append({key: (value.isoformat() if isinstance(value, datetime) else value)
                                                  for key, value in record.items()})
        bundle.writestr("manifest.json", json.dumps(manifest, ensure_ascii=True, indent=2, default=str))
    archive.seek(0)
    return StreamingResponse(archive, media_type="application/zip",
                             headers={"Content-Disposition": 'attachment; filename="pdf-studio-backup.zip"',
                                      "Cache-Control": "private, no-store"})


@app.post("/documents/{document_id}/signatures")
def create_signature_invite(document_id: str, request: SignatureFieldRequest) -> dict:
    document = get_document(document_id)
    if document["mime_type"] != "application/pdf" or request.page > document["page_count"]:
        raise HTTPException(422, "Le champ doit viser une page PDF existante.")
    if request.x + request.width > 1 or request.y + request.height > 1:
        raise HTTPException(422, "Le champ dépasse les limites de la page.")
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", request.signer_email):
        raise HTTPException(422, "Adresse e-mail invalide.")
    token = __import__("secrets").token_urlsafe(32)
    invite_id = str(uuid.uuid4())
    expires_at = datetime.now(timezone.utc) + timedelta(days=7)
    with connect() as connection:
        connection.execute(
            "INSERT INTO signature_invites(id, document_id, token_hash, signer_email, page, x, y, width, height, expires_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (invite_id, document_id, sha256(token.encode()), request.signer_email.strip(), request.page,
             request.x, request.y, request.width, request.height, expires_at),
        )
        add_event(connection, "signature_invite_created", document_id, document["original_sha256"],
                  details={"signer_email": request.signer_email.strip(), "delivery_outcome": "manual_link_created",
                           "page": request.page, "expires_at": expires_at.isoformat()})
    return {"invite_id": invite_id, "signer_email": request.signer_email.strip(),
            "invite_url": f"/pdf/sign/{token}", "delivery_outcome": "manual_link_created",
            "expires_at": expires_at.isoformat()}


def get_invite(token: str) -> dict:
    token_hash = sha256(token.encode())
    with connect() as connection:
        invite = connection.execute(
            "SELECT s.*, d.name, d.original_path, d.original_sha256, d.deleted_at FROM signature_invites s "
            "JOIN documents d ON d.id = s.document_id WHERE s.token_hash = %s", (token_hash,)
        ).fetchone()
    if not invite or invite["deleted_at"] or invite["used_at"] or invite["expires_at"] < datetime.now(timezone.utc):
        raise HTTPException(404, "Ce lien de signature est invalide, expiré ou déjà utilisé.")
    return invite


@app.get("/signatures/{token}")
def signature_details(token: str) -> dict:
    invite = get_invite(token)
    return {"document_name": invite["name"], "signer_email": invite["signer_email"],
            "page": invite["page"], "expires_at": invite["expires_at"].isoformat(),
            "document_url": f"/signatures/{token}/document",
            "warning": "Signature simple non qualifiée et non réglementée. À réserver aux usages à faible enjeu."}


@app.get("/signatures/{token}/document")
def signature_document(token: str) -> FileResponse:
    invite = get_invite(token)
    path = Path(invite["original_path"])
    if not path.is_file():
        raise HTTPException(410, "L'original n'est plus disponible.")
    return FileResponse(path, media_type="application/pdf",
                        headers={"Content-Disposition": "inline", "Cache-Control": "private, no-store"})


@app.post("/signatures/{token}/consent")
def record_signature_consent(token: str, request: ConsentRequest) -> dict:
    if not request.consent:
        raise HTTPException(422, "Le consentement explicite est requis.")
    invite = get_invite(token)
    consent_at = datetime.now(timezone.utc)
    signer_name = request.signer_name.strip()
    with connect() as connection:
        connection.execute("UPDATE signature_invites SET signer_name = %s, consent_at = %s WHERE id = %s",
                           (signer_name, consent_at, invite["id"]))
        add_event(connection, "signer_consent_recorded", invite["document_id"], invite["original_sha256"],
                  details={"signer_email": invite["signer_email"], "signer_name": signer_name,
                           "consent_at": consent_at.isoformat()})
        signers = connection.execute(
            "SELECT * FROM signature_invites WHERE document_id = %s ORDER BY created_at", (invite["document_id"],)
        ).fetchall()
    if not signers or any(not signer["consent_at"] for signer in signers):
        return {"consent_recorded": True, "sealed": False}

    source = fitz.open(invite["original_path"])
    for signer in signers:
        page = source[signer["page"] - 1]
        rectangle = fitz.Rect(signer["x"] * page.rect.width, signer["y"] * page.rect.height,
                              (signer["x"] + signer["width"]) * page.rect.width,
                              (signer["y"] + signer["height"]) * page.rect.height)
        page.draw_rect(rectangle, color=(0.14, 0.39, 0.37), width=0.8, overlay=True)
        inset = fitz.Rect(rectangle.x0 + 4, rectangle.y0 + 3, rectangle.x1 - 4, rectangle.y1 - 3)
        page.insert_textbox(inset, signer["signer_name"], fontsize=11,
                            color=(0.08, 0.22, 0.21), overlay=True)
    sealed_pdf = source.tobytes(garbage=4, deflate=True)
    source.close()
    output_hash = sha256(sealed_pdf)
    operation_id = str(uuid.uuid4())
    with connect() as connection:
        revision = connection.execute(
            "SELECT COALESCE(MAX(revision), 0) + 1 AS revision FROM operations WHERE document_id = %s",
            (invite["document_id"],),
        ).fetchone()["revision"]
        filename = safe_filename(f"v{revision:03d}-signature-sealed-{Path(invite['name']).stem}.pdf")
        output_path = OUTPUTS_DIR / invite["document_id"] / filename
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(sealed_pdf)
        connection.execute(
            "INSERT INTO operations(id, document_id, revision, operation, output_path, output_sha256, metadata) "
            "VALUES (%s, %s, %s, 'signature-sealed', %s, %s, %s)",
            (operation_id, invite["document_id"], revision, str(output_path), output_hash,
             Jsonb({"filename": filename, "signers": [item["signer_name"] for item in signers], "simple_signature": True})),
        )
        for signer in signers:
            connection.execute("UPDATE signature_invites SET used_at = now() WHERE id = %s", (signer["id"],))
        add_event(connection, "signature_sealed", invite["document_id"], output_hash, operation_id,
                  {"final_sha256": output_hash, "signers": [item["signer_name"] for item in signers],
                   "consents": [item["consent_at"].isoformat() for item in signers]})
    return {"consent_recorded": True, "sealed": True, "sha256": output_hash,
            "download_url": f"/operations/{operation_id}/download", "warning": "Signature simple, non qualifiée et non réglementée."}