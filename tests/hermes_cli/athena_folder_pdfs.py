"""Small PDFs for the Athena folder conversion tests (F18 slices 15, 16, 31), written with the stdlib only.

Each page is one of:

- ``("text", "...")``: a real text layer (Helvetica);
- ``("image", None)``: a page that is only a picture (a scan): no text layer at all;
- ``("text+image", "...")``: a text layer with a page-sized picture drawn over it. anydoc takes such a page for a scan
  and refuses the whole PDF, though the page has text: the wrongly flagged page that slice 03 found in real papers.
"""

from __future__ import annotations

import zlib

_SIDE = 64
"""The picture's width and height in pixels: grey noise, so it does not compress to nothing."""


def _picture() -> bytes:
    pixels = bytes((x * 7 + y * 13 + (x * y) % 31) % 256 for y in range(_SIDE) for x in range(_SIDE))
    data = zlib.compress(pixels)
    return (b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray "
            b"/BitsPerComponent 8 /Filter /FlateDecode /Length %d >>\nstream\n" % (_SIDE, _SIDE, len(data))
            + data + b"\nendstream")


def _escape(text: str) -> bytes:
    return text.replace("\\", "").replace("(", "").replace(")", "").encode("latin-1")


def _text_ops(text: str) -> bytes:
    lines = [text[i:i + 80] for i in range(0, len(text), 80)] or [""]
    return b"BT /F1 11 Tf 72 720 Td 14 TL " + b" ".join(b"(" + _escape(line) + b") Tj T*" for line in lines) + b" ET"


_IMAGE_OPS = b"q 612 0 0 792 0 0 cm /Im1 Do Q"


def _page_ops(kind: str, text: str | None) -> bytes:
    if kind == "text":
        return _text_ops(text or "")
    if kind == "image":
        return _IMAGE_OPS
    if kind == "text+image":
        return _text_ops(text or "") + b" " + _IMAGE_OPS
    raise ValueError(kind)


def build_pdf(pages: list[tuple[str, str | None]]) -> bytes:
    """A PDF with ``pages`` (see the module's docstring), as bytes."""
    objs: list[bytes] = []

    def add(body: bytes) -> int:
        objs.append(body)
        return len(objs)

    font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    img = add(_picture())
    pages_id = len(objs) + 1 + 2 * len(pages)
    page_ids = []
    for kind, text in pages:
        ops = _page_ops(kind, text)
        content = add(b"<< /Length %d >>\nstream\n" % len(ops) + ops + b"\nendstream")
        page_ids.append(add(b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 612 792] /Contents %d 0 R "
                            b"/Resources << /Font << /F1 %d 0 R >> /XObject << /Im1 %d 0 R >> >> >>"
                            % (pages_id, content, font, img)))
    assert add(b"<< /Type /Pages /Kids [" + b" ".join(b"%d 0 R" % p for p in page_ids)
               + b"] /Count %d >>" % len(page_ids)) == pages_id
    catalog = add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages_id)
    body = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for n, obj in enumerate(objs, 1):
        offsets.append(len(body))
        body += b"%d 0 obj\n" % n + obj + b"\nendobj\n"
    xref = len(body)
    body += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    body += b"".join(b"%010d 00000 n \n" % off for off in offsets)
    body += b"trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, catalog, xref)
    return bytes(body)


PARAGRAPH = ("This page has a real text layer. It describes the cohort, the inclusion criteria and the statistical "
             "methods used in the study, so that a reader can follow the analysis. ") * 6


def text_pdf(*phrases: str) -> bytes:
    """A PDF whose every page has text: one page per phrase, each followed by :data:`PARAGRAPH`."""
    return build_pdf([("text", f"{phrase} {PARAGRAPH}") for phrase in phrases])
