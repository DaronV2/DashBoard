import io

import pikepdf
from fastapi.testclient import TestClient

from app import app


def blank_pdf() -> bytes:
    pdf = pikepdf.Pdf.new()
    pdf.add_blank_page(page_size=(612, 792))
    output = io.BytesIO()
    pdf.save(output)
    return output.getvalue()


def test_upload_rotate_and_download_versioned_output():
    with TestClient(app) as client:
        original_pdf = blank_pdf()
        uploaded = client.post("/documents", files={"file": ("source.pdf", original_pdf, "application/pdf")})
        assert uploaded.status_code == 200
        document = uploaded.json()["document"]
        assert document["page_count"] == 1

        transformed = client.post("/operations", json={
            "operation": "rotate", "document_ids": [document["id"]], "rotation": 90,
        })
        assert transformed.status_code == 200
        output = transformed.json()["outputs"][0]
        assert output["revision"] == 1
        assert len(output["sha256"]) == 64

        download = client.get(output["download_url"])
        assert download.status_code == 200
        assert download.content.startswith(b"%PDF-")
        originals = client.get(document["download_url"])
        assert originals.status_code == 200
        assert originals.content == original_pdf

        removed = client.delete(f"/documents/{document['id']}")
        assert removed.json()["deleted"] is True


def test_consent_seals_and_audits_the_final_pdf():
    with TestClient(app) as client:
        uploaded = client.post("/documents", files={"file": ("agreement.pdf", blank_pdf(), "application/pdf")})
        document = uploaded.json()["document"]
        invitation = client.post(f"/documents/{document['id']}/signatures", json={
            "signer_email": "signer@example.test", "page": 1, "x": 0.6, "y": 0.8,
        })
        assert invitation.status_code == 200
        token = invitation.json()["invite_url"].rsplit("/", 1)[-1]
        details = client.get(f"/signatures/{token}")
        assert details.status_code == 200
        assert client.get(details.json()["document_url"]).content.startswith(b"%PDF-")

        consent = client.post(f"/signatures/{token}/consent", json={
            "signer_name": "Test Signer", "consent": True,
        })
        assert consent.status_code == 200
        sealed = consent.json()
        assert sealed["sealed"] is True
        assert len(sealed["sha256"]) == 64
        assert client.get(sealed["download_url"]).content.startswith(b"%PDF-")

        audit = client.get("/audit").json()["events"]
        sealed_event = next(event for event in audit if event["event_type"] == "signature_sealed")
        assert sealed_event["document_hash"] == sealed["sha256"]
        assert client.delete(f"/documents/{document['id']}").json()["deleted"] is True