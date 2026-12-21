"""Starts, installs and watches the voice agent, so there is nothing to run by hand."""

import atexit
import json
import importlib.util
import os
import signal
import subprocess
import sys
import threading
from pathlib import Path

AGENT_DIR = Path(__file__).resolve().parents[2] / "voice_agent"
LOG = Path("voice_agent.log").resolve()
_agent = _install = None
on_installed = None  # set by main.py: starts the agent once an install succeeds


def _installed(needs=("livekit.agents", "livekit.plugins.silero")) -> bool:
    for name in needs:
        try:
            if importlib.util.find_spec(name) is None:
                return False
        except ModuleNotFoundError:  # the parent package itself is missing
            return False
    return True


def _problem(log: str, code) -> str:
    """The error itself, not the shutdown noise after it."""
    found = []
    for line in log.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and row.get("level") in ("ERROR", "CRITICAL"):
            found.append(str(row.get("message")) + (" " + str(row["exc_info"])[-300:] if row.get("exc_info") else ""))
    if "Traceback" in log:
        found.append(log[log.rindex("Traceback"):][-500:])
    why = "\n".join(found[-3:]) or log[-300:] or "No output was recorded."
    return (f"Exited with code {code}. " if code is not None else "") + why


def _running(p):
    return p is not None and p.poll() is None


def credentials(data: dict, astra_key: str) -> dict:
    return {"url": data["livekit_url"], "key": data["livekit_key"], "secret": data["livekit_secret"],
            "openrouter": data["openrouter_key"] or astra_key,
            # what the chosen settings need installed, so a new option cannot start an agent that cannot run
            "needs": ("livekit.agents", "livekit.plugins.silero") + (("faster_whisper",) if data["voice_input"] == "local" else ())}


def status(creds: dict) -> dict:
    if not (creds["url"] and creds["key"] and creds["secret"] and creds["openrouter"]):
        return {"state": "needs_setup", "detail": "Add your LiveKit details and an OpenRouter key."}
    if _running(_install):
        return {"state": "installing", "detail": "Installing voice components. This can take a few minutes."}
    if not _installed(creds.get("needs", ("livekit.agents",))):
        return {"state": "missing", "detail": "Voice components are not installed yet."}
    log = LOG.read_text(errors="replace") if LOG.is_file() else ""
    tail = log[-600:]
    if _running(_agent):
        if "registered worker" in log:
            return {"state": "running", "detail": "Connected to LiveKit. Press Talk in a chat."}
        if _problem(log, None) != "No output was recorded." and ("Traceback" in log or '"level": "ERROR"' in log):
            return {"state": "error", "detail": _problem(log, None)}
        return {"state": "starting", "detail": "Connecting to LiveKit…"}
    if _agent:
        return {"state": "error", "detail": _problem(log, _agent.poll())}
    return {"state": "stopped", "detail": "The voice agent is not running."}


def stop() -> None:
    global _agent
    if _running(_agent):
        os.killpg(_agent.pid, signal.SIGTERM)
        try:
            _agent.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(_agent.pid, signal.SIGKILL)  # do not wait an hour for calls to drain
            _agent.wait()
    _agent = None


def start(creds: dict, settings_file: Path, astra_url: str) -> None:
    global _agent
    stop()
    if status(creds)["state"] in ("needs_setup", "missing", "installing"):
        return
    env = {**os.environ, "LIVEKIT_URL": creds["url"], "LIVEKIT_API_KEY": creds["key"], "LIVEKIT_API_SECRET": creds["secret"],
           "OPENROUTER_API_KEY": creds["openrouter"], "ASTRA_SETTINGS_FILE": str(settings_file), "ASTRA_URL": astra_url}
    _agent = subprocess.Popen([sys.executable, str(AGENT_DIR / "agent.py"), "start"], env=env, stdout=open(LOG, "wb"),
                              stderr=subprocess.STDOUT, start_new_session=True)


def install() -> None:
    global _install
    if _running(_install) or os.name == "nt":
        return
    cmd = f'"{sys.executable}" -m pip install -r "{AGENT_DIR / "requirements.txt"}" && "{sys.executable}" "{AGENT_DIR / "agent.py"}" download-files'
    proc = _install = subprocess.Popen(["bash", "-c", cmd], stdout=open(LOG, "wb"), stderr=subprocess.STDOUT, start_new_session=True)

    def finish() -> None:  # start the agent as soon as the install succeeds
        if proc.wait() == 0 and on_installed:
            on_installed()

    threading.Thread(target=finish, daemon=True).start()


atexit.register(stop)
