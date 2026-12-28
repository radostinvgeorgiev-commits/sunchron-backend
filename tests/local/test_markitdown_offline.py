"""Synthetic local acceptance; explicitly run with the pinned optional venv."""
import hashlib
import io
import json
import os
import runpy
import random
import string
import subprocess
import sys
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "tools/markitdown-offline/convert.py"
CONVERTER = runpy.run_path(str(SCRIPT))
FORMATS = CONVERTER["FORMATS"]


def zip_bytes(parts):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for path, body in parts.items():
            archive.writestr(path, body)
    return out.getvalue()


def docx(marker="Synthetic owner alpha 47.31 EUR"):
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    return zip_bytes({
        "[Content_Types].xml": (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" ContentType="'
            + FORMATS["docx"][2] + '"/></Types>'
        ),
        "_rels/.rels": (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '</Relationships>'
        ),
        "word/document.xml": (
            f'<w:document xmlns:w="{ns}"><w:body>'
            f'<w:p><w:r><w:t>{marker}</w:t></w:r></w:p>'
            '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Reference A</w:t></w:r></w:p></w:tc>'
            '<w:tc><w:p><w:r><w:t>47.31</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
            '</w:body></w:document>'
        ),
    })


def with_part(data, name, content):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        parts = {item.filename: archive.read(item) for item in archive.infolist()}
    parts[name] = content
    return zip_bytes(parts)


def xlsx():
    from openpyxl import Workbook
    out = io.BytesIO()
    book = Workbook()
    sheet = book.active
    sheet.title = "Fixture cash"
    sheet.append(["Reference", "Expected", "Actual", "Difference"])
    sheet.append(["Fixture A", 47.31, 46.31, "=C2-B2"])
    book.save(out)
    return out.getvalue()


def pptx():
    from pptx import Presentation
    out = io.BytesIO()
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[1])
    slide.shapes.title.text = "Fixture slide"
    slide.placeholders[1].text = "Synthetic 47.31 EUR"
    deck.save(out)
    return out.getvalue()


def pdf(marker="Synthetic PDF text 47.31 EUR", count=1, image_only=False):
    # Small standard PDF; no external fixture, fonts or external requests.
    # An image-only page includes a single grayscale pixel rather than text.
    pages = []
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"PLACEHOLDER",
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    for _ in range(count):
        page_id = len(objects) + 1
        stream_id = page_id + 1
        if image_only:
            image_id = page_id + 2
            resource = f"/XObject << /Im1 {image_id} 0 R >>"
            stream = b"q 50 0 0 50 20 20 cm /Im1 Do Q"
        else:
            resource = "/Font << /F1 3 0 R >>"
            stream = f"BT /F1 12 Tf 20 100 Td ({marker}) Tj ET".encode()
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << {resource} >> /Contents {stream_id} 0 R >>".encode())
        objects.append(f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
        if image_only:
            objects.append(b"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\xff\nendstream")
        pages.append(f"{page_id} 0 R")
    objects[1] = f"<< /Type /Pages /Kids [{' '.join(pages)}] /Count {count} >>".encode()
    data = b"%PDF-1.4\n"
    offsets = []
    for i, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(data)
    data += f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode()
    data += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets)
    data += f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return data


class OfflineConverterTests(unittest.TestCase):
    def call(self, fmt, data, mime=None):
        completed = subprocess.run(
            [sys.executable, "-I", str(SCRIPT), "--format", fmt, "--mime", mime or FORMATS[fmt][0]],
            input=data, capture_output=True, timeout=30, check=False,
        )
        self.assertEqual(completed.stderr, b"")
        result = json.loads(completed.stdout)
        self.assertEqual(completed.returncode, 0 if result["ok"] else 1)
        return result

    def rejected(self, fmt, data, code, mime=None):
        result = self.call(fmt, data, mime)
        self.assertEqual(result, {"ok": False, "error": code})

    def test_four_real_native_formats_verified_preview(self):
        for fmt, data, terms in [
            ("docx", docx(), ["Synthetic owner alpha", "Reference A", "47.31"]),
            ("xlsx", xlsx(), ["Fixture cash", "Fixture A", "47.31", "46.31"]),
            ("pptx", pptx(), ["Fixture slide", "Synthetic 47.31 EUR"]),
            ("pdf", pdf(), ["Synthetic PDF text", "47.31 EUR"]),
        ]:
            with self.subTest(fmt=fmt):
                result = self.call(fmt, data)
                self.assertTrue(result["ok"], result)
                self.assertEqual(result["status"], "preview_only")
                self.assertEqual(result["version"], "0.1.10")
                self.assertEqual(result["format"], fmt)
                self.assertEqual(result["inputSha256"], hashlib.sha256(data).hexdigest())
                self.assertEqual(result["inputBytes"], len(data))
                self.assertEqual(result["markdownSha256"], hashlib.sha256(result["markdown"].encode()).hexdigest())
                for term in terms:
                    self.assertIn(term, result["markdown"])
                if fmt == "xlsx":
                    self.assertNotIn("=C2-B2", result["markdown"])
                    self.assertIn("not recalculated", result["limitations"][0])

    def test_separate_preview_processes_do_not_carry_other_data(self):
        first = self.call("docx", docx("Synthetic Alpha only"))
        second = self.call("docx", docx("Synthetic Beta only"))
        self.assertIn("Synthetic Alpha only", first["markdown"])
        self.assertIn("Synthetic Beta only", second["markdown"])
        self.assertNotIn("Alpha", second["markdown"])
        self.assertNotEqual(first["inputSha256"], second["inputSha256"])

    def test_scan_is_not_false_success(self):
        self.rejected("pdf", pdf(image_only=True), "NO_EXTRACTABLE_TEXT")

    def test_bad_input_and_format_mime(self):
        self.rejected("docx", b"", "EMPTY_INPUT")
        self.rejected("pdf", b"x" * (CONVERTER["MAX_INPUT"] + 1), "INPUT_TOO_LARGE")
        self.rejected("pdf", b"https://example.invalid/private.pdf", "FORMAT_MISMATCH")
        self.rejected("pdf", pdf(), "MIME_MISMATCH", FORMATS["docx"][0])
        self.rejected("xlsx", docx(), "FORMAT_MISMATCH")
        self.rejected("pdf", b"%PDF-1.4\nnot a document", "MALFORMED_PDF")
        result = subprocess.run([sys.executable, str(SCRIPT), "--url", "https://example.invalid"], input=b"", capture_output=True)
        self.assertEqual(json.loads(result.stdout), {"ok": False, "error": "INVALID_ARGUMENT"})
        self.assertEqual(result.stderr, b"")

    def test_archive_traversal_macro_bomb_external_xml_rejected(self):
        base = docx()
        for path, body, code in [
            ("../private.txt", b"secret", "ARCHIVE_UNSAFE_PATH"),
            ("word/vbaProject.bin", b"synthetic macro", "ACTIVE_CONTENT"),
            ("word/embeddings/object.bin", b"embedded", "ACTIVE_CONTENT"),
            ("word/media/large.txt", b"x" * (1024*1024), "ARCHIVE_LIMIT"),
            ("word/media/nested.png", zip_bytes({"fixture": "x"}), "ACTIVE_CONTENT"),
            ("word/extra.xml", b"<!DOCTYPE x [<!ENTITY x SYSTEM 'https://example.invalid'>]><x>&x;</x>", "UNSAFE_XML"),
            ("word/_rels/document.xml.rels", b'<Relationships><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>', "EXTERNAL_RELATIONSHIP"),
        ]:
            with self.subTest(path=path):
                self.rejected("docx", with_part(base, path, body), code)

    def test_output_is_bounded_and_not_silently_truncated(self):
        marker = "".join(random.Random(42).choices(string.ascii_letters, k=CONVERTER["MAX_OUTPUT"] + 4096))
        self.rejected("docx", docx(marker), "OUTPUT_TOO_LARGE")

    def test_encrypted_zip_flag_fails_before_decompression(self):
        data = bytearray(docx())
        # Synthetic flag mutation, not a password-encrypted real document.
        central = data.index(b"PK\x01\x02")
        data[central + 8] |= 1
        data[6] |= 1
        self.rejected("docx", bytes(data), "ARCHIVE_ENCRYPTED")

    def test_pdf_page_limit_and_active_content(self):
        self.rejected("pdf", pdf(count=CONVERTER["MAX_PDF_PAGES"]+1), "PDF_PAGE_LIMIT")
        self.rejected("pdf", pdf() + b"/JavaScript", "ACTIVE_CONTENT")

    def test_network_and_subprocess_guard_fails_before_action(self):
        code = f"""
import runpy, socket, subprocess, sys
m=runpy.run_path({str(SCRIPT)!r})
guard=m['WorkerAudit']();guard.initializing=False;sys.addaudithook(guard)
actions=[
    lambda: socket.getaddrinfo('forbidden.example.invalid',443),
    lambda: socket.socket().connect(('127.0.0.1',1)),
    lambda: subprocess.Popen(['never-execute-this-fixture']),
]
for action in actions:
    try: action()
    except m['Rejected'] as e: assert str(e)=='NETWORK_OR_PROCESS_DENIED'
    else: raise AssertionError('not denied')
assert guard.denied
"""
        result = subprocess.run([sys.executable,"-I","-c",code], capture_output=True, timeout=5)
        self.assertEqual(result.returncode,0,result.stderr.decode())

    def test_internal_worker_refuses_unscrubbed_environment(self):
        result = subprocess.run(
            [sys.executable, "-I", str(SCRIPT), "--worker", "--format", "pdf", "--mime", FORMATS["pdf"][0]],
            input=pdf(), capture_output=True, timeout=5,
            env={**os.environ, "SYNTHETIC_SECRET": "not-real-secret"},
        )
        self.assertEqual(json.loads(result.stdout), {"ok": False, "error": "UNSAFE_WORKER_ENV"})
        self.assertEqual(result.stderr, b"")

    def test_timeout_receipt_is_not_success(self):
        # Exercise the parent timeout handling without waiting 20 seconds.
        with patch.object(CONVERTER["subprocess"], "run", side_effect=subprocess.TimeoutExpired("synthetic", 20)):
            with self.assertRaisesRegex(CONVERTER["Rejected"], "^CONVERSION_TIMEOUT$"):
                CONVERTER["convert"](pdf(), "pdf", FORMATS["pdf"][0])


if __name__ == "__main__":
    unittest.main()
