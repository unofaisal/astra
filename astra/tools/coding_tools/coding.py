"""File, search and planning tools, confined to one workspace. Off until configure_coding() is called.
Running tests, builds and git goes through exec_command."""

import os
import re
import shutil
from pathlib import Path

from astra.tools.core import DENIED, INVALID_ARGS, ToolContext, ToolError
from astra.tools.decorator import tool
from astra.tools.process import safe_resolve

_root = None
_SKIP = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build"}
COMMANDS = ["git", "python", "python3", "pytest", "node", "npm", "npx", "make", "ruff", "tsc"]


def configure_coding(workspace, skills_dir=None, *, require_sandbox=True):
    """Turn on the coding tools and the command runner, and add the bundled skills."""
    global _root
    from astra.tools.exec_tools.exec import configure_exec

    _root = os.path.realpath(workspace)
    os.makedirs(_root, exist_ok=True)
    configure_exec(enabled=True, allowed_commands=COMMANDS, workspace=_root,
                   require_sandbox=require_sandbox, max_timeout=280, default_timeout=120)
    if skills_dir:
        os.makedirs(skills_dir, exist_ok=True)
        for f in (Path(__file__).parents[2] / "coding_skills").glob("*.md"):
            if not (Path(skills_dir) / f.name).exists():
                shutil.copy(f, skills_dir)


def _on():
    return _root is not None


def _path(p, write=False):
    full = safe_resolve(p, _root)
    if full is None:
        raise ToolError("Path is outside the workspace.", error_type=DENIED)
    if write and ".git" in Path(full).relative_to(_root).parts:
        raise ToolError("Writing inside .git is not allowed.", error_type=DENIED)
    return Path(full)


def _text(path):
    if not path.is_file() or path.stat().st_size > 1_000_000:
        raise ToolError("Not a file, or larger than 1 MB.", error_type=INVALID_ARGS)
    try:
        return path.read_bytes().decode("utf-8")
    except UnicodeDecodeError:
        raise ToolError("Not a UTF-8 text file.", error_type=INVALID_ARGS)


def _files(pattern):
    for f in sorted(Path(_root).glob(pattern or "**/*")):
        real = safe_resolve(str(f), _root)
        if real and f.is_file() and not _SKIP.intersection(f.relative_to(_root).parts):
            yield f


@tool(schema_name="read_file", check=_on, read_only=True, blocking=True)
def read_file(args: dict, ctx: ToolContext) -> dict:
    lines = _text(_path(args["path"])).splitlines()
    start = max(1, int(args.get("offset") or 1))
    chunk = lines[start - 1 : start - 1 + int(args.get("limit") or 500)]
    return {"total_lines": len(lines), "content": "\n".join(f"{start + i}\t{l}" for i, l in enumerate(chunk))}


@tool(schema_name="write_file", check=_on, destructive=True, blocking=True)
def write_file(args: dict, ctx: ToolContext) -> dict:
    p = _path(args["path"], write=True)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(args["content"].encode("utf-8"))
    return {"written": args["path"], "chars": len(args["content"])}


@tool(schema_name="edit_file", check=_on, destructive=True, blocking=True)
def edit_file(args: dict, ctx: ToolContext) -> dict:
    p = _path(args["path"], write=True)
    text, old = _text(p), args["old"]
    n = text.count(old) if old else 0
    if n == 0 or (n > 1 and not args.get("replace_all")):
        raise ToolError(f"old matched {n} times; it must match exactly once (or set replace_all).", error_type=INVALID_ARGS)
    p.write_bytes(text.replace(old, args["new"]).encode("utf-8"))
    return {"edited": args["path"], "replacements": n}


@tool(schema_name="list_files", check=_on, read_only=True, blocking=True)
def list_files(args: dict, ctx: ToolContext) -> dict:
    found = [str(f.relative_to(_root)) for f in _files(args.get("pattern"))]
    return {"files": found[:500], "truncated": len(found) > 500}


@tool(schema_name="search_code", check=_on, read_only=True, blocking=True)
def search_code(args: dict, ctx: ToolContext) -> dict:
    try:
        rx = re.compile(args["query"])
    except re.error as exc:
        raise ToolError(f"Bad regular expression: {exc}", error_type=INVALID_ARGS)
    hits = []
    for f in _files(args.get("pattern")):
        try:
            text = _text(f)
        except ToolError:
            continue
        for i, line in enumerate(text.splitlines(), 1):
            if rx.search(line):
                hits.append(f"{f.relative_to(_root)}:{i}: {line.strip()[:200]}")
                if len(hits) >= 200:
                    return {"matches": hits, "truncated": True}
    return {"matches": hits, "truncated": False}


@tool(schema_name="todo_write", check=_on)
def todo_write(args: dict, ctx: ToolContext) -> dict:
    return {"todos": args["todos"]}
