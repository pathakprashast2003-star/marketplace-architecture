"""Shared test setup.

Tests talk to the local dev server at $KINLO_BASE_URL (default http://localhost:3000).
If nothing is listening there, a dev_server.py is started for the test run and stopped afterwards.
If an OLD dev_server.py (from before routes.json / mocks/) is listening, the run stops with a clear message,
because its answers no longer match the pages.
"""
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")


def _listening(host, port):
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


def _is_current_server():
    try:
        urllib.request.urlopen(BASE_URL + "/api/__kinlo_probe", timeout=3)
    except urllib.error.HTTPError as e:
        try:
            return e.code == 404 and json.loads(e.read() or b"{}").get("error") == "not_mocked"
        except ValueError:
            return False
    except OSError:
        return False
    return False


@pytest.fixture(scope="session", autouse=True)
def dev_server():
    url = urlsplit(BASE_URL)
    host, port = url.hostname or "localhost", url.port or 80
    proc = None
    if not _listening(host, port):
        if host not in ("localhost", "127.0.0.1"):
            pytest.exit(f"Nothing is listening at {BASE_URL}", returncode=2)
        proc = subprocess.Popen([sys.executable, os.path.join(ROOT, "dev_server.py"), str(port)], cwd=ROOT,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            if _listening(host, port):
                break
            time.sleep(0.1)
    if not _is_current_server():
        if proc:
            proc.terminate()
        pytest.exit(
            f"The server at {BASE_URL} is not the current dev_server.py (it has no mocks/ support). "
            "Restart it (python3 dev_server.py) or point KINLO_BASE_URL at a fresh one.", returncode=2)
    yield BASE_URL
    if proc:
        proc.terminate()
        proc.wait(timeout=5)
