def _s(name, desc, required, **props):
    return {"name": name, "description": desc, "parameters": {"type": "object", "properties": props, "required": required}}

_str, _int = {"type": "string"}, {"type": "integer"}
READ_FILE = _s("read_file", "Read a text file in the workspace, with line numbers. Page large files with offset and limit.", ["path"], path=_str, offset=_int, limit=_int)
WRITE_FILE = _s("write_file", "Create or fully replace a file. Prefer edit_file for changes to an existing file.", ["path", "content"], path=_str, content=_str)
EDIT_FILE = _s("edit_file", "Replace exact text in a file. old must match once unless replace_all is true. Read the file first.", ["path", "old", "new"], path=_str, old=_str, new=_str, replace_all={"type": "boolean"})
LIST_FILES = _s("list_files", "Find files by glob, e.g. **/*.py. Before a coding task, also call list_skills and view any that apply.", [], pattern=_str)
SEARCH_CODE = _s("search_code", "Search file contents with a regular expression. Returns path:line: text.", ["query"], query=_str, pattern={"type": "string", "description": "Glob limiting which files are searched"})
TODO_WRITE = _s("todo_write", "Record the plan for a multi-step task; send the whole list each time.", ["todos"], todos={"type": "array", "items": {"type": "object", "properties": {"task": _str, "status": {"type": "string", "enum": ["pending", "in_progress", "done"]}}, "required": ["task", "status"]}})
START_JOB = _s("start_job", "Run a long command in the background (bench init, get-app, installs, bench start). It has no time limit. Follow it with check_job.", ["command"], command=_str)
CHECK_JOB = _s("check_job", "Status and recent output of a background job. wait is seconds to wait for it to finish (up to 240).", ["job_id"], job_id=_str, wait=_int)
STOP_JOB = _s("stop_job", "Stop a background job and its child processes.", ["job_id"], job_id=_str)
