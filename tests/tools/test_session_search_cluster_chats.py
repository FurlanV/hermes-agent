"""Chats that used the HPC or Expedition stay out of other chats' search (F38 slice 10).

The marks are written as the Desktop writes them, and every way ``session_search`` reaches another chat is tried
against a real store.
"""

import hashlib
import json

import pytest

from hermes_cli import athena_chat_access as access
from hermes_constants import get_hermes_home
from persistence.conversation.sessions import SessionLineageKind as Kind
from persistence_assembly import open_persistence, profile_scope
from tests.fixtures.storage_seed import seed_messages, seed_session
from tools.session_search_tool import session_search

PHRASE = "quokka"
TITLE = "Zebrafish cohort counts"
_FILES = {"hpc": ("hpc-cluster-chats.json", "athena-hpc-cluster-chat:"),
          "expedition": ("expedition-chats.json", "athena-expedition-chat:")}


def _mark(place, *chats):
    name, prefix = _FILES[place]
    path = get_hermes_home() / "athena" / name
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps({"version": 1, "chats": [
        hashlib.sha256(f"{prefix}{chat}".encode()).hexdigest()[:32] for chat in chats]}))


class _Chats:
    def __init__(self, store):
        self.store = store

    def add(self, sid, *texts, title=None, end=None, **fields):
        seed_session(self.store, sid, fields.pop("source", "local"), title=title, **fields)
        ids = [seed_messages(self.store, sid, {"role": "user" if i % 2 == 0 else "assistant", "content": text})[0]
               for i, text in enumerate(texts)]
        if end:
            self.store.sessions.end(sid, end)
        return ids

    def ask(self, asking, **args):
        text = session_search(persistence=self.store, current_session_id=asking, **args)
        return json.loads(text), text

    def found(self, asking, query=PHRASE):
        return [hit["session_id"] for hit in self.ask(asking, query=query, limit=10)[0]["results"]]


@pytest.fixture
def chats():
    with open_persistence(profile_scope(), eager=True) as store:
        yield _Chats(store)


@pytest.fixture
def cluster(chats):
    """A chat on the HPC, a plain one, and the ones that ask."""
    chats.anchor = chats.add("on-hpc", f"count the {PHRASE} samples", f"there are 4411 {PHRASE} samples", title=TITLE)[1]
    chats.add("plain", "the weather is fine", "it is", title="Weather")
    for asking in ("gateway", "hpc", "expedition", "both"):
        chats.add(asking, "hello", "hi")
    _mark("hpc", "on-hpc", "hpc", "both")
    _mark("expedition", "expedition", "both")
    return chats


def _ways(anchor):
    return {"search": {"query": PHRASE}, "search any word": {"query": f"{PHRASE} nowhere"}, "title": {"query": TITLE},
            "recent": {}, "inside one chat": {"query": PHRASE, "session_id": "on-hpc"},
            "by id": {"session_id": "on-hpc"}, "by link": {"session_id": "default/on-hpc"},
            "scroll": {"session_id": "on-hpc", "around_message_id": anchor},
            "scroll from another chat": {"session_id": "plain", "around_message_id": anchor}}


@pytest.mark.parametrize("asking", ["gateway", "expedition", None])
def test_no_way_in_reaches_a_chat_that_used_the_hpc(cluster, asking):
    for way, args in _ways(cluster.anchor).items():
        if way == "by link":
            args = {"session_id": args["session_id"].replace("default", _own_profile())}
        _answer, text = cluster.ask(asking, **args)
        assert "4411" not in text and "on-hpc" not in text, way
        # The model's own words come back in "query"; nothing of the chat does.
        assert TITLE not in text.replace(json.dumps(args.get("query", "")), ""), way


def _own_profile():
    from hermes_cli.profiles import get_active_profile_name
    name = get_active_profile_name()
    return "default" if name == "custom" else name


@pytest.mark.parametrize("asking", ["hpc", "both"])
def test_a_chat_marked_for_the_hpc_reaches_it_every_way(cluster, asking):
    for way, args in _ways(cluster.anchor).items():
        if way not in ("by link", "scroll from another chat"):
            answer, text = cluster.ask(asking, **args)
            assert answer["success"] is True and "on-hpc" in text, way
    assert "4411" in cluster.ask(asking, session_id="on-hpc")[1]


def test_a_chat_that_used_both_needs_both(chats):
    for sid in ("two", "hpc", "expedition", "both"):
        chats.add(sid, f"{PHRASE} here" if sid == "two" else "hello")
    _mark("hpc", "two", "hpc", "both")
    _mark("expedition", "two", "expedition", "both")
    assert {asking: chats.found(asking) for asking in ("hpc", "expedition", "both")} == {
        "hpc": [], "expedition": [], "both": ["two"]}


def test_the_answer_says_that_chats_were_left_out_and_no_more(cluster):
    for args in ({"query": "weather"}, {"query": "nothing like it"}, {}):
        answer, text = cluster.ask("gateway", **args)
        assert answer["left_out"] == access.LEFT_OUT
        assert TITLE not in text and "on-hpc" not in text and not any(char.isdigit() for char in answer["left_out"])
    refused, _text = cluster.ask("gateway", session_id="on-hpc")
    assert refused["success"] is False and refused["error"] == access.CHAT_REFUSED
    # The same answer whether the chat is there or not.
    assert cluster.ask("gateway", session_id="never-was")[0]["error"] == access.CHAT_REFUSED


@pytest.mark.parametrize("damage", ["{not json", "[]", '{"chats": "x"}'])
def test_with_a_damaged_file_of_marks_only_the_chat_itself_is_read(cluster, damage):
    cluster.add("early", f"the {PHRASE} plan", end="compression")
    cluster.add("late", "going on", parent_session_id="early")
    (get_hermes_home() / "athena" / _FILES["expedition"][0]).write_text(damage)
    assert cluster.found("late") == ["early"]
    assert cluster.ask("late", session_id="late")[0]["success"] is True
    for asking in ("late", "hpc", "both"):
        answer, text = cluster.ask(asking)
        assert not {"plain", "on-hpc", "gateway"} & {row["session_id"] for row in answer["results"]}
        assert answer["left_out"] == access.MARKS_UNREADABLE
        assert cluster.ask(asking, session_id="plain")[0]["success"] is False
        assert "4411" not in text


def test_a_long_chat_finds_its_own_earlier_part(chats):
    [_first, anchor] = chats.add("early", f"count the {PHRASE}", f"4411 {PHRASE}", end="compression")
    chats.add("late", "going on", "yes", parent_session_id="early")
    chats.add("other", "hello")
    _mark("hpc", "late")  # the cluster was used after the compression, so the mark is on the later part
    assert chats.found("late") == ["early"]
    for args in ({"session_id": "early"}, {"session_id": "early", "query": PHRASE},
                 {"session_id": "early", "around_message_id": anchor}):
        assert "4411" in chats.ask("late", **args)[1]
    # The mark on one part holds for all of the chat.
    assert chats.found("other") == [] and "4411" not in chats.ask("other", session_id="early")[1]


def test_three_hundred_hits_in_cluster_chats_do_not_hide_the_one_elsewhere(chats):
    busy = [f"busy-{i}" for i in range(6)]
    for sid in busy:
        chats.add(sid, *[f"{PHRASE} {PHRASE} {i}" for i in range(50)])
    chats.add("elsewhere", f"one long line about many other things and one {PHRASE} at its end")
    chats.add("gateway", "hello")
    _mark("hpc", *busy)
    assert chats.found("gateway") == ["elsewhere"]
    assert chats.found("elsewhere") == []  # its own words are in its context already, and nothing else is said


def test_many_recent_cluster_chats_do_not_empty_the_recent_list(chats):
    chats.add("older", "hello there")
    busy = [f"busy-{i}" for i in range(40)]
    for sid in busy:
        chats.add(sid, f"a {PHRASE}")
    _mark("hpc", *busy)
    assert [row["session_id"] for row in chats.ask(None)[0]["results"]] == ["older"]


def test_what_took_over_a_cluster_chats_text_counts_as_one(chats):
    chats.add("source", f"the {PHRASE}", end="branched")
    chats.add("branch", f"the {PHRASE}", parent_session_id="source", lineage_kind=Kind.BRANCH, end="compression")
    chats.add("branch-late", f"more {PHRASE}", parent_session_id="branch")
    chats.add("subagent", f"a {PHRASE} job", parent_session_id="source", lineage_kind=Kind.DELEGATE)
    chats.add("fresh", f"a public {PHRASE}", parent_session_id="source", lineage_kind=Kind.RESET)
    chats.add("gateway", "hello")
    _mark("hpc", "source")
    assert chats.found("gateway") == ["fresh"]
    for sid in ("source", "branch", "branch-late", "subagent"):
        assert chats.ask("gateway", session_id=sid)[0]["success"] is False, sid
    # A branch holds the marked chat's text, so it is kept on allowed models and may read it.
    assert chats.ask("branch-late", session_id="source")[0]["success"] is True
    assert chats.ask("fresh", session_id="source")[0]["success"] is False


def test_a_chat_whose_subagent_used_the_cluster_is_kept_back_too(chats):
    chats.add("lead", f"the subagent found a {PHRASE}")
    chats.add("worker", "counting", parent_session_id="lead", lineage_kind=Kind.DELEGATE)
    chats.add("gateway", "hello")
    _mark("hpc", "worker")
    assert chats.found("gateway") == []


def test_chats_without_a_mark_find_each_other_as_before(chats):
    chats.add("one", f"a {PHRASE}", title="One")
    chats.add("two", "hello")
    before = [chats.ask("two", **args)[1] for args in ({"query": PHRASE}, {}, {"session_id": "one"})]
    assert '"one"' in before[0] and "left_out" not in before[0]
    _mark("hpc")  # the Desktop's file with no chat in it
    assert [chats.ask("two", **args)[1] for args in ({"query": PHRASE}, {}, {"session_id": "one"})] == before
    _mark("hpc", "another")
    assert [chats.ask("two", **args)[1] for args in ({"query": PHRASE}, {}, {"session_id": "one"})] == before


def test_a_long_list_of_chats_fits_the_search(chats, monkeypatch):
    from persistence.sqlite.conversation._store import search
    monkeypatch.setattr(search, "_MAX_BOUND_SESSION_IDS", 2)
    for i in range(4):
        chats.add(f"chat-{i}", f"a {PHRASE}")
    chats.add("on-hpc", f"a {PHRASE}")
    _mark("hpc", "on-hpc")
    assert sorted(chats.found("chat-0")) == ["chat-1", "chat-2", "chat-3"]


# ── another profile's chats ──────────────────────────────────────────────────


@pytest.fixture
def other_profile(monkeypatch, tmp_path):
    from hermes_cli import profiles
    home = tmp_path / "other"
    home.mkdir()
    (home / "config.yaml").write_text("{}\n")
    with open_persistence(profile_scope(home=home), eager=True) as store:
        _Chats(store).add("theirs", f"a {PHRASE}")
    monkeypatch.setattr(profiles, "get_profile_dir", lambda name: home if name == "other" else get_hermes_home())
    monkeypatch.setattr(profiles, "profile_exists", lambda _name: True)
    return home


@pytest.mark.parametrize("args", [{"profile": "other"}, {"profile": "other", "query": PHRASE},
                                  {"session_id": "other/theirs"}])
def test_another_profiles_chats_are_refused_where_chats_are_marked(chats, other_profile, monkeypatch, args):
    chats.add("asking", "hello")
    assert "theirs" in chats.ask("asking", **args)[1]  # hermes without Athena: as before
    _mark("hpc")
    answer, text = chats.ask("asking", **args)
    assert answer["success"] is False and access.PROFILE_REFUSED in answer["error"] and PHRASE not in text.replace(
        f'"query": "{PHRASE}"', "")
    (get_hermes_home() / "athena" / _FILES["hpc"][0]).unlink()
    monkeypatch.setattr("hermes_cli.athena_folder_sync._managed_athena", lambda: {"brand": True})
    assert access.PROFILE_REFUSED in chats.ask("asking", **args)[0]["error"]


def test_naming_the_own_profile_is_no_way_around(cluster, other_profile):
    for args in ({"session_id": "on-hpc"}, {"query": PHRASE}, {}):
        _answer, text = cluster.ask("gateway", profile="default", **args)
        assert "4411" not in text and "on-hpc" not in text
    assert cluster.ask("gateway", profile="default", session_id="plain")[0]["success"] is True
    assert cluster.ask("hpc", profile="default", session_id="on-hpc")[0]["success"] is True


# ── what a chat's text came from ─────────────────────────────────────────────


def test_sources_of_a_chat(chats):
    chats.add("root", "a", end="compression")
    chats.add("next", "b", parent_session_id="root")
    chats.add("branch", "b", parent_session_id="next", lineage_kind=Kind.BRANCH)
    chats.add("helper", "c", parent_session_id="branch", lineage_kind=Kind.DELEGATE)
    chats.add("fresh", "d", parent_session_id="branch", lineage_kind=Kind.RESET)
    assert set(access.sources_of("helper", chats.store)) == {"helper", "branch", "next", "root"}
    assert access.sources_of("fresh", chats.store) == ("fresh",)
    assert access.sources_of("unknown", chats.store) == ("unknown",)
    # Without a store given, the active profile's is read; a side agent's start is remembered.
    access.starts_from("side", "next")
    assert set(access.sources_of("side")) == {"side", "next", "root"}
