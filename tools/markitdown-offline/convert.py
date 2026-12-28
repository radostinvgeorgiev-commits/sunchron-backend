#!/usr/bin/env python3
"""Developer-only, bounded Markdown preview from stdin bytes.

No NovariumAI production route, no URL or file-path input, no automatic save.
The child guard is defense in depth, NOT an OS isolation or egress boundary.
Only use locally on synthetic or explicitly authorized documents.
"""
import argparse
import hashlib
import io
import json
import os
import resource
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import PurePosixPath
from urllib.parse import urlsplit

VERSION = "0.1.10"
MAX_INPUT = 4 * 1024 * 1024
MAX_OUTPUT = 128 * 1024
MAX_RECEIPT = 256 * 1024
MAX_ENTRIES = 256
MAX_MEMBER = 4 * 1024 * 1024
MAX_UNPACKED = 16 * 1024 * 1024
MAX_RATIO = 100
MAX_PDF_PAGES = 80
WALL_SECONDS = 20
WORKER_ENV_NAMES = frozenset({"HOME", "TMPDIR", "LANG", "LC_CTYPE", "OPENBLAS_NUM_THREADS",
                              "OMP_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"})
FORMATS = {
    "docx": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document",
             "word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"),
    "xlsx": ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
             "xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"),
    "pptx": ("application/vnd.openxmlformats-officedocument.presentationml.presentation",
             "ppt/presentation.xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"),
    "pdf": ("application/pdf", None, None),
}


LIMITATIONS = {
    "docx": ["Text extraction only; layout and embedded images not verified."],
    "xlsx": ["Cached values only; formulas are not recalculated or audited."],
    "pptx": ["Text extraction only; slide layout and embedded images not verified."],
    "pdf": ["Native text only; no OCR; layout and page order not guaranteed."],
}


class Rejected(Exception):
    """Fixed public error code; no path, document data, or raw exception."""


def fail(code):
    raise Rejected(code)


def validate_input(data, fmt, mime):
    if not data:
        fail("EMPTY_INPUT")
    if len(data) > MAX_INPUT:
        fail("INPUT_TOO_LARGE")
    if FORMATS[fmt][0] != mime:
        fail("MIME_MISMATCH")
    if fmt == "pdf":
        if not data.startswith(b"%PDF-"):
            fail("FORMAT_MISMATCH")
    elif not data.startswith(b"PK\x03\x04"):
        fail("FORMAT_MISMATCH")


def validate_ooxml(data, fmt):
    from defusedxml.ElementTree import fromstring
    main_part, main_type = FORMATS[fmt][1:]
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        members = archive.infolist()
        if not members or len(members) > MAX_ENTRIES:
            fail("ARCHIVE_LIMIT")
        total = 0
        names = set()
        texts = {}
        for member in members:
            name = member.filename
            path = PurePosixPath(name)
            lower = name.casefold()
            if (not name or path.is_absolute() or "\\" in name or ":" in name or
                ".." in path.parts or any(ord(c) < 32 for c in name) or lower in names):
                fail("ARCHIVE_UNSAFE_PATH")
            names.add(lower)
            # Do not accept symlinks, encryption, or nested/embedded payloads.
            if (member.external_attr >> 16) & 0o170000 == 0o120000:
                fail("ARCHIVE_UNSAFE_PATH")
            if member.flag_bits & 1:
                fail("ARCHIVE_ENCRYPTED")
            if member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                fail("ARCHIVE_COMPRESSION")
            if ("vbaproject" in lower or "vbadata" in lower or "/activex/" in lower or
                "/embeddings/" in lower or lower.endswith((".zip", ".docm", ".xlsm", ".pptm", ".exe")) or
                (lower.endswith(".bin") and not re.fullmatch(r"(?:ppt|xl)/printersettings/printersettings[0-9]+\.bin", lower))):
                fail("ACTIVE_CONTENT")
            total += member.file_size
            if (member.file_size > MAX_MEMBER or total > MAX_UNPACKED or
                (member.file_size > 64 * 1024 and member.file_size > max(1, member.compress_size) * MAX_RATIO)):
                fail("ARCHIVE_LIMIT")
            if member.is_dir():
                continue
            # Bounded physical read verifies size + CRC before a parser opens
            # the ZIP again. Reject disguised nested archives, even if renamed.
            with archive.open(member) as source:
                part = source.read(MAX_MEMBER + 1)
            if len(part) != member.file_size or len(part) > MAX_MEMBER:
                fail("ARCHIVE_LIMIT")
            if part.startswith(b"PK\x03\x04"):
                fail("ACTIVE_CONTENT")
            if lower.endswith((".xml", ".rels")):
                try:
                    document = fromstring(part, forbid_dtd=True, forbid_entities=True, forbid_external=True)
                except Exception:
                    fail("UNSAFE_XML")
                if lower.endswith(".rels"):
                    for node in document.iter():
                        if node.tag.rsplit("}", 1)[-1] != "Relationship":
                            continue
                        target = node.get("Target", "")
                        parsed = urlsplit(target)
                        if (node.get("TargetMode", "").casefold() == "external" or
                            parsed.scheme or parsed.netloc or "\\" in target):
                            fail("EXTERNAL_RELATIONSHIP")
                elif lower == "[content_types].xml":
                    texts[lower] = document
        content_types = texts.get("[content_types].xml")
        if content_types is None or main_part.casefold() not in names or "_rels/.rels" not in names:
            fail("FORMAT_MISMATCH")
        declarations = {}
        for node in content_types.iter():
            content_type = node.get("ContentType", "")
            if "macroenabled" in content_type.casefold() or "vbaproject" in content_type.casefold() or "oleobject" in content_type.casefold():
                fail("ACTIVE_CONTENT")
            if node.tag.rsplit("}", 1)[-1] != "Override":
                continue
            part_name = node.get("PartName", "")
            if part_name in declarations:
                fail("FORMAT_MISMATCH")
            declarations[part_name] = content_type
        if declarations.get("/" + main_part) != main_type:
            fail("FORMAT_MISMATCH")
        if any(other[1] and other[1] != main_part and other[1].casefold() in names
               for other in FORMATS.values()):
            fail("FORMAT_MISMATCH")


def validate_pdf(data):
    from pdfminer.pdfdocument import PDFDocument
    from pdfminer.pdfpage import PDFPage
    from pdfminer.pdfparser import PDFParser
    # Reject known active material; the PDF parser does not execute content.
    # This byte check alone is not proof of absence of encoded active objects.
    if any(token in data for token in (b"/JavaScript", b"/Launch", b"/EmbeddedFile", b"/RichMedia")):
        fail("ACTIVE_CONTENT")
    try:
        document = PDFDocument(PDFParser(io.BytesIO(data)), password="", caching=False)
        if document.encryption or not document.is_extractable:
            fail("PDF_ENCRYPTED_OR_RESTRICTED")
        count = 0
        for _ in PDFPage.create_pages(document):
            count += 1
            if count > MAX_PDF_PAGES:
                fail("PDF_PAGE_LIMIT")
        if not count:
            fail("FORMAT_MISMATCH")
    except Rejected:
        raise
    except Exception as error:
        if "Password" in type(error).__name__ or "Encryption" in type(error).__name__:
            fail("PDF_ENCRYPTED_OR_RESTRICTED")
        fail("MALFORMED_PDF")


class WorkerAudit:
    """Python-level network/process denial; not native or OS confinement."""
    def __init__(self):
        self.denied = False
        self.initializing = True

    def __call__(self, event, args):
        if self.initializing and event == "socket.bind" and len(args) > 1 and args[1] == ("::1", 0):
            return
        if (event in {"socket.connect", "socket.bind", "socket.getaddrinfo",
                      "socket.gethostbyname", "socket.gethostbyname_ex", "socket.gethostbyaddr",
                      "socket.getnameinfo", "socket.sendto", "socket.sendmsg"} or
            event.startswith(("subprocess.", "os.exec", "os.spawn")) or event == "os.system"):
            self.denied = True
            fail("NETWORK_OR_PROCESS_DENIED")


def worker(data, fmt, mime):
    # Refuse the internal stage if someone starts it under an ordinary
    # environment or working directory instead of the scrubbed wrapper.
    home = os.environ.get("HOME")
    if (set(os.environ) - WORKER_ENV_NAMES or not home or home != os.environ.get("TMPDIR") or
        os.path.abspath(home) != os.getcwd() or not os.path.basename(home).startswith("novarium-markitdown-")):
        fail("UNSAFE_WORKER_ENV")
    # Local process controls, not a sandbox against native libraries.
    resource.setrlimit(resource.RLIMIT_CPU, (12, 12))
    resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024 * 1024, 1536 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_RECEIPT, MAX_RECEIPT))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    audit = WorkerAudit()
    sys.addaudithook(audit)
    # urllib3 makes a harmless loopback IPv6 capability probe during import.
    # Load it before processing document bytes, then close that exception.
    import urllib3
    audit.initializing = False
    validate_input(data, fmt, mime)
    if fmt == "pdf":
        validate_pdf(data)
    else:
        validate_ooxml(data, fmt)
    from importlib.metadata import version
    if version("markitdown") != VERSION:
        fail("CONVERTER_VERSION_MISMATCH")
    # Register exactly one converter, no generic ZIP/browser/audio/URL path.
    import onnxruntime
    onnxruntime.disable_telemetry_events()
    from markitdown import MarkItDown, StreamInfo
    from markitdown._archive import ArchiveLimits
    from markitdown._pdf_limits import PdfLimits
    from markitdown.converters import DocxConverter, XlsxConverter, PptxConverter, PdfConverter
    engine = MarkItDown(enable_builtins=False, enable_plugins=False,
                        archive_limits=ArchiveLimits(max_member_bytes=MAX_MEMBER,
                            max_total_bytes=MAX_UNPACKED, max_entries=MAX_ENTRIES,
                            max_depth=1, max_compression_ratio=MAX_RATIO, ratio_grace_bytes=65536),
                        pdf_limits=PdfLimits(max_input_bytes=MAX_INPUT,
                            max_chars_per_page=20000, max_total_chars=MAX_OUTPUT,
                            max_output_chars=MAX_OUTPUT))
    engine.register_converter({"docx": DocxConverter, "xlsx": XlsxConverter,
                               "pptx": PptxConverter, "pdf": PdfConverter}[fmt]())
    result = engine.convert_stream(io.BytesIO(data),
        stream_info=StreamInfo(extension="." + fmt, mimetype=mime))
    if audit.denied:
        fail("NETWORK_OR_PROCESS_DENIED")
    markdown = result.markdown.strip()
    if not markdown:
        fail("NO_EXTRACTABLE_TEXT")
    if len(markdown.encode("utf-8")) > MAX_OUTPUT:
        fail("OUTPUT_TOO_LARGE")
    if "\x00" in markdown:
        fail("UNSAFE_OUTPUT")
    return {"ok": True, "format": fmt, "converter": "markitdown",
            "version": VERSION, "inputBytes": len(data),
            "inputSha256": hashlib.sha256(data).hexdigest(),
            "markdownSha256": hashlib.sha256(markdown.encode("utf-8")).hexdigest(),
            "markdown": markdown, "status": "preview_only",
            "limitations": LIMITATIONS[fmt]}


def convert(data, fmt, mime):
    validate_input(data, fmt, mime)
    # No parent secrets/proxy keys/HOME, no persistent output, only byte input.
    # A regular temporary stdout file + child RLIMIT_FSIZE bounds readback.
    with tempfile.TemporaryDirectory(prefix="novarium-markitdown-") as workdir:
        env = {"HOME": workdir, "TMPDIR": workdir, "LANG": "C.UTF-8",
               "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1",
               "MKL_NUM_THREADS": "1", "NUMEXPR_NUM_THREADS": "1"}
        with tempfile.TemporaryFile(dir=workdir) as output:
            try:
                completed = subprocess.run(
                    [sys.executable, "-I", os.path.abspath(__file__), "--worker",
                     "--format", fmt, "--mime", mime],
                    input=data, stdout=output, stderr=subprocess.DEVNULL,
                    env=env, cwd=workdir, timeout=WALL_SECONDS, check=False)
            except subprocess.TimeoutExpired:
                fail("CONVERSION_TIMEOUT")
            output.seek(0)
            raw = output.read(MAX_RECEIPT + 1)
        if len(raw) > MAX_RECEIPT:
            fail("OUTPUT_TOO_LARGE")
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeError):
            fail("CONVERSION_FAILED")
        if not isinstance(result, dict):
            fail("CONVERSION_FAILED")
        if result.get("ok") is not True:
            # Never relay unknown exception details, even from the child.
            code = result.get("error")
            if code in ERROR_CODES:
                fail(code)
            fail("CONVERSION_FAILED")
        if (completed.returncode != 0 or set(result) != {"ok", "format", "converter", "version", "inputBytes",
                "inputSha256", "markdownSha256", "markdown", "status", "limitations"} or
            result.get("status") != "preview_only" or result.get("converter") != "markitdown" or
            result.get("limitations") != LIMITATIONS[fmt] or
            result.get("format") != fmt or result.get("version") != VERSION or
            result.get("inputBytes") != len(data) or
            result.get("inputSha256") != hashlib.sha256(data).hexdigest() or
            not isinstance(result.get("markdown"), str) or
            not result["markdown"].strip() or
            result.get("markdownSha256") != hashlib.sha256(result["markdown"].encode("utf-8")).hexdigest() or
            len(result["markdown"].encode("utf-8")) > MAX_OUTPUT):
            fail("CONVERSION_FAILED")
        return result


ERROR_CODES = frozenset({
    "EMPTY_INPUT", "INPUT_TOO_LARGE", "MIME_MISMATCH", "FORMAT_MISMATCH",
    "ARCHIVE_LIMIT", "ARCHIVE_UNSAFE_PATH", "ARCHIVE_ENCRYPTED", "ARCHIVE_COMPRESSION",
    "ACTIVE_CONTENT", "UNSAFE_XML", "EXTERNAL_RELATIONSHIP", "PDF_ENCRYPTED_OR_RESTRICTED",
    "PDF_PAGE_LIMIT", "MALFORMED_PDF", "CONVERTER_VERSION_MISMATCH",
    "NETWORK_OR_PROCESS_DENIED", "UNSAFE_WORKER_ENV", "NO_EXTRACTABLE_TEXT", "OUTPUT_TOO_LARGE", "UNSAFE_OUTPUT",
    "CONVERSION_TIMEOUT", "CONVERSION_FAILED",
})


def main():
    class QuietParser(argparse.ArgumentParser):
        def error(self, _message):
            print(json.dumps({"ok": False, "error": "INVALID_ARGUMENT"}))
            raise SystemExit(2)
    parser = QuietParser(description="Local MarkItDown preview; stdin only", allow_abbrev=False)
    parser.add_argument("--format", required=True, choices=FORMATS)
    parser.add_argument("--mime", required=True)
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        data = sys.stdin.buffer.read(MAX_INPUT + 1)
        result = (worker if args.worker else convert)(data, args.format, args.mime)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Rejected as error:
        code = str(error) if str(error) in ERROR_CODES else "CONVERSION_FAILED"
    except Exception:
        code = "CONVERSION_FAILED"
    # No document excerpt, exception, name, or path in the error.
    print(json.dumps({"ok": False, "error": code}))
    return 1


if __name__ == "__main__":
    sys.exit(main())
