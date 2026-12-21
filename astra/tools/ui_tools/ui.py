# astra/tools/ui_tools/ui.py
"""Tools that put rich, interactive UI in front of the person: cards and forms
in the chat (``ui_show``) and panels on their home column (``panel_save``).

Nothing here renders anything. The tools validate a JSON spec and hand it back;
the web app draws it. A card's buttons and a form's submit come back to the
agent as the person's next message, so these tools never block: show the card,
say what you need, and wait for their reply.
"""

import inspect
import json
from typing import Any, Dict, Optional

from astra.tools.core import INVALID_ARGS, NOT_FOUND, ToolContext, ToolError
from astra.tools.decorator import define_tool
from astra.tools.ui_tools.spec import validate_card, validate_panel
from astra.ui_store import get_panel_store, get_secret_store

_TOOLSET = "ui"

_BLOCKS = """Blocks (each is {"type": ..., ...}):
  text {text, lead?, size?}            "**bold**" marks the words that stay bright when lead=true
  stats {items:[{label, value, delta?, tone?}]}
  chart {kind:"bar"|"line", title?, data:[{x, y}], unit?, highlightLast?}
  progress {items:[{label, value(0-1 or with max), max?, caption?, steps?:[..], step?}]}
  list {variant:"rows"|"tiles"|"tasks"|"transactions", items:[{id?, title, subtitle?, meta?, value?, image?(https), icon?, checked?, actions?}], empty?}
  table {columns:[{key,label,align?}], rows:[{key: text}]}      kv {rows:[{label, value, muted?, strong?, divider?}]}
  calendar {month:"2026-12", marked:[{date:"2026-12-24", label?}]}  media {title, subtitle?, image?, playing?, progress?, actions?}
  form {form}   tabs {variant?:"segmented"|"pager", tabs:[{label, blocks}]}   section {title, defaultOpen?, blocks}
  notice {tone, text}   buttons {actions}   divider
Action: {id, label, message (what the person says to you when they press it) | href (https), variant?, confirm?:{title?, body?, confirmLabel?}, sensitive?, silent?}
Form: {id, title?, description?, fields:[{name, type, label, required?, options?, placeholder?, help?, showIf?, validate?}] | steps:[{title, fields}], submitLabel?, review?, confirm?}
  field types: text email number textarea search select multiselect date time datetime checkbox radio toggle segmented file secret"""


_SHOW = """Show the person a card in the chat: information, a choice, an approval, a form, a chart, a list.

    Use it instead of a wall of text when the answer is a set of numbers, items or choices, or when you
    need something from them (use a form). The card appears under your reply. Its buttons and its form
    come back to you as their next message, so after showing a card that asks for something, stop and wait.

    Card: {id?, kind?: info|action|approval|notification|recommendation|task|progress|stat|form|interactive,
    tone?: "paper"(light, default)|"glass", icon?, icons?, title?, description?, meta?, status?:{label,tone},
    blocks?:[...], actions?:[...], secondary?:[...], footer?, collapsedHeight?, dismissible?, archivable?}

    ICONS: when a card or panel is about a website or service, always set icon to "site:<domain>" (e.g.
    "site:youtube.com", "site:accounts.google.com") so it shows that site's own icon. When it combines content
    from several sites, use icons: ["site:youtube.com", "site:instagram.com"] (they overlap). Other icons: a
    name (card, plane, calendar, chart, bell, mail, music, video, package, heart, star, user, ...), an emoji, or an https image.

    ANSWERS COME BACK AS "[ui] ...": when the person submits a form or presses a button marked silent (approval
    buttons are), you get their answer as a user message starting with "[ui] ". They did not type it and do not
    see it: carry on naturally from it, do not repeat it back or mention the prefix. Plain buttons (no silent)
    say their message as the person, which is right for conversational ones like "Discuss this".

    Spending summary:
      {"kind":"stat","icon":"card","title":"Spending • September","blocks":[
        {"type":"text","lead":true,"text":"**$2,312 spent** this month, up 9% on August."},
        {"type":"chart","kind":"bar","title":"Daily spending","unit":"$","data":[{"x":"09/01","y":42}, ...]}],
       "actions":[{"id":"cut","label":"See where to cut","message":"Show me where I can cut spending."}]}
    Approval (always for anything that spends money or sends something; never act first):
      {"kind":"approval","title":"Book United SFO → MEX","blocks":[{"type":"kv","rows":[{"label":"Round trip","value":"$356.00"}]}],
       "footer":"Visa •••• 4242","actions":[{"id":"book","label":"Book Flight $412.00","message":"Approved: book the flight.","sensitive":true}]}
    Login (never ask for a password in plain chat; a secret field is stored on the server and you only get its name):
      {"kind":"form","icon":"site:instagram.com","title":"Sign in to Instagram","blocks":[{"type":"form","form":{"id":"ig-login","submitLabel":"Sign in","fields":[
        {"name":"username","type":"text","label":"Username","required":true},
        {"name":"password","type":"secret","secretName":"instagram_password","label":"Password","required":true}]}}]}
      After they submit, use browser_type(ref, secret="instagram_password"). Google, Instagram and similar sites
      often refuse automated sign-in or show a captcha: if the page says so, call browser_handoff and wait.

""" + _BLOCKS


@define_tool(description=inspect.cleandoc(_SHOW), toolset=_TOOLSET, timeout=10)
def ui_show(card: Dict[str, Any], ctx: ToolContext) -> str:
    """Show a card in the chat.

    Args:
        card: The card spec, as described.
    """
    spec = validate_card(card)
    n = len(spec.get("blocks") or [])
    ask = bool(spec.get("actions") or any(b.get("type") in {"form", "buttons"} for b in spec.get("blocks") or []))
    return f"Shown to the person ({n} block{'s' if n != 1 else ''})." + (" It asks something of them: wait for their reply." if ask else "")


_PANEL = """Create or update a panel on the person's home column: a small self-contained view you keep current
    (a daily insights digest, a spending tracker, a task list, a calendar).

    Saving a panel with an existing id replaces it, so to refresh one, save it again with new content and
    an `updatedAt` (ISO time). Keep panels glanceable: one idea, a few blocks.

    Panel: {id (stable, e.g. "instagram-insights"), title, description?, icon?, blocks:[...], actions?:[...],
    refresh? (the message sent to you when they press refresh), settings? (a form for their preferences),
    status?:{label,tone}, updatedAt?, empty?, defaultCollapsed?}

""" + _BLOCKS


@define_tool(description=inspect.cleandoc(_PANEL), toolset=_TOOLSET, timeout=10)
def panel_save(panel: Dict[str, Any], ctx: ToolContext) -> str:
    """Create or update a home panel.

    Args:
        panel: The panel spec, as described.
    """
    spec = validate_panel(panel)
    try:
        created = get_panel_store().save(ctx.user, spec)
    except ValueError as exc:
        raise ToolError(str(exc), error_type=INVALID_ARGS)
    return f"{'Created' if created else 'Updated'} panel '{spec['id']}'. It shows on their home column."


@define_tool(toolset=_TOOLSET, read_only=True, idempotent=True, timeout=10)
def panel_list(ctx: ToolContext) -> str:
    """List the panels on the person's home column (id, title, when last updated)."""
    rows = [{"id": p["id"], "title": p.get("title"), "updatedAt": p.get("updatedAt")} for p in get_panel_store().list(ctx.user)]
    return json.dumps(rows) if rows else "No panels yet."


@define_tool(toolset=_TOOLSET, destructive=True, timeout=10)
def panel_delete(id: str, ctx: ToolContext) -> str:
    """Remove a panel from the home column. Only do this when the person asks.

    Args:
        id: The panel's id (see panel_list).
    """
    if not get_panel_store().delete(ctx.user, id):
        raise ToolError(f"No panel with id {id!r}.", error_type=NOT_FOUND, hint="Call panel_list for the ids.")
    return f"Deleted panel '{id}'."


@define_tool(toolset=_TOOLSET, read_only=True, idempotent=True, timeout=10)
def secret_names(ctx: ToolContext) -> str:
    """List the names of secrets the person has stored (passwords typed into forms). Values are never shown; use a name with browser_type's `secret` argument."""
    names = get_secret_store().names(ctx.user)
    return json.dumps(names) if names else "No secrets stored. Show a form with a secret field to ask for one."
