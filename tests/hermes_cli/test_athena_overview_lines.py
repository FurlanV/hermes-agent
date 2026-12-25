"""Athena projects (F37 slice 28): the rules of the lines Athena writes in a project's overview."""

from __future__ import annotations

import json
import random

import pytest

from hermes_cli import athena_overview as overview
from hermes_cli import athena_overview_lines as rules
from hermes_cli import projects_db as pdb
from hermes_cli.athena_overview import OverviewRefused, Source
from hermes_cli.athena_overview_lines import Change

HPC, EXPEDITION = frozenset({"hpc"}), frozenset({"expedition"})


class Overview:
    """A project's overview, with a clock: a message ``m<n>`` was sent at ``n``."""

    def __init__(self, conn, project_id):
        self.conn, self.id, self.now = conn, project_id, 1000

    @staticmethod
    def said(at, *, by_user=True, chat="s-1", quote="as said"):
        return (Source("chat", chat, f"m{at}", quote=quote, typed=by_user, at=float(at)),)

    def apply(self, *changes, chat="s-1", places=frozenset()):
        self.now += 1
        with pdb.write_txn(self.conn):
            return rules.apply(self.conn, self.id, chat, changes, places, self.now)

    def add(self, section, text, at=1, *, places=frozenset(), **said):
        return self.apply(Change("add", section, text, self.said(at, **said)), places=places)

    def lines(self):
        return overview.lines_of(self.conn, self.id)

    def texts(self):
        return [line.text for line in self.lines()]

    def line(self, text):
        return next(line for line in self.lines() if line.text == text)

    def view(self):
        return overview.overview_view(self.conn, self.id, lambda session: f"Chat {session}")

    def suggestion(self, text):
        view = self.view()
        return next(line["suggestion"] for section in overview.SECTIONS for line in view[section] if line["text"] == text)

    def user(self, **sections):
        """The user saves the page: ``(text, id)`` for a line they changed."""
        self.now += 1
        ids = {line.text: line.id for line in self.lines()}

        def entry(line):
            text, line_id = line if isinstance(line, tuple) else (line, ids.get(line))
            return {"text": text, "id": line_id}
        overview.set_overview(self.conn, self.id, {
            section: [entry(line) for line in sections.get(section, [
                one.text for one in self.lines() if one.section == section])] for section in overview.SECTIONS},
            [{"id": line.id, "text": line.text} for line in self.lines()])

    def undo(self):
        self.now += 1
        rules.undo(self.conn, self.id, self.view()["update"]["id"], self.now)

    def answer(self, text, accept):
        self.now += 1
        rules.answer_suggestion(self.conn, self.id, self.suggestion(text)["id"], accept, self.now)


@pytest.fixture
def it(tmp_path, monkeypatch):
    from hermes_cli import athena_folders as af
    with pdb.connect_closing() as conn:
        _project, folder = af.make_managed_folder(conn, name="Lab", location=str(tmp_path / "Athena"))
        overview.ensure_schema(conn)
        made = Overview(conn, folder.project_id)
        monkeypatch.setattr(overview.time, "time", lambda: float(made.now))
        yield made


def test_a_line_of_the_user_only_gets_a_suggestion(it):
    it.user(decided=["Use hg38"])
    line = it.line("Use hg38")
    said = it.said(5)
    for change in (Change("replace", "decided", "Use T2T", said, line.id), Change("remove", "decided", "", said, line.id)):
        assert it.apply(change).suggested == 1
        assert [(one.text, one.owner) for one in it.lines()] == [("Use hg38", "user")]
    assert it.suggestion("Use hg38")["kind"] == "remove"  # the newer one is shown
    assert it.view()["update"] is None

    it.answer("Use hg38", accept=False)
    assert it.apply(Change("remove", "decided", "", it.said(6), line.id)).suggested == 0  # not from an older message
    assert it.apply(Change("replace", "decided", "Use T2T", it.said(it.now), line.id)).suggested == 1
    it.answer("Use hg38", accept=True)
    [taken] = it.lines()
    assert (taken.id, taken.text, taken.owner, taken.sources[0].kind) == (line.id, "Use T2T", "user", "chat")
    with pytest.raises(OverviewRefused) as refused:
        rules.answer_suggestion(it.conn, it.id, 99, True, it.now)
    assert refused.value.data() == {"reason": "overview_no_suggestion"}


def test_the_question_is_written_once_then_only_suggested(it):
    assert it.add("question", "Do both cohorts show the same rate?").changed == 1
    assert it.add("question", "Which caller finds more carriers?", 2).suggested == 1
    assert it.texts() == ["Do both cohorts show the same rate?"]
    assert it.suggestion("Do both cohorts show the same rate?")["text"] == "Which caller finds more carriers?"


@pytest.mark.parametrize("how", ["deleted", "undone", "dismissed"])
def test_what_the_user_took_away_comes_back_only_when_they_say_it_again(it, how):
    if how == "dismissed":
        it.user(decided=["Keep every sample"])
        it.apply(Change("replace", "decided", "Leave out sample S05", it.said(1), it.lines()[0].id))
        it.answer("Keep every sample", accept=False)
    else:
        it.add("decided", "Leave out sample S05")
        it.user(decided=[]) if how == "deleted" else it.undo()
    before = it.texts()
    later = it.now + 5
    it.add("decided", "Leave out sample S05")
    it.add("decided", "Sample S05 is excluded from it all")  # reworded, from the same message
    it.add("decided", "Leave out the sample S05", later, by_user=False)  # only a tool or Athena says it
    assert it.texts() == before
    it.add("decided", "Leave out sample S05", later)
    assert it.texts() == [*before, "Leave out sample S05"]


def test_undo_gives_back_the_lines_exactly_and_leaves_what_the_user_changed_since(it):
    it.apply(Change("add", "now", "12 samples read", it.said(1)), Change("add", "now", "Queue is waiting", it.said(2)),
             Change("add", "open", "Which depth?", it.said(3)))
    first, second, third = (it.line(text) for text in ("12 samples read", "Queue is waiting", "Which depth?"))
    before = it.lines()
    it.apply(Change("replace", "now", "14 samples read", it.said(4), first.id),
             Change("remove", "now", "", it.said(4), second.id), Change("replace", "decided", "Depth 20", it.said(4), third.id),
             Change("add", "open", "Who reviews it?", it.said(4)))
    view = it.view()
    assert view["update"] == {"id": view["update"]["id"], "at": it.now, "changes": 4, "session_id": "s-1",
                              "title": "Chat s-1", "removed": ["Queue is waiting"]}
    assert [line["changed"] for section in ("now", "decided", "open") for line in view[section]] == [True, True, True]
    it.undo()
    assert it.lines() == before and it.view()["update"] is None
    it.apply(Change("replace", "now", "14 samples read", it.said(4), first.id),
             Change("remove", "now", "", it.said(4), second.id))
    assert it.lines() == before  # neither the text nor the removal comes back from the same message

    it.apply(Change("replace", "now", "15 samples read", it.said(it.now + 1), first.id))
    it.user(now=[("15 samples, two batches", first.id), "Queue is waiting"])
    it.undo()
    assert it.line("15 samples, two batches").owner == "user"


def test_only_the_last_update_can_be_undone(it):
    it.add("now", "12 samples read")
    old = it.view()["update"]["id"]
    it.add("now", "Queue is waiting", 2)
    with pytest.raises(OverviewRefused) as refused:
        rules.undo(it.conn, it.id, old, it.now)
    assert refused.value.data() == {"reason": "overview_not_last"} and len(it.texts()) == 2


def test_nothing_is_said_twice_and_a_section_has_room_for_a_few(it):
    it.add("now", "12 of 14 samples passed the filter")
    assert it.add("now", "12 of the 14 samples passed the filter", 2).changed == 0
    assert it.add("decided", "12 of 14 samples passed the filter", 2).changed == 0  # nor in another section
    for n, text in enumerate(("Alignment runs", "Waiting for Ana", "Table one drafted", "Fifth thing"), 3):
        it.add("now", text, n)
    assert len(it.texts()) == rules.ROOM["now"]
    # A line that leaves in the same update makes room.
    it.apply(Change("add", "now", "Fifth thing", it.said(9)),
             Change("remove", "now", "", it.said(9), it.line("Alignment runs").id))
    assert "Fifth thing" in it.texts() and len(it.texts()) == rules.ROOM["now"]


def test_a_line_from_the_hpc_is_out_of_reach_of_other_chats(it):
    it.add("now", "4411 variants on the cluster", places=HPC)
    [line] = it.lines()
    assert line.places == HPC
    for places in (frozenset(), EXPEDITION):
        done = it.apply(Change("replace", "now", "5000 variants", it.said(5), line.id), places=places)
        assert done.refused[0][1] == "a line from another place"
    it.add("now", "Public fact", 6)
    public = it.line("Public fact")
    it.apply(Change("replace", "now", "Public fact, counted on the HPC", it.said(7), public.id), places=HPC)
    assert it.line("Public fact, counted on the HPC").places == HPC
    it.apply(Change("replace", "now", "Checked in Expedition too", it.said(8), public.id), places=HPC | EXPEDITION)
    assert it.view()["now"][1]["places"] == ["expedition", "hpc"]


def test_a_deleted_chats_words_leave_every_place_they_were_kept(it):
    secret = "the words I typed"
    it.user(decided=["Mine"])
    it.add("now", "12 samples read", quote=secret)
    it.apply(Change("replace", "now", "14 samples read", it.said(2, quote=secret), it.lines()[1].id),
             Change("replace", "decided", "Not mine", it.said(2, quote=secret), it.lines()[0].id))
    it.conn.execute(f"INSERT INTO {overview.READS} (project_id, session_id, since, through) VALUES (?, 's-1', 0, 0)",
                    (it.id,))
    it.conn.commit()
    rules.chats_deleted(it.conn, ["s-1"])
    dump = "\n".join(str(tuple(row)) for (table,) in it.conn.execute(
        "SELECT name FROM sqlite_master WHERE name LIKE 'athena_overview%' AND type = 'table'").fetchall()
        for row in it.conn.execute(f"SELECT * FROM {table}"))
    assert secret not in dump
    source = it.view()["now"][0]["sources"][0]
    assert (source["gone"], source["quote"], source["title"]) == (True, None, None)
    assert it.conn.execute(f"SELECT COUNT(*) FROM {overview.READS}").fetchone()[0] == 0
    it.undo()  # still exact, without the words
    assert "12 samples read" in it.texts()


def test_the_lines_that_rest_on_a_chat_alone_can_go_with_it(it):
    both = (*it.said(1), *it.said(2, chat="s-2"))
    it.apply(Change("add", "now", "Only from one chat", it.said(1)), Change("add", "now", "Two chats say so", both))
    it.user(decided=["Mine"])
    assert rules.forget_chat(it.conn, "s-1", False, it.now) == 1 and len(it.texts()) == 3
    assert rules.forget_chat(it.conn, "s-1", True, it.now) == 1
    assert sorted(it.texts()) == ["Mine", "Two chats say so"] and it.view()["update"] is None
    assert rules.forget_chat(it.conn, "s-9", True, it.now) == 0


def test_in_random_histories_the_users_lines_stay_and_undo_is_exact(it):
    rnd = random.Random(7)
    words = ["alpha", "beta", "gamma", "delta", "eps", "zeta", "eta", "theta"]
    undone = answered = 0

    def shown():
        return [(line.id, line.section, line.text, line.owner, line.places, line.sources) for line in it.lines()]
    for step in range(260):
        lines, act = it.lines(), rnd.random()
        theirs = {line.id: line.text for line in lines if line.owner == "user"}
        if act < 0.6:
            changes = []
            for op in rnd.choices(("add", "replace", "remove"), k=rnd.randint(1, 3)):
                line = rnd.choice(lines) if lines and op != "add" else None
                if op == "add" or line is not None:
                    text = f"{rnd.choice(words)} {rnd.choice(words)} {step}"
                    changes.append(Change(op, rnd.choice(("now", "decided", "open")), "" if op == "remove" else text,
                                          it.said(it.now + 1), line.id if line else None))
            before = shown()
            made = it.apply(*changes, places=rnd.choice((frozenset(), HPC)))
            assert {line.id: line.text for line in it.lines() if line.owner == "user"} == theirs
            if made.changed and rnd.random() < 0.4:
                it.undo()
                assert shown() == before
                undone += 1
        elif act < 0.7 and lines:
            picked = rnd.choice(lines)
            it.user(**{picked.section: [(f"mine {step}", one.id) if one.id == picked.id else one.text
                                        for one in lines if one.section == picked.section]})
            assert it.line(f"mine {step}").owner == "user"
        elif act < 0.8 and lines:
            picked = rnd.choice(lines)
            it.user(**{picked.section: [one.text for one in lines if one.section == picked.section and one != picked]})
            assert picked.text not in it.texts()
        else:
            waiting = [line["text"] for section in overview.SECTIONS for line in it.view()[section] if line["suggestion"]]
            if waiting:
                it.answer(rnd.choice(waiting), accept=rnd.random() < 0.5)
                answered += 1
    assert undone > 10 and answered > 10
    for (stored,) in it.conn.execute(f"SELECT sources FROM {overview.SUGGESTIONS}"):
        assert json.loads(stored)
