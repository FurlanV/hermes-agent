"""Athena projects (F39 slice 13): the Desktop's main process refuses to copy a file whose name says it holds a password
or a key (``apps/desktop/electron/athena/project-secret-names.ts``). Here it is asked beside hermes's own rule, so the two
cannot come apart."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from hermes_cli.athena_folder_listing import looks_secret

MAIN = Path(__file__).parents[2] / "apps/desktop/electron/athena/project-secret-names.ts"
ASK = """const { looksSecret } = await import(process.argv[1]);
console.log(JSON.stringify(JSON.parse(process.argv[2]).map(looksSecret)));"""
SECRET = [".env", "a/.env.local", ".ENV.staging", ".env.\u017ftaging", ".env.other", "x/.envrc", "id_rsa", "id_ed25519.old", ".netrc",
          "_netrc", ".pgpass", "server.pem", "keys/Lab.PFX", "db.kdbx", "prod.env", ".ssh/config", "x/.gnupg/a",
          ".aws/credentials", "x\\.ssh\\known"]
PLAIN = ["age.csv", ".env.example", ".env.sample", "id_rsa.pub", "environment.yml", "env", "pem", "notes.txt", "ssh/config",
         "aws/credentials", "a.pem.txt", ".pem", "id_card.png"]


def test_main_and_hermes_name_the_same_files():
    node = shutil.which("node")
    if node is None:
        pytest.skip("no node")
    asked = subprocess.run([node, "--input-type=module", "-e", ASK, MAIN.as_uri(), json.dumps(SECRET + PLAIN)],
                           capture_output=True, text=True, timeout=60, check=False)
    if "ERR_UNKNOWN_FILE_EXTENSION" in asked.stderr:
        pytest.skip("this node reads no TypeScript")
    assert asked.returncode == 0, asked.stderr
    said = json.loads(asked.stdout)
    assert said == [looks_secret(name) for name in SECRET + PLAIN]
    assert said == [True] * len(SECRET) + [False] * len(PLAIN)
