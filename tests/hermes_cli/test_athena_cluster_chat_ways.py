"""Every way a chat's text starts an agent or a side task keeps a chat that used the HPC or Expedition on the models
allowed there (F38 slice 26).

The rule is Athena's own plugins, loaded from an athena checkout as an install loads them. The chat runs on a stand-in
model that is allowed; the other tasks are pinned to a second one, as Athena pins them to the role's default model.
What reached the second one is what is checked.
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from http.server import HTTPServer
from pathlib import Path

import pytest

from hermes_constants import get_hermes_home
from persistence.conversation.sessions import SessionLineageKind as Kind
from tests.fixtures.storage_seed import seed_messages, seed_session
from tests.hermes_cli.test_athena_folder_hooks import _agent, _Model, model_url, plugins, store

ATHENA = os.environ.get("ATHENA_REPO")
pytestmark = pytest.mark.skipif(not ATHENA, reason="needs an athena checkout (ATHENA_REPO)")

SECRET = "4411 variants in cohort Kestrel"
CHAT = "chat-1"
HISTORY = [{"role": "user", "content": "count the variants on the cluster"}, {"role": "assistant", "content": SECRET}]
_PLACES = {"hpc": ("hpc-cluster-chats.json", "athena-hpc-cluster-chat:", "hpc-models.json"),
           "expedition": ("expedition-chats.json", "athena-expedition-chat:", "expedition-models.json")}


class _Gateway(_Model):
    """The model the other tasks are pinned to."""

    requests: list = []


class _Other(_Model):
    """A third model, for a reviewer that is allowed and falls back."""

    requests: list = []
    status = 200

    def do_POST(self):
        if type(self).status == 200:
            return super().do_POST()
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        body = b'{"error": {"message": "model_not_found", "code": "model_not_found"}}'
        self.send_response(type(self).status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return None


def _serve(handler):
    handler.requests = []
    server = HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/v1"


class _Cluster:
    def __init__(self, store, model_url, gateway, other):
        self.store, self.model_url, self.gateway, self.other = store, model_url, gateway, other
        self.home = get_hermes_home()

    def allow(self, place, *models):
        """The administrator's list for a place: each (model, address)."""
        (self.home / "athena" / _PLACES[place][2]).write_text(json.dumps({
            "version": 1, "models": [{"id": name, "kind": "gateway", "model": name, "base_url": url}
                                     for name, url in models], "delegation_allowed": False}))

    def mark(self, place, *chats):
        name, prefix, _models = _PLACES[place]
        (self.home / "athena" / name).write_text(json.dumps({"version": 1, "chats": [
            hashlib.sha256(f"{prefix}{chat}".encode()).hexdigest()[:32] for chat in chats]}))

    def agent(self, session_id=CHAT):
        return _agent(self.model_url, self.store, session_id)

    def review(self, model="gateway-model", url=None):
        """``/review`` on ``model``: what the user is told when it does not start, else once it ended."""
        from agent.review_engine import start_review
        from terminal_backends.process_registry import process_registry
        self.config(review={"provider": "custom", "model": model, "base_url": url or self.gateway, "api_key": "k"})
        try:
            start_review(self.agent(), HISTORY)
        except ValueError as refused:
            return str(refused)
        return json.dumps(process_registry.completion_queue.get(timeout=30))

    def config(self, **auxiliary):
        (self.home / "config.yaml").write_text(json.dumps({
            "plugins": {"enabled": ["athena_hpc", "athena_expedition"]},
            "model": {"provider": "custom:main", "default": "test-model"},
            "providers": {"main": {"base_url": self.model_url, "api_key": "k", "models": {"test-model": {}}},
                          "gateway": {"base_url": self.gateway, "api_key": "k", "models": {"gateway-model": {}}}},
            "auxiliary": {"goal_judge": {"provider": "custom:gateway", "model": "gateway-model"},
                          "side_question": {"provider": "custom:gateway", "model": "gateway-model"},
                          "compression": {"provider": "custom:gateway", "model": "gateway-model"}, **auxiliary}}))


@pytest.fixture
def cluster(plugins, store, model_url):
    from agent.subagents import background
    background._reset_for_tests()
    home = get_hermes_home()
    (home / "athena").mkdir(exist_ok=True)
    (home / "plugins").mkdir(exist_ok=True)
    for name in ("athena_hpc", "athena_expedition"):
        (home / "plugins" / name).symlink_to(Path(ATHENA) / "client" / name / "src" / name, target_is_directory=True)
    (gateway_server, gateway), (other_server, other) = _serve(_Gateway), _serve(_Other)
    _Other.status = 200
    made = _Cluster(store, model_url, gateway, other)
    made.config()
    for place in _PLACES:
        made.allow(place, ("test-model", model_url))
    seed_session(store, CHAT, "local")
    seed_messages(store, CHAT, *HISTORY)
    plugins.discover_plugins()
    yield made
    deadline = time.monotonic() + 5
    while background.active_count() and time.monotonic() < deadline:
        time.sleep(0.02)
    background._reset_for_tests()
    gateway_server.shutdown()
    other_server.shutdown()


def _sent(handler=_Gateway):
    return json.dumps(handler.requests)


def _nothing_went_out():
    assert SECRET not in _sent() and _Gateway.requests == []


# ── /review ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(("place", "named"), [("hpc", "HPC cluster"), ("expedition", "Expedition")])
def test_a_review_of_a_marked_chat_sends_nothing_to_a_model_that_is_not_allowed(cluster, place, named):
    cluster.mark(place, CHAT)
    told = cluster.review()
    _nothing_went_out()
    assert named in told and "administrator allows" in told and "gateway" not in told


def test_a_review_runs_on_a_model_that_is_allowed_for_each_place_the_chat_used(cluster):
    cluster.mark("hpc", CHAT)
    cluster.allow("hpc", ("test-model", cluster.model_url), ("gateway-model", cluster.gateway))
    assert "MODEL-ANSWER" in cluster.review()
    assert SECRET in _sent()
    # The same chat used Expedition too, and the model is not on that list.
    _Gateway.requests.clear()
    cluster.mark("expedition", CHAT)
    assert "Expedition" in cluster.review()
    _nothing_went_out()
    cluster.allow("expedition", ("gateway-model", cluster.gateway))
    assert "MODEL-ANSWER" in cluster.review()


def test_an_allowed_name_at_another_address_is_not_the_allowed_model(cluster):
    cluster.mark("hpc", CHAT)
    cluster.allow("hpc", ("gateway-model", cluster.model_url))
    assert "HPC cluster" in cluster.review()
    _nothing_went_out()


def test_a_review_does_not_start_while_the_marks_cannot_be_read(cluster):
    (cluster.home / "athena" / _PLACES["hpc"][0]).write_text("{damaged")
    assert "cannot read which chats used the HPC cluster" in cluster.review()
    _nothing_went_out()


def test_a_review_of_a_chat_without_a_mark_works_as_before(cluster):
    cluster.mark("hpc", "another-chat")
    assert "MODEL-ANSWER" in cluster.review()
    assert SECRET in _sent()


def _falls_back_to_the_gateway(cluster, agent):
    agent._fallback_chain = [{"provider": "custom", "model": "gateway-model", "base_url": cluster.gateway, "api_key": "k"}]
    return agent


def test_a_reviewers_fallback_to_a_model_that_is_not_allowed_is_refused(cluster):
    from agent.review_engine import start_review
    from terminal_backends.process_registry import process_registry
    cluster.mark("hpc", CHAT)
    cluster.allow("hpc", ("test-model", cluster.other))
    _Other.status = 404
    parent = _falls_back_to_the_gateway(cluster, _agent(cluster.other, cluster.store, CHAT))
    start_review(parent, HISTORY)  # no reviewer is configured: it takes the chat's model and its fallbacks
    ended = json.dumps(process_registry.completion_queue.get(timeout=60))
    _nothing_went_out()
    assert "HPC cluster" in ended
    # Without the mark the same review does fall back.
    cluster.mark("hpc")
    start_review(parent, HISTORY)
    assert "MODEL-ANSWER" in json.dumps(process_registry.completion_queue.get(timeout=60))
    assert SECRET in _sent()


# ── subagents ────────────────────────────────────────────────────────────────


def test_a_finished_subagent_does_not_go_on_once_its_chat_used_the_cluster(cluster):
    parent = cluster.agent()
    from agent.subagents.spawn import delegate_task
    route = {"provider": "custom", "model": "gateway-model", "base_url": cluster.gateway, "api_key": "k"}
    first = json.loads(delegate_task(goal="say hello", parent_agent=parent, credentials_cfg=route))
    [entry] = first["results"]
    assert entry["status"] == "completed"
    _Gateway.requests.clear()
    cluster.mark("hpc", CHAT)
    went_on = delegate_task(action="continue", subagent_id=entry["subagent_id"], message=SECRET, parent_agent=parent)
    _nothing_went_out()
    assert "HPC cluster" in went_on


def test_a_subagent_of_a_subagent_counts_as_marked(cluster):
    seed_session(cluster.store, "helper", "subagent", parent_session_id=CHAT, lineage_kind=Kind.DELEGATE)
    seed_session(cluster.store, "helpers-helper", "subagent", parent_session_id="helper", lineage_kind=Kind.DELEGATE)
    cluster.mark("hpc", CHAT)
    _agent(cluster.gateway, cluster.store, "helpers-helper", "gateway-model").run_conversation(SECRET)
    _nothing_went_out()


# ── the other ways ───────────────────────────────────────────────────────────


def test_goal_the_judge_is_not_asked_about_a_marked_chat(cluster):
    from hermes_cli.goals import GoalManager
    goal = GoalManager(CHAT)
    goal.set("count the variants")
    cluster.mark("hpc", CHAT)
    decision = goal.evaluate_after_turn(SECRET)
    _nothing_went_out()
    assert decision["verdict"] == "continue"  # as when the judge cannot be reached
    cluster.mark("hpc")
    goal.evaluate_after_turn(SECRET)
    assert SECRET in _sent()


def test_loop_the_judge_of_until_is_not_asked_about_a_marked_chat(cluster):
    from hermes_cli.loops import LoopManager
    loop = LoopManager(CHAT)
    loop.set("look at the job", until="the job has ended")
    cluster.mark("hpc", CHAT)
    assert loop.fire_tick()
    loop.complete_tick(SECRET)
    _nothing_went_out()


def test_kanban_the_judge_of_a_card_is_not_asked_about_a_marked_chat(cluster):
    from hermes_cli.goals import run_kanban_goal_loop
    cluster.mark("hpc", CHAT)
    ended = run_kanban_goal_loop(
        task_id="card-1", goal_text="count the variants", run_turn=lambda _prompt: pytest.fail("no further turn"),
        task_status_fn=lambda: "running", block_fn=lambda _reason: None, first_response=SECRET,
        session_id_fn=lambda: CHAT)
    _nothing_went_out()
    assert ended["outcome"] == "stopped"  # as when the judge cannot be reached


@pytest.mark.parametrize("live", [True, False])
def test_btw_a_side_question_about_a_marked_chat_is_refused(cluster, live):
    from agent.side_question import answer_side_question
    cluster.mark("hpc", CHAT)
    runtime = {"model": "gateway-model", "provider": "custom", "base_url": cluster.gateway, "api_key": "k",
               "session_id": CHAT}
    try:
        answer = answer_side_question("how many?", HISTORY, parent_agent=cluster.agent() if live else None,
                                      main_runtime=runtime)
    except Exception as refused:
        answer = str(refused)
    _nothing_went_out()
    assert "HPC cluster" in answer


def test_refine_the_review_after_a_turn_is_refused_on_another_model(cluster):
    from agent.background_review import build_cache_parity_fork
    cluster.mark("hpc", CHAT)
    fork, _runtime, routed = build_cache_parity_fork(
        cluster.agent(), {"provider": "custom:gateway", "model": "gateway-model"}, max_iterations=2)
    assert routed
    fork.run_conversation("what is worth keeping?", conversation_history=HISTORY)
    _nothing_went_out()


def test_branch_a_branch_of_a_marked_chat_counts_as_marked(cluster):
    seed_session(cluster.store, "branch", "local", parent_session_id=CHAT, lineage_kind=Kind.BRANCH)
    seed_messages(cluster.store, "branch", *HISTORY)
    cluster.mark("hpc", CHAT)
    result = _agent(cluster.gateway, cluster.store, "branch", "gateway-model").run_conversation(
        "go on", conversation_history=HISTORY)
    _nothing_went_out()
    assert "HPC cluster" in result["final_response"]
    # A new chat takes nothing over.
    seed_session(cluster.store, "fresh", "local", parent_session_id=CHAT, lineage_kind=Kind.RESET)
    _agent(cluster.gateway, cluster.store, "fresh", "gateway-model").run_conversation("hello")
    assert len(_Gateway.requests) == 1


def test_compress_the_summary_of_a_marked_chat_is_refused_outside_a_turn(cluster):
    compressor = cluster.agent().context_compressor
    cluster.mark("hpc", CHAT)
    with pytest.raises(Exception, match="HPC cluster"):
        compressor._call_summary_llm([{"role": "user", "content": SECRET}], time.monotonic())
    assert compressor._micro_summarize_one(SECRET) is None
    _nothing_went_out()


def test_title_a_marked_chat_is_not_titled_by_another_model(cluster):
    from agent.title_generator import auto_title_session
    cluster.config(title_generation={"provider": "custom:gateway", "model": "gateway-model", "enabled": True})
    cluster.mark("hpc", CHAT)
    auto_title_session(cluster.store, CHAT, f"explain why there are {SECRET}", persistence=cluster.store)
    _nothing_went_out()


def test_preview_the_restart_agent_counts_as_marked(cluster, monkeypatch):
    from tui_gateway import server
    cluster.mark("hpc", CHAT)
    agent = _agent(cluster.gateway, cluster.store, CHAT, "gateway-model")
    done = []
    monkeypatch.setattr(server, "_sess", lambda _params, _rid: ({"agent": agent, "history": HISTORY}, None))
    monkeypatch.setattr(server, "_emit", lambda *_a: None)
    monkeypatch.setattr(server, "_spawn_side_agent", lambda *args, **_kw: done.append(args[5]()))
    server._methods["preview.restart"]("r", {"session_id": "ui-1", "url": "http://127.0.0.1:5173/"})
    _nothing_went_out()
    assert "HPC cluster" in done[0]


def test_preview_the_shared_gateways_restart_agent_counts_as_marked(cluster, monkeypatch):
    import asyncio
    from contextlib import nullcontext
    from types import SimpleNamespace
    from gateway import session_tui_side as side
    cluster.mark("hpc", CHAT)
    done, authority = [], SimpleNamespace(sessions={}, persistence=cluster.store)
    monkeypatch.setattr(side, "_admit", lambda *_a, **_kw: (None, None, "http://127.0.0.1:5173/", "preview_1"))
    monkeypatch.setattr(side, "_side_scope", lambda *_a: nullcontext())
    monkeypatch.setattr(side, "_side_agent", lambda _a, _p, _l, task_id, **_kw: _agent(
        cluster.gateway, None, task_id, "gateway-model"))
    monkeypatch.setattr(side, "_spawn", lambda _a, _r, _t, _e, body, holder: done.append(body()))
    monkeypatch.setattr("gateway.session_local_recovery.transcript_target", lambda _a, ref: ref.session_id)
    monkeypatch.setattr("gateway.session_persistence.authority_persistence", lambda _a: cluster.store)
    asyncio.run(side.preview_restart(SimpleNamespace(authority=authority), SimpleNamespace(session_id=CHAT), {}))
    _nothing_went_out()
    assert "HPC cluster" in done[0]


def test_oneshot_a_text_written_for_a_marked_chat_is_refused(cluster, monkeypatch):
    import asyncio
    from contextlib import nullcontext
    from types import SimpleNamespace
    from gateway import session_llm_oneshot as oneshot
    cluster.mark("hpc", CHAT)
    monkeypatch.setattr(oneshot, "authorize", lambda *_a: None)
    monkeypatch.setattr(oneshot, "_session_runtime", lambda *_a: lambda: None)
    monkeypatch.setattr("gateway.session_authorities.owner_scope", lambda _a: nullcontext())
    reply = asyncio.run(oneshot.oneshot(SimpleNamespace(authority=None), SimpleNamespace(session_id=CHAT), {
        "input": SECRET, "task": "goal_judge"}))
    with pytest.raises(Exception, match="HPC cluster"):
        reply.work()
    _nothing_went_out()
