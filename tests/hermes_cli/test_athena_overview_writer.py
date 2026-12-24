"""Athena projects (F37 slice 28): the request for a project's overview, and the check of what the model answers."""

from __future__ import annotations

import json
from typing import Any

import pytest

from hermes_cli import athena_overview_writer as writer
from hermes_cli.athena_overview import Line
from hermes_cli.athena_overview_writer import Message, NotRead, Reading, Route, TextRefused

LINES = [Line(4, "now", 0, "12 of 14 samples passed the filter", "athena"), Line(7, "decided", 0, "Use hg38", "user")]
BEFORE = [Message("k0", "user", "Which filter did we use?", 5.0)]
NEW = [Message("k1", "user", "Let\u2019s leave out  sample S05, its depth is 9.6x", 10.0),
       Message("k2", "tool", "samples,depth\nS01,31\nS05,9.6\nrate,0.95", 11.0, "read_file", "files/depth.csv"),
       Message("k3", "notice", "[System: the job finished with 14 samples]", 12.0),
       Message("k4", "assistant", "I suggest a depth limit of 20x.", 13.0)]
READING = Reading("Lab", "Depth", "s-1", LINES, ["Use T2T"], BEFORE, NEW)
NAMES = {message.key: f"m{n}" for n, message in enumerate((*BEFORE, *NEW), 1)}


def _raw(op="add", section="decided", text="Leave out sample S05", line=None, sources=(("m2", "leave out sample S05"),)):
    return {"op": op, "section": section, "text": text, "line": line,
            "sources": [{"id": name, "quote": quote} for name, quote in sources]}


def _checked(**raw):
    return writer.check(_raw(**raw), READING, NAMES)


def test_a_change_with_the_users_words_is_kept_with_its_source():
    change, why = _checked()
    assert why == "" and (change.op, change.section, change.text, change.line) == ("add", "decided", "Leave out sample S05", None)
    [source] = change.sources
    assert (source.kind, source.session_id, source.message, source.quote, source.typed, source.at) == (
        "chat", "s-1", "k1", "leave out sample S05", True, 10.0)
    file = _checked(section="now", text="S05 has a depth of 9.6", sources=[("m3", "S05,9.6")])[0].sources[0]
    assert (file.kind, file.path, file.typed) == ("file", "files/depth.csv", False)


@pytest.mark.parametrize("raw, why", [
    (dict(sources=[("m2", "leave out sample S06")]), "quote not in its message"),
    (dict(sources=[("m2", "x")]), "quote not in its message"),
    (dict(sources=[("m9", "leave out sample S05")]), "a source that was not given"),
    (dict(sources=[]), "no new message"),
    (dict(sources=[("m1", "Which filter")]), "no new message"),
    (dict(text="Limit of 20x", sources=[("m5", "a depth limit of 20x")]), "without the user's words"),
    (dict(section="open", text="Is 14 enough?", sources=[("m4", "finished with 14 samples")]), "without the user's words"),
    (dict(text="Leave out S05 (depth 8.8)"), "number not in what was given: 8.8"),
    (dict(text=""), "empty or too long"),
    (dict(text="x" * 201), "empty or too long"),
    (dict(op="remove", line=99), "no such line"),
    (dict(op="rename"), "not a change"),
    (dict(section="title"), "not a change"),
])
def test_what_does_not_hold_is_dropped(raw, why):
    assert _checked(**raw) == (None, why)
    assert writer.check("no", READING, NAMES) == (None, "not a change")


def test_numbers_are_compared_as_values_and_a_replace_of_nothing_is_an_add():
    assert _checked(section="now", text="95% of 14.0 samples", sources=[("m3", "rate,0.95")])[1] == ""
    assert _checked(op="replace", line=99)[0].op == "add"
    assert _checked(op="replace", line=4, section="now")[0].line == 4
    assert _checked(op="remove", line=4, section="now", text="ignored")[0].text == ""


def test_the_model_is_given_the_lines_the_messages_and_where_each_comes_from():
    given = json.loads(writer._request(READING, NAMES))
    assert given["overview"] == [
        {"line": 4, "section": "now", "text": "12 of 14 samples passed the filter", "owner": "athena"},
        {"line": 7, "section": "decided", "text": "Use hg38", "owner": "user"}]
    assert given["deleted"] == ["Use T2T"] and [one["id"] for one in given["earlier_messages"]] == ["m1"]
    assert [one["from"] for one in given["new_messages"]] == ["user", "tool", "notice", "assistant"]
    assert given["new_messages"][1]["source"] == "files/depth.csv"
    long = Message("k", "tool", "start " + "x" * 9000 + " end", 1.0)
    shown = writer._shown(long, "m1")["text"]
    assert len(shown) < 2100 and shown.startswith("start") and shown.endswith("end")


class _Asked:
    """A stand-in for the call: answers in turn, keeps what was asked."""

    def __init__(self, *answers: Any):
        self.answers, self.texts = list(answers), []

    def __call__(self, _route, text):
        self.texts.append(text)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


ROUTE = Route("custom:gw", "chosen", "http://127.0.0.1:1/v1", lambda: True)


def test_a_wrong_quote_may_be_corrected_once(monkeypatch):
    wrong = _raw(sources=[("m2", "leave out the sample")])
    asked = _Asked([wrong, _raw(section="now", text="9.6x for S05")], [_raw(), wrong])
    monkeypatch.setattr(writer, "_call", asked)
    assert [change.text for change in writer.ask(ROUTE, READING)] == ["9.6x for S05", "Leave out sample S05"]
    assert len(asked.texts) == 2 and "quote not in its message" in asked.texts[1]

    asked = _Asked([wrong, _raw(section="now", text="9.6x for S05")], NotRead("down"))  # the rest is kept
    monkeypatch.setattr(writer, "_call", asked)
    assert [change.text for change in writer.ask(ROUTE, READING)] == ["9.6x for S05"]
    asked = _Asked([_raw(text="")])  # nothing worth another request
    monkeypatch.setattr(writer, "_call", asked)
    assert writer.ask(ROUTE, READING) == [] and len(asked.texts) == 1


def test_text_the_providers_filter_refuses_is_asked_about_without_what_tools_read_and_then_passed_over(monkeypatch):
    asked = _Asked(TextRefused("refused"), [_raw(sources=[("m2", "leave out sample S05")])])
    monkeypatch.setattr(writer, "_call", asked)
    names = {"k0": "m1", "k1": "m2"}
    assert [change.text for change in writer.ask(ROUTE, READING)] == ["Leave out sample S05"]
    assert [one["from"] for one in json.loads(asked.texts[1])["new_messages"]] == ["user"] and names
    monkeypatch.setattr(writer, "_call", _Asked(TextRefused("refused"), TextRefused("refused")))
    assert writer.ask(ROUTE, READING) == []


def test_only_the_chosen_model_is_let_through():
    given = {"aux_task": writer.TASK, "model": "chosen", "base_url": "http://127.0.0.1:1/v1/"}
    refused = {"action": "block", "message": "Athena keeps a project's overview only with the model chosen for it."}
    assert writer.only_chosen_model(**given) == refused  # nobody asked
    for route, wanted in ((ROUTE, None), (Route("custom:gw", "chosen", "http://127.0.0.1:1/v1", lambda: False), refused)):
        token = writer._CHOSEN.set(route)
        try:
            assert writer.only_chosen_model(**given) == wanted
            assert writer.only_chosen_model(**{**given, "model": "another"}) == refused
            assert writer.only_chosen_model(**{**given, "base_url": "https://elsewhere/v1"}) == refused
            assert writer.only_chosen_model(aux_task="title", model="another", base_url="x") is None
        finally:
            writer._CHOSEN.reset(token)


def test_the_answer_may_come_with_words_around_it_or_as_reasoning():
    from types import SimpleNamespace as N

    def response(content, reasoning=None):
        return N(choices=[N(message=N(content=content, reasoning_content=reasoning))])
    assert writer._answered(response('Here: {"changes": []}')) == []
    assert writer._answered(response(None, '{"changes": [1]}')) == [1]
    for wrong in ("", "no", "[]", '{"changes": 3}', "{"):
        with pytest.raises(NotRead):
            writer._answered(response(wrong))
