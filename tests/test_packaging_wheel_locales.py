"""The wheel carries the bundled locale catalogs.

A wheel install has no source tree beside ``agent/``. ``agent.i18n._locales_dir`` then looks for
``<site-packages>/locales``, so the wheel must put the catalogs there. Without them every ``t()`` call
returns its bare key, and a user sees ``display.review.summary_callback`` in the chat.
"""

import os
import subprocess
import sys
import zipfile

from tests.test_packaging_build_guard import _build_artifact

_PROBE = """
import agent, agent.i18n as i18n
print(agent.__file__)
print(i18n.t("display.review.summary_callback", summary="Memory updated"))
"""


def test_wheel_install_translates_without_a_locale_pointer(tmp_path):
    result = _build_artifact("wheel", tmp_path, nix_build=True)
    assert result.returncode == 0, result.stderr[-2000:]
    (wheel,) = tmp_path.glob("hermes_agent-*.whl")
    site = tmp_path / "site"
    with zipfile.ZipFile(wheel) as archive:
        archive.extractall(site)

    # The unpacked wheel comes first on the path, so it shadows the checkout this test runs from. No
    # HERMES_BUNDLED_LOCALES: the launchers of a wheel install do not set it.
    home = tmp_path / "home"
    home.mkdir()
    env = {k: v for k, v in os.environ.items() if k not in ("HERMES_BUNDLED_LOCALES", "HERMES_LANGUAGE")}
    env.update(PYTHONPATH=os.pathsep.join([str(site), *(p for p in sys.path if p)]), HERMES_HOME=str(home),
               PYTHONDONTWRITEBYTECODE="1", PYTHONIOENCODING="utf-8")
    probe = subprocess.run([sys.executable, "-c", _PROBE], cwd=tmp_path, env=env, text=True,
                           encoding="utf-8", capture_output=True, check=False)
    assert probe.returncode == 0, probe.stderr[-2000:]
    module_file, line = probe.stdout.strip().splitlines()[-2:]
    assert module_file.startswith(str(site)), f"the probe imported the checkout, not the wheel: {module_file}"
    assert line == "💾 Self-improvement review: Memory updated"
