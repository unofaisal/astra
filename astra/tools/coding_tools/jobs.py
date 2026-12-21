"""Background jobs for commands that outlast exec_command. Linux and macOS only.
Jobs are not isolated, so they are available only when every command is allowed and isolation is off."""

import os
import signal
import subprocess
import time
import uuid
from pathlib import Path

from astra.tools.core import DENIED, NOT_FOUND, ToolContext, ToolError
from astra.tools.decorator import tool
from astra.tools.exec_tools import exec as runner
from astra.tools.process import build_env

_jobs = {}


def _on():
    c = runner._config
    return os.name != "nt" and c.enabled and "*" in c.allowed_commands and not c.require_sandbox


def _job(job_id):
    if job_id not in _jobs:
        raise ToolError("No such job.", error_type=NOT_FOUND)
    return _jobs[job_id]


@tool(schema_name="start_job", check=_on, destructive=True, blocking=True)
def start_job(args: dict, ctx: ToolContext) -> dict:
    if not _on():
        raise ToolError("Background jobs are turned off.", error_type=DENIED)
    root = Path(runner._config.workspace or ".")
    job_id = uuid.uuid4().hex[:8]
    log = root / ".jobs" / f"{job_id}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "wb") as out:
        proc = subprocess.Popen(["bash", "-c", args["command"]], cwd=root, env=build_env(), stdin=subprocess.DEVNULL,
                                stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
    _jobs[job_id] = (proc, log)
    return {"job_id": job_id, "log": str(log)}


@tool(schema_name="check_job", check=_on, read_only=True, blocking=True)
def check_job(args: dict, ctx: ToolContext) -> dict:
    proc, log = _job(args["job_id"])
    end = time.monotonic() + max(0, min(240, int(args.get("wait") or 0)))
    while proc.poll() is None and time.monotonic() < end:
        time.sleep(1)
    with open(log, "rb") as f:
        f.seek(max(0, log.stat().st_size - 4000))
        tail = f.read().decode("utf-8", "replace")
    return {"running": proc.poll() is None, "exit_code": proc.poll(), "output": tail}


@tool(schema_name="stop_job", check=_on, destructive=True, blocking=True)
def stop_job(args: dict, ctx: ToolContext) -> dict:
    proc, _ = _job(args["job_id"])
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
    return {"stopped": args["job_id"]}
