"""Athena folders (F18): the directory name a folder gets on disk.

A user names a folder with anything they can type. Its directory must be a name every system
accepts, because a Profile's folders may be read from macOS, Windows or Linux (a synced
``Documents``, a copied home). :func:`safe_dir_name` makes one from the typed name; the name
the user typed stays the project's name in the store. Two folders may have the same name:
the caller picks a free directory with :func:`numbered`, never reusing one that exists.

The rules hold on every system, whatever this one accepts:

- characters Windows refuses (``< > : " / \\ | ? *``) and control characters become ``-``;
- leading dots and spaces go (no hidden directory), and so do trailing dots and spaces
  (Windows drops them, so ``a.`` and ``a`` would be one directory there);
- Windows's reserved device names (``CON``, ``PRN``, ``AUX``, ``NUL``, ``COM1``–``COM9``,
  ``LPT1``–``LPT9``, also with an extension or a superscript digit) get a ``_`` after them;
- the name is cut to :data:`MAX_NAME_CHARS` characters, which keeps a long Windows path short
  and stays well under every system's 255-byte limit;
- a name with nothing left is :data:`FALLBACK_NAME`.

Text is NFC-normalised first, so the same typed name gives the same directory name on a
system that stores names decomposed (macOS) and one that does not.
"""

from __future__ import annotations

import re
import unicodedata

MAX_NAME_CHARS = 60
"""The longest directory name, in characters, before a `` 2`` suffix."""
FALLBACK_NAME = "Folder"
"""The directory name for a typed name with nothing usable in it ("...", "///")."""

_UNSAFE = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')
_RESERVED = re.compile(r"^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$", re.IGNORECASE)
_EDGE_STRIP = " ."


def _cut(name: str, limit: int) -> str:
    return name[:limit].rstrip(_EDGE_STRIP)


def is_reserved(name: str) -> bool:
    """Whether Windows keeps ``name`` for a device: it reserves the stem before the first dot."""
    return bool(_RESERVED.match(name.partition(".")[0].rstrip(" ")))


def _unreserved(name: str) -> str:
    """``CON`` → ``CON_``, ``con.txt`` → ``con_.txt``."""
    stem, dot, rest = name.partition(".")
    return f"{stem}_{dot}{rest}" if is_reserved(name) else name


def safe_dir_name(name: str) -> str:
    """A directory name every system accepts, made from what the user typed."""
    text = unicodedata.normalize("NFC", str(name or ""))
    text = _UNSAFE.sub("-", text)
    text = " ".join(text.split())  # tabs, newlines and runs of spaces become one space
    text = _cut(text.lstrip(_EDGE_STRIP), MAX_NAME_CHARS)
    return _unreserved(text) if text else FALLBACK_NAME


def numbered(base: str, n: int) -> str:
    """The ``n``-th candidate for ``base``: ``base`` itself, then ``base 2``, ``base 3``… The suffix
    never pushes the name past :data:`MAX_NAME_CHARS`."""
    if n <= 1:
        return base
    suffix = f" {n}"
    return _unreserved(_cut(base, MAX_NAME_CHARS - len(suffix)) or FALLBACK_NAME) + suffix
