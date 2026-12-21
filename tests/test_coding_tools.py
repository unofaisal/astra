import pytest

from astra.tools.coding_tools import coding
from astra.tools.core import ToolError


def test_workspace_is_confined_and_skills_are_added(tmp_path, monkeypatch):
    monkeypatch.setattr(coding, "_root", None)
    from astra.tools.exec_tools import exec as ex
    monkeypatch.setattr(ex, "_config", ex.ExecConfig())
    coding.configure_coding(tmp_path / "ws", tmp_path / "skills")
    assert (tmp_path / "skills" / "debugging.md").exists()
    assert coding._path("a.py", write=True).name == "a.py"
    for bad in ("../x", "/etc/passwd", ".git/hooks/pre-commit"):
        with pytest.raises(ToolError):
            coding._path(bad, write=True)
