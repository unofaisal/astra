EXEC_COMMAND = {
    "name": "exec_command",
    "description": (
        "Run a command-line program and return its exit code, stdout and stderr. "
        "When the host allows any command it runs in a shell, so pipes, redirects and '&&' work; "
        "otherwise pass a single program with its arguments. "
        "Commands start in the configured workspace."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "command": {
                "type": "string",
                "description": "The program and its arguments, e.g. `git status --short`. Quote arguments containing spaces.",
            },
            "cwd": {
                "type": "string",
                "description": "Optional working directory, relative to the workspace.",
            },
            "timeout_seconds": {
                "type": "number",
                "minimum": 1,
                "description": "Optional time limit (capped by the host's maximum).",
            },
        },
        "required": ["command"],
    },
}
