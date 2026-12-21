"""Every setting the frontend can change, described once as sections and fields.
The frontend draws the page from SCHEMA, so adding a field here adds it to the screen."""

import json
import os
from pathlib import Path

from astra.tools.browser_tools.manager import get_manager
from astra.tools.coding_tools import coding
from astra.tools.exec_tools import exec as runner

FILE = Path(os.environ.get("ASTRA_SETTINGS_FILE", "astra_settings.json")).resolve()
SKILLS_DIR = os.environ.get("ASTRA_SKILLS_DIR", "skills")
APP = None  # set by main.py once the app exists


def opts(*pairs):
    return [{"value": v, "label": l} for v, l in pairs]


VIEWPORTS = {"1280x720": (1280, 720), "1366x768": (1366, 768), "1920x1080": (1920, 1080), "1024x768": (1024, 768)}
QUALITY = {"smooth": (30, 60, 1024), "balanced": (30, 70, 1280), "sharp": (24, 85, 1600)}
MODEL_HELP = "Pick one, or choose Other and type the exact name from openrouter.ai/models."

SCHEMA = [
    {"id": "voice", "title": "Voice calls", "help": "Talk to Astra by voice in the chat, or take calls from phones and other apps.", "fields": [
        {"key": "livekit_url", "label": "LiveKit address", "type": "text", "default": "", "placeholder": "wss://your-project.livekit.cloud", "help": "From your LiveKit project settings. LiveKit carries the audio."},
        {"key": "livekit_key", "label": "LiveKit API key", "type": "text", "default": ""},
        {"key": "livekit_secret", "label": "LiveKit API secret", "type": "secret", "default": ""},
        {"key": "openrouter_key", "label": "OpenRouter key for voice", "type": "secret", "default": "", "help": "Leave empty to use the key from Model & API."},
        {"key": "voice_input", "label": "How Astra hears you", "type": "select", "default": "transcribe", "options": opts(("transcribe", "Transcription model"), ("multimodal", "Multimodal model that accepts speech"), ("local", "On this computer (free)")), "help": "On this computer needs no OpenRouter balance. OpenRouter requires at least $0.50 in your account for any audio input, even free models. Transcription uses OpenRouter's dedicated transcription endpoint, which needs account credits. Multimodal uses a chat model that accepts audio, so it works wherever that model does."},
        {"key": "voice_local_model", "label": "Local hearing model size", "type": "select", "default": "base", "options": opts(("tiny", "Tiny (fastest)"), ("base", "Base"), ("small", "Small (most accurate)")), "help": "Downloaded once, the first time it is used.", "when": {"voice_input": "local"}},
        {"key": "voice_stt_model", "label": "Transcription model", "type": "model", "default": "openai/whisper-1", "options": opts(("openai/whisper-1", "Whisper"), ("openai/gpt-4o-transcribe", "GPT-4o Transcribe")), "help": MODEL_HELP, "when": {"voice_input": "transcribe"}},
        {"key": "voice_llm_model", "label": "Conversation model", "type": "model", "default": "google/gemini-2.5-flash", "options": opts(("google/gemini-2.5-flash", "Gemini 2.5 Flash"), ("openai/gpt-4o-mini", "GPT-4o mini"), ("openai/gpt-4o-audio-preview", "GPT-4o Audio")), "help": "Used for phone calls, and to hear you in multimodal mode. " + MODEL_HELP},
        {"key": "voice_turns", "label": "How Astra knows you finished", "type": "select", "default": "smart", "options": opts(("smart", "Understand the sentence (natural)"), ("pause", "Wait for a pause (simpler)")), "help": "If calls hear you but never respond, try the simpler option."},
        {"key": "voice_tts_model", "label": "Speaking model", "type": "model", "default": "openai/gpt-4o-mini-tts-2025-12-15", "options": opts(("openai/gpt-4o-mini-tts-2025-12-15", "GPT-4o mini TTS"), ("mistralai/voxtral-mini-tts-2603", "Voxtral TTS")), "help": MODEL_HELP},
        {"key": "voice_tts_voice", "label": "Voice", "type": "voice", "default": "alloy", "help": "Most speaking models need a voice. The list follows the model you pick."},
        {"key": "voice_allow_tools", "label": "Let phone callers use Astra's tools", "type": "toggle", "default": False, "danger": "Anyone who can call can then run commands and use files on this machine.", "advanced": True},
    ]},
    {"id": "commands", "title": "Commands and files", "help": "What the agent may do on this computer.", "fields": [
        {"key": "tools_enabled", "label": "Let the agent use files and commands", "type": "toggle", "default": True},
        {"key": "workspace", "label": "Workspace folder", "type": "text", "default": os.environ.get("ASTRA_CODING_WORKSPACE", "workspace"), "help": "Commands start here, and file tools stay inside it.", "when": {"tools_enabled": True}},
        {"key": "commands", "label": "Allowed commands", "type": "select", "default": "all", "options": opts(("all", "Any command"), ("dev", "Common developer tools only")), "when": {"tools_enabled": True}},
        {"key": "timeout", "label": "Time limit per command", "type": "select", "default": 280, "options": opts((60, "1 minute"), (120, "2 minutes"), (280, "About 5 minutes")), "help": "Longer jobs run in the background instead.", "when": {"tools_enabled": True}},
        {"key": "sandbox", "label": "Isolate commands", "type": "toggle", "default": False, "help": "Needs bubblewrap. Keeps commands inside the workspace.", "when": {"tools_enabled": True}},
        {"key": "network", "label": "Allow network in isolated commands", "type": "toggle", "default": True, "when": {"tools_enabled": True, "sandbox": True}},
    ]},
    {"id": "browser", "title": "Browser", "help": "The browser the agent uses, and how you watch it.", "fields": [
        {"key": "headless", "label": "Hide the browser window", "type": "toggle", "default": True},
        {"key": "viewport", "label": "Browser size", "type": "select", "default": "1280x720", "options": opts(*[(k, k.replace("x", " × ")) for k in VIEWPORTS])},
        {"key": "live_quality", "label": "Live view quality", "type": "select", "default": "balanced", "options": opts(("smooth", "Smooth (faster)"), ("balanced", "Balanced"), ("sharp", "Sharp (more data)"))},
        {"key": "humanize", "label": "Human-like mouse movement", "type": "toggle", "default": True},
        {"key": "desktop_url", "label": "Remote desktop address", "type": "text", "default": "", "placeholder": "http://127.0.0.1:6080/vnc.html?autoconnect=1", "help": "Shows the full desktop when you take control.", "advanced": True},
    ]},
    {"id": "context", "title": "Memory", "help": "How much of a long chat the model sees.", "fields": [
        {"key": "context_tokens", "label": "Model context size", "type": "select", "default": 128000, "options": opts((32000, "32K"), (64000, "64K"), (128000, "128K"), (200000, "200K"), (1000000, "1M")), "help": "Match your model's limit."},
        {"key": "summarize_history", "label": "Summarise old messages", "type": "toggle", "default": True, "help": "Costs an extra model call when a chat grows long."},
    ]},
]
FIELDS = {f["key"]: f for s in SCHEMA for f in s["fields"]}


def load() -> dict:
    data = {k: f["default"] for k, f in FIELDS.items()}
    if FILE.is_file():
        data.update({k: v for k, v in json.loads(FILE.read_text()).items() if k in data})
    return data


def present() -> list:
    data = load()
    out = []
    for s in SCHEMA:
        fields = []
        for f in s["fields"]:
            v = data[f["key"]]
            fields.append({**f, "value": ("saved" if v else "") if f["type"] == "secret" else v})
        out.append({**s, "fields": fields})
    return out


def apply_context(data: dict) -> None:
    if APP is not None:
        policy = APP.context_manager.policy
        policy.max_tokens = max(8000, int(data["context_tokens"]))
        policy.summarize = bool(data["summarize_history"])


def apply(data: dict) -> None:
    apply_context(data)
    cfg, fps = get_manager().cfg, QUALITY[data["live_quality"]]
    cfg.headless, cfg.humanize = data["headless"], data["humanize"]
    cfg.viewport_w, cfg.viewport_h = VIEWPORTS[data["viewport"]]
    cfg.stream_fps, cfg.frame_quality, cfg.frame_max_width = fps
    if not data["tools_enabled"]:
        coding._root = None
        runner.configure_exec(enabled=False)
        return
    coding.configure_coding(data["workspace"], SKILLS_DIR, require_sandbox=data["sandbox"])
    runner.configure_exec(
        enabled=True,
        allowed_commands=["*"] if data["commands"] == "all" else coding.COMMANDS,
        workspace=str(Path(data["workspace"]).resolve()),
        network=data["network"],
        require_sandbox=data["sandbox"],
        max_timeout=int(data["timeout"]),
        default_timeout=int(data["timeout"]),
    )


def save(changes: dict) -> dict:
    import shutil

    data = load()
    for k, v in changes.items():
        f = FIELDS.get(k)
        if f is None or (f["type"] == "secret" and (v == "saved" or v is None)):
            continue
        if f["type"] == "toggle" and not isinstance(v, bool):
            raise ValueError(f"{f['label']} must be on or off.")
        if f["type"] == "select" and str(v) not in [str(o["value"]) for o in f["options"]]:
            raise ValueError(f"{f['label']}: choose one of the listed options.")
        data[k] = type(f["default"])(v) if f["type"] == "select" and not isinstance(f["default"], str) else v
    if data["sandbox"] and not shutil.which("bwrap"):
        raise ValueError("Isolation needs bubblewrap, which is not installed on this machine.")
    apply(data)
    FILE.write_text(json.dumps(data, indent=2))
    FILE.chmod(0o600)
    return data
