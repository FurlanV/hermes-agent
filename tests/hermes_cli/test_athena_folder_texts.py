"""Athena folders (F18 slice 15): each document's markdown copy under ``.athena/text/``, and what is known about it."""

from __future__ import annotations

import os

import pytest

from hermes_cli import athena_folder_texts as texts
from hermes_cli import athena_folders as af
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folder_files import list_files
from tests.hermes_cli.athena_folder_pdfs import text_pdf


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing() as c:
        yield c


@pytest.fixture
def folder(conn, tmp_path):
    return af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))[1]


def _put(folder, path: str, data: bytes) -> str:
    full = os.path.join(folder.path, "files", *path.split("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "wb") as handle:
        handle.write(data)
    return full


def _copy(folder, path: str) -> str:
    with open(os.path.join(folder.path, *texts.markdown_path(path).split("/")), encoding="utf-8") as handle:
        return handle.read()


def test_a_pdf_gets_its_markdown_at_its_path_under_athena_text(conn, folder):
    _put(folder, "paper.pdf", text_pdf("PAPER-PHRASE"))
    record = texts.convert_file(conn, folder.project_id, folder.path, "paper.pdf")
    assert record.status == texts.READY
    assert texts.markdown_path("paper.pdf") == ".athena/text/paper.pdf.md"
    assert "PAPER-PHRASE" in _copy(folder, "paper.pdf")
    assert [f.path for f in list_files(folder.path)] == ["paper.pdf"]  # the copy is not one of the folder's files


def test_two_files_with_one_name_in_different_sub_folders_each_have_their_own_copy(conn, folder):
    _put(folder, "2025/report.pdf", text_pdf("REPORT-2025"))
    _put(folder, "2026/report.pdf", text_pdf("REPORT-2026"))
    for path in ("2025/report.pdf", "2026/report.pdf"):
        texts.convert_file(conn, folder.project_id, folder.path, path)
    assert "REPORT-2025" in _copy(folder, "2025/report.pdf") and "REPORT-2026" not in _copy(folder, "2025/report.pdf")
    assert "REPORT-2026" in _copy(folder, "2026/report.pdf")


def test_removing_a_file_removes_its_copy_and_empty_directories(conn, folder):
    full = _put(folder, "2026/spring/a.pdf", text_pdf("A"))
    texts.convert_file(conn, folder.project_id, folder.path, "2026/spring/a.pdf")
    os.unlink(full)
    texts.remove_text(conn, folder.project_id, folder.path, "2026/spring/a.pdf")
    assert os.listdir(os.path.join(folder.path, ".athena", "text")) == []
    assert texts.records(conn, folder.project_id) == {}


def test_a_file_that_cannot_be_converted_has_no_copy_and_a_reason(conn, folder):
    _put(folder, "broken.pdf", b"%PDF-1.4 nothing here")
    record = texts.convert_file(conn, folder.project_id, folder.path, "broken.pdf")
    assert record.status == texts.FAILED and record.reason
    assert not os.path.exists(os.path.join(folder.path, ".athena"))
    file = list_files(folder.path)[0]
    assert texts.text_info(folder.path, record, file, False) == {"status": "failed", "reason": record.reason}


def test_text_formats_get_no_copy(conn, folder):
    _put(folder, "data.csv", b"a,b\n1,2\n")
    _put(folder, "notes.txt", b"hello")
    assert texts.convert_file(conn, folder.project_id, folder.path, "data.csv") is None
    assert texts.convert_file(conn, folder.project_id, folder.path, "notes.txt") is None
    assert not os.path.exists(os.path.join(folder.path, ".athena"))
    files = list_files(folder.path)
    assert texts.to_convert(conn, folder, files) == []
    assert all(texts.text_info(folder.path, None, f, False) is None for f in files)


def test_the_context_entries_list_a_copy_only_while_it_is_of_the_file_as_it_is(conn, folder):
    full = _put(folder, "paper.pdf", text_pdf("V1"))
    texts.convert_file(conn, folder.project_id, folder.path, "paper.pdf")
    [entry] = texts.context_entries(conn, folder, list_files(folder.path))
    assert entry.markdown == ".athena/text/paper.pdf.md"
    with open(full, "ab") as handle:
        handle.write(b"\n% changed")
    [entry] = texts.context_entries(conn, folder, list_files(folder.path))
    assert entry.markdown is None
    assert texts.to_convert(conn, folder, list_files(folder.path)) == ["paper.pdf"]


def test_a_copy_deleted_from_disk_is_not_listed_and_is_made_again(conn, folder):
    _put(folder, "paper.pdf", text_pdf("V1"))
    texts.convert_file(conn, folder.project_id, folder.path, "paper.pdf")
    os.unlink(os.path.join(folder.path, ".athena", "text", "paper.pdf.md"))
    [entry] = texts.context_entries(conn, folder, list_files(folder.path))
    assert entry.markdown is None
    assert texts.to_convert(conn, folder, list_files(folder.path)) == ["paper.pdf"]


def test_nothing_is_written_through_a_link_at_athena(conn, folder, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    os.symlink(outside, os.path.join(folder.path, ".athena"))
    _put(folder, "paper.pdf", text_pdf("A"))
    record = texts.convert_file(conn, folder.project_id, folder.path, "paper.pdf")
    assert record.status == texts.FAILED
    assert os.listdir(outside) == []


def test_nothing_is_written_through_a_link_inside_athena_text(conn, folder, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    os.makedirs(os.path.join(folder.path, ".athena", "text"))
    os.symlink(outside, os.path.join(folder.path, ".athena", "text", "2026"))
    _put(folder, "2026/paper.pdf", text_pdf("A"))
    assert texts.convert_file(conn, folder.project_id, folder.path, "2026/paper.pdf").status == texts.FAILED
    assert os.listdir(outside) == []


def test_a_link_at_the_copys_name_is_replaced_not_followed(conn, folder, tmp_path):
    victim = tmp_path / "victim.txt"
    victim.write_text("keep me")
    os.makedirs(os.path.join(folder.path, ".athena", "text"))
    os.symlink(victim, os.path.join(folder.path, ".athena", "text", "paper.pdf.md"))
    _put(folder, "paper.pdf", text_pdf("A"))
    texts.convert_file(conn, folder.project_id, folder.path, "paper.pdf")
    assert victim.read_text() == "keep me"
    assert not os.path.islink(os.path.join(folder.path, ".athena", "text", "paper.pdf.md"))


def test_a_file_linked_from_outside_is_never_read(conn, folder, tmp_path):
    secret = tmp_path / "secret.pdf"
    secret.write_bytes(text_pdf("SECRET-PHRASE"))
    os.symlink(secret, os.path.join(folder.path, "files", "linked.pdf"))
    assert texts.convert_file(conn, folder.project_id, folder.path, "linked.pdf") is None
    assert not os.path.exists(os.path.join(folder.path, ".athena"))


def test_a_path_leaving_files_is_refused(conn, folder, tmp_path):
    (tmp_path / "Athena" / "x.pdf").write_bytes(text_pdf("X"))
    assert texts.convert_file(conn, folder.project_id, folder.path, "../../x.pdf") is None
    assert texts.convert_file(conn, folder.project_id, folder.path, "/etc/hosts") is None


def test_records_go_with_the_project(conn, folder):
    _put(folder, "paper.pdf", text_pdf("A"))
    texts.convert_file(conn, folder.project_id, folder.path, "paper.pdf")
    pdb.delete_project(conn, folder.project_id)
    assert texts.records(conn, folder.project_id) == {}
