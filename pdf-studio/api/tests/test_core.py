import io

import fitz
import pikepdf
import pytest
from fastapi import HTTPException

from app import OperationRequest, image_to_pdf, parse_page_ranges, pike_transform, safe_filename


def make_pdf(page_count: int = 3) -> bytes:
    pdf = pikepdf.Pdf.new()
    for _ in range(page_count):
        pdf.add_blank_page(page_size=(612, 792))
    output = io.BytesIO()
    pdf.save(output)
    return output.getvalue()


def test_safe_filename_removes_paths_and_unsafe_characters():
    assert safe_filename("../../Report:final?.pdf") == "Report_final_.pdf"


def test_split_ranges_are_checked_and_grouped():
    assert parse_page_ranges("1-2;3", 3) == [[1, 2], [3]]
    with pytest.raises(HTTPException):
        parse_page_ranges("1-4", 3)


def test_rotate_transform_keeps_page_count():
    source = make_pdf()
    with __import__("tempfile").NamedTemporaryFile(suffix=".pdf") as original:
        original.write(source)
        original.flush()
        result = pike_transform([__import__("pathlib").Path(original.name)], "rotate",
                                OperationRequest(operation="rotate", document_ids=["doc"], rotation=90))
    with pikepdf.open(io.BytesIO(result)) as rotated:
        assert len(rotated.pages) == 3
        assert rotated.pages[0].obj["/Rotate"] == 90


def test_merge_converts_image_sources_to_pdf_pages(tmp_path):
    pixmap = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 16, 16), 0)
    pixmap.clear_with(255)
    pdf_path = tmp_path / "source.pdf"
    image_path = tmp_path / "source.png"
    pdf_path.write_bytes(make_pdf(1))
    image_path.write_bytes(pixmap.tobytes("png"))

    result = pike_transform(
        [pdf_path, image_path],
        "merge",
        OperationRequest(operation="merge", document_ids=["pdf", "image"]),
    )

    with pikepdf.open(io.BytesIO(result)) as merged:
        assert len(merged.pages) == 2


def test_image_conversion_returns_pdf(tmp_path):
    pixmap = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 16, 16), 0)
    pixmap.clear_with(255)
    image_path = tmp_path / "source.png"
    image_path.write_bytes(pixmap.tobytes("png"))

    result = image_to_pdf(image_path)

    with fitz.open(stream=result, filetype="pdf") as converted:
        assert converted.page_count == 1