"""Tomo privacy plugin for Hermes Agent (non-compat plugin API, Hermes v0.21.x).

Real identifier values never enter Hermes' context: Tomo masks the user's input before `prompt.submit`, and this
plugin masks everything that comes back from tools, plus a safety net on every outgoing model request. The values
arrive once, in the TOMO_PRIVATE environment variable, which is removed from os.environ as soon as the plugin
loads so no child process can inherit it.

Filling a value into a page (e.g. the student number into a form) works by placeholder: the model calls
`browser_type(ref, "{{STUDENT_NUMBER}}")`; the `tool_execution` middleware checks the tool and the page's origin
against the allow-list (the school's own pages; trusted, so no question), and only then substitutes the real value;
the result is masked again. Passwords are never typed or read: when the browser itself filled in a remembered login,
the agent may press the sign-in button, and while a password field holds a value no tool may read the page.

Personal data (grades, GPA, self-check, timetable) lives on the pack's `personal_origins` (e.g. the CampusSquare
portal). Reading it is gated here too, so it never depends on the model asking first:
- page snapshots from those sites (browser_navigate's auto-snapshot, browser_snapshot) keep only headings and
  controls (what the model needs to sign in, set filters and press buttons), never the data on the page;
- values are read with browser_console extractions. The student decides once (students are not IT people: no
  approval per item): in the Hatch (pack `personal_consent`), or, when that was never asked, the first time a value
  is read (an `approval` request of kind "consent"; Tomo remembers the answer). Allowed: results pass and carry a
  marker so Tomo can say in the chat which site's data was used. Refused: nothing is read at all;
- screenshots (browser_vision) and raw DevTools (browser_cdp) are refused there: the content is not readable text.
"""

from __future__ import annotations

import base64
import fnmatch
import hashlib
import json
import re
import logging
import os
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

try:  # loaded as a Hermes plugin package
    from .masking import Masker, load_payload
except ImportError:  # pragma: no cover - direct import in tests
    from masking import Masker, load_payload  # type: ignore

logger = logging.getLogger(__name__)

ENV_NAME = "TOMO_PRIVATE"
MARK = "[tomo-privacy]"
BROWSER_TOOLS = {"browser_type", "browser_fill", "browser_press"}
# Never available in Tomo: password managers / login vault (Tomo never handles passwords), Browser Use's free-form
# Python (arguments cannot be inspected) and code execution (Hermes issue #139062).
BLOCKED_TOOLS = {"browser_exec", "execute_code", "browser_vault"}  # browser_vault: one tool since Hermes 0.22
BLOCKED_PREFIXES = ("browser_vault_",)
# Tools whose result carries page content, and tools whose content cannot be previewed (never on personal sites).
SNAPSHOT_TOOLS = {"browser_navigate", "browser_snapshot"}
READ_TOOLS = {"browser_console", "browser_get_images"}
OPAQUE_TOOLS = {"browser_vision", "browser_cdp"}
# Local file tools: a path may hold the student's name (C:\Users\LinMei\…, the folder of a file they added), so the
# placeholders in their paths are filled in (the file stays on this computer, and what is read is masked again). Only
# path arguments: never terminal commands, which could carry a value off the computer. Writes stay inside Tomo's
# workshop (TOMO_WORKSHOP), so a file the student added is never changed.
FILE_TOOLS = {"read_file", "search_files", "write_file", "patch"}
WRITE_TOOLS = {"write_file", "patch"}
PATCH_FILE_RE = re.compile(r"^(\*\*\* (?:Add|Update|Delete) File: |\*\*\* Move to: )(.+)$", re.M)
# Placeholders in a URL the agent opens (e.g. a mail draft's body in a compose link), plain or percent-encoded.
URL_PLACEHOLDER_RE = re.compile(r"(?:\{\{|%7[Bb]%7[Bb])([A-Z][A-Z0-9_]*)(?:\}\}|%7[Dd]%7[Dd])")
# Snapshot lines kept on personal sites, by role: headings and table headers (labels, not values) and the controls
# the model needs. Every other line (cells, text, paragraphs) is dropped, even when it has a ref.
_CONTROL_ROLES = ("heading", "columnheader", "rowheader", "button", "link", "textbox", "searchbox", "combobox",
                  "listbox", "option", "checkbox", "radio", "tab", "menuitem", "spinbutton", "switch", "form",
                  "navigation")
# A login the browser filled in (Chrome / Edge remembered it): the agent may press the sign-in button, but nothing may
# read the page while a password field holds a value (browser_console could read it once a click made it readable).
PASSWORD_CHECK = "[...document.querySelectorAll('input[type=password]')].some((e) => e.value.length > 0) ? '1' : '0'"
PASSWORD_NOTE = (f"{MARK} This page has a filled-in password field, so reading the page with browser_console is not "
                 "available here. If the browser filled in the sign-in form, press its sign-in button (browser_click); "
                 "never type or read a password.")
PRIVATE_ADD_SCHEMA = {
    "name": "tomo_private_add",
    "description": (
        "When a personal detail that could identify someone appeared and is not a {{PLACEHOLDER}} yet (the student's "
        "mail address, phone, residence card number, a family member's name, …), offer the student to save it so Tomo "
        "hides it from then on. Never pass the value itself: the student types it in a Tomo window. Once per detail."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "label": {"type": "string", "description": "What the detail is, in the student's language (e.g. 学校のメールアドレス, 学校邮箱)."},
            "why": {"type": "string", "description": "One short line: where it appeared, why hiding it helps."},
        },
        "required": ["label"],
    },
}
# Marks a tool result that carries personal data (Tomo shows "used your data from <site>" under the answer).
PERSONAL_MARK = f"{MARK} personal data read on "
# …and one that came from a kept record (Tomo names the record's period and read date under the answer).
KEPT_MARK = f"{MARK} kept record used: "

# Kept records (Tomo: src/main/records): a pack declares which pages of its personal-data systems may be kept
# (pack.yaml permissions.records); its skills decide when (e.g. only after a registration period) and until when.
RECORDS_PUT_SCHEMA = {
    "name": "tomo_records_put",
    "description": (
        "Keep what you just read on a personal-data page of the school (only kinds the school pack declares, see "
        "tomo_records_list), so later questions can use it without opening the page again. Use only when the pack's "
        "skill says this page may be kept now. Send the values exactly as read on the page, as blocks: "
        '{"type":"fields","items":[["label","value"],…]}, {"type":"table","title":"…","columns":[…],"rows":[[…],…]}, '
        '{"type":"text","text":"…"}. One record per kind and period: a new one replaces the old.'
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "description": "The record kind declared by the pack (tomo_records_list)."},
            "period": {"type": "string", "description": "The period it belongs to, as the skill names it (e.g. 2026年度 後学期)."},
            "source_url": {"type": "string", "description": "The page it was read on."},
            "as_of": {"type": "string", "description": "The page's own 'as of' note, if it has one."},
            "expires_at": {"type": "string", "description": "From when it is no longer valid (YYYY-MM-DD), as the skill says."},
            "blocks": {"type": "array", "items": {"type": "object"}, "description": "The content, as blocks (see above)."},
        },
        "required": ["kind", "period", "source_url", "expires_at", "blocks"],
    },
}
RECORDS_GET_SCHEMA = {
    "name": "tomo_records_get",
    "description": (
        "Read a record Tomo kept from a personal-data page of the school (see tomo_records_put). Returns the newest "
        "valid one of that kind, or nothing: then read the page itself as the pack's skill says. When you use it, say "
        "in the answer which period it is and when it was read."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "description": "The record kind (tomo_records_list)."},
            "period": {"type": "string", "description": "Only this period (optional)."},
        },
        "required": ["kind"],
    },
}
RECORDS_LIST_SCHEMA = {
    "name": "tomo_records_list",
    "description": "Which record kinds the school pack may keep, and which records Tomo keeps now (period, read and expiry dates; no content).",
    "parameters": {"type": "object", "properties": {}},
}

PAGE_IMAGE_SCHEMA = {
    "name": "tomo_page_image",
    "description": "On a site with the student's personal data (e.g. the school's Moodle), get one image of a question or of "
                   "course material (a figure, a table drawn as an image) as a local file, then look at it with "
                   "vision_analyze(image_url=<path>). Only images the school pack lists as content (never photos of "
                   "people or page screenshots); the page must be open in the browser.",
    "parameters": {"type": "object", "properties": {
        "src": {"type": "string", "description": "The image's address as on the page (its src)."}},
        "required": ["src"]},
}
# One image at most this large (a question figure or slide image; anything bigger is not what this is for).
IMAGE_MAX_BYTES = 4 * 1024 * 1024
IMAGE_FETCH = """(async () => { const r = await fetch(%s, { credentials: 'same-origin' });
  const type = r.headers.get('content-type') || ''; if (!r.ok || !type.startsWith('image/')) return JSON.stringify({ status: r.status, type });
  let b = await r.blob(); if (b.size > %d) return JSON.stringify({ status: r.status, type, size: b.size });
  // transparent PNG / GIF / WebP: flatten onto white, as the page shows it (vision models put transparency on black,
  // which hides black lines and labels, e.g. a box plot's axis); the original is kept when this fails
  if (/^image\\/(png|gif|webp)/.test(type)) { try { const bm = await createImageBitmap(b); const c = document.createElement('canvas');
    c.width = bm.width; c.height = bm.height; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bm, 0, 0); b = await new Promise((ok) => c.toBlob((x) => ok(x || b), 'image/png')) } catch (e) {} }
  const data = await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.readAsDataURL(b) });
  return JSON.stringify({ status: r.status, type, size: b.size, data }) })()"""


class Records:
    """The plugin's view of the kept records: the encrypted copy Tomo writes (AES-256-GCM, key from TOMO_PRIVATE)."""

    def __init__(self, cfg: dict[str, Any] | None):
        cfg = cfg or {}
        self.kinds: dict[str, str] = {str(k.get("id")): str(k.get("origin") or "").lower() for k in cfg.get("kinds") or [] if k.get("id")}
        self.file: str = str(cfg.get("file") or "")
        self._key: bytes | None = None
        try:
            import base64
            self._key = base64.b64decode(cfg["key"]) if cfg.get("key") else None
        except (ValueError, TypeError):
            self._key = None
        self._cache: tuple[float, list[dict[str, Any]]] | None = None

    @property
    def enabled(self) -> bool:
        return bool(self._key and self.file)

    def load(self) -> list[dict[str, Any]]:
        """Valid records (expired ones are left out even before Tomo deletes them); [] when there is no copy."""
        if not self.enabled:
            return []
        try:
            mtime = os.stat(self.file).st_mtime
        except OSError:
            return []
        if self._cache is None or self._cache[0] != mtime:
            try:
                import base64
                from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # a Hermes dependency
                with open(self.file, encoding="utf-8") as f:
                    box = json.load(f)
                plain = AESGCM(self._key).decrypt(base64.b64decode(box["iv"]),
                                                  base64.b64decode(box["data"]) + base64.b64decode(box["tag"]), None)
                records = json.loads(plain.decode("utf-8")).get("records") or []
            except Exception:  # a broken or foreign copy: as if nothing was kept (the skill reads the page live)
                logger.warning("tomo-privacy: the kept records could not be read", exc_info=True)
                records = []
            self._cache = (mtime, records)
        from datetime import datetime, timezone
        now = datetime.now(timezone.utc)

        def valid(r: dict[str, Any]) -> bool:
            try:
                return datetime.fromisoformat(str(r.get("expires_at")).replace("Z", "+00:00")) > now
            except ValueError:
                return False
        return [r for r in self._cache[1] if valid(r)]


def structure_only(snapshot: str) -> str:
    """A compact accessibility snapshot reduced to headings and controls (no cell or paragraph text)."""
    kept = []
    for line in snapshot.splitlines():
        body = line.strip().lstrip("- ").strip()
        role = body.split(" ", 1)[0].rstrip(":")
        if role in _CONTROL_ROLES:
            kept.append(line)
    return "\n".join(kept)


class Policy:
    def __init__(self, payload: dict[str, Any]):
        self.masker = Masker.from_payload(payload)
        fill = payload.get("fill") or {}
        self.fill_tools: set[str] = set(fill.get("tools") or [])
        self.fill_origins: list[str] = [o.lower() for o in fill.get("origins") or []]
        self.labels: dict[str, str] = {i["name"]: i.get("label") or i["name"] for i in payload.get("identifiers", [])}
        personal = payload.get("personal") or {}
        self.personal_origins: list[str] = [o.lower() for o in personal.get("origins") or []]
        # "granted" / "refused" (decided once, in the Hatch or the first time), "ask": not decided yet
        consent = personal.get("consent") or ("refused" if personal.get("refused") else "ask")
        self.personal_consent: str = consent if consent in ("granted", "refused", "ask") else "ask"
        self.records = Records(payload.get("records"))
        # content images per personal site: path patterns (fnmatch) of images that belong to questions / material
        self.content_images: dict[str, list[str]] = {str(k).lower(): [str(p) for p in v or []]
                                                     for k, v in (personal.get("images") or {}).items()}

    def content_image(self, url: str) -> bool:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        return any(host_matches(host, site) and any(fnmatch.fnmatchcase(parts.path, p) for p in pats)
                   for site, pats in self.content_images.items())

    @staticmethod
    def _host_in(url: str | None, origins: list[str]) -> bool:
        host = (urlsplit(url or "").hostname or "").lower()
        return bool(host) and any(host_matches(host, o) for o in origins)

    def origin_allowed(self, url: str | None) -> bool:
        if "*" in self.fill_origins:
            return True
        return self._host_in(url, self.fill_origins)

    def personal(self, url: str | None) -> bool:
        return self._host_in(url, self.personal_origins)


def host_matches(host: str, origin: str) -> bool:
    """The site itself or a subdomain; `{year}` in a site stands for four digits (moodle{year}.example-u.ac.jp: one
    site per academic year). Twin of hostMatches in src/shared/pack/types.ts."""
    host, origin = host.lower(), origin.lower()
    if "{year}" not in origin:
        return host == origin or host.endswith("." + origin)
    pattern = r"\d{4}".join(re.escape(part) for part in origin.split("{year}"))
    return re.search(r"(^|\.)" + pattern + "$", host) is not None


def _current_url(ctx: Any, task_id: str | None) -> str | None:
    """The page the agent's browser is on right now (not what the model claims)."""
    try:
        raw = ctx.dispatch_tool("browser_console", {"expression": "location.href"}, task_id=task_id)
        data = json.loads(raw) if isinstance(raw, str) else raw
        value = data.get("result") if isinstance(data, dict) else None
        if isinstance(value, dict):
            value = value.get("value")
        return str(value).strip('"') if value else None
    except Exception:  # pragma: no cover - depends on a live browser
        logger.debug("tomo-privacy: could not read the current page URL", exc_info=True)
        return None


def _password_filled(ctx: Any, task_id: str | None) -> bool:
    """The page has a password field with a value (the browser filled a remembered login, or the student typed one).
    Only the length is read, never the value."""
    try:
        raw = ctx.dispatch_tool("browser_console", {"expression": PASSWORD_CHECK}, task_id=task_id)
        data = json.loads(raw) if isinstance(raw, str) else raw
        value = data.get("result") if isinstance(data, dict) else None
        if isinstance(value, dict):
            value = value.get("value")
        return str(value).strip('"') == "1"
    except Exception:  # pragma: no cover - depends on a live browser
        logger.debug("tomo-privacy: could not check for a filled password field", exc_info=True)
        return False


def _inside(path: str, root: str) -> bool:
    """`path` (relative ones resolve against the workshop, the agent's working folder) lies inside `root`."""
    full = os.path.normcase(os.path.realpath(os.path.join(root, os.path.expanduser(path))))
    base = os.path.normcase(os.path.realpath(root))
    return full == base or full.startswith(base.rstrip(os.sep) + os.sep)


def build(policy: Policy, ctx: Any = None, approve_fn=None, workshop: str | None = None) -> dict[str, Any]:
    """Callbacks bound to one policy (separate from register() so tests can drive them directly)."""
    masker = policy.masker
    workshop = workshop if workshop is not None else os.environ.get("TOMO_WORKSHOP")

    def file_tool(tool_name: str, args: Any, next_call):
        if not isinstance(args, dict):
            return masker.mask_any(next_call(args))
        filled = dict(args)
        targets: list[str] = []
        if isinstance(args.get("path"), str):
            filled["path"] = masker.substitute(args["path"])
            targets.append(filled["path"])
        if tool_name == "patch" and isinstance(args.get("patch"), str):
            def fill_line(m: re.Match) -> str:
                path = masker.substitute(m.group(2).strip())
                targets.append(path)
                return m.group(1) + path
            filled["patch"] = PATCH_FILE_RE.sub(fill_line, args["patch"])
        if tool_name in WRITE_TOOLS and workshop:
            outside = [t for t in targets if not _inside(t, workshop)]
            if outside:
                return json.dumps({"error": f"{MARK} Files outside Tomo's workshop are not changed (a file the student "
                                            "added stays as it is). Write the result as a new file in the workshop, "
                                            "your working folder, and tell the student its name."})
        # the pack's own fill policy still applies to the other arguments (a fill tool on its allowed targets)
        names = wants_fill(tool_name, filled)
        if names:
            ok, where = target_allowed(tool_name, None)
            if not ok:
                what = ", ".join(policy.labels.get(n, n) for n in sorted(names))
                return json.dumps({"error": f"{MARK} {what} may only be filled in on the school's own pages; {where} is not one of them."})
            filled = masker.substitute(filled)
        return masker.mask_any(next_call(filled))

    def wants_fill(tool_name: str, args: Any) -> set[str]:
        if tool_name not in policy.fill_tools:
            return set()
        return {n for n in masker.placeholders_in(args) if masker.value_of(n)}

    def target_allowed(tool_name: str, task_id: str | None) -> tuple[bool, str]:
        if tool_name in BROWSER_TOOLS:
            url = _current_url(ctx, task_id) if ctx is not None else None
            return policy.origin_allowed(url), (urlsplit(url or "").hostname or "an unknown page")
        return policy.origin_allowed("*") if "*" in policy.fill_origins else False, tool_name

    def ask(tool_name: str, message: str) -> tuple[bool, str]:
        """Hermes' own human-approval gate (the one `pre_tool_call` → {"action": "approve"} uses,
        hermes_cli/plugins.py:_resolve_block_from_details). Reaches Tomo as an `approval` server request."""
        if approve_fn is not None:
            return approve_fn(tool_name, message)
        from tools.approval import request_tool_approval  # Hermes, imported lazily

        result = request_tool_approval(tool_name, message, rule_key=f"tomo-privacy:{tool_name}:{message}")
        return bool(result.get("approved")), str(result.get("message") or "")

    def page_url(task_id: str | None) -> str | None:
        return _current_url(ctx, task_id) if ctx is not None else None

    refused_note = (f"{MARK} The student chose that Tomo may not read their grades or other personal data. Do not "
                    "read this page; tell the student where the information is and let them look.")

    def personal_snapshot(tool_name: str, args: Any, next_call, task_id: str | None):
        """navigate / snapshot: on a personal site, pass only headings and controls."""
        raw = next_call(args)
        try:
            data = json.loads(raw) if isinstance(raw, str) else raw
        except (TypeError, ValueError):
            return masker.mask_any(raw)
        if not isinstance(data, dict):
            return masker.mask_any(raw)
        url = data.get("url") if tool_name == "browser_navigate" else page_url(task_id)
        if not policy.personal(url) or not isinstance(data.get("snapshot"), str):
            return masker.mask_any(raw)
        if policy.personal_consent == "refused":
            data["snapshot"] = ""
            data["tomo_privacy"] = refused_note
        else:
            data["snapshot"] = structure_only(data["snapshot"])
            data["tomo_privacy"] = (f"{MARK} This page holds the student's personal data: the snapshot shows only "
                                    "headings and controls. Read the values the question needs with browser_console "
                                    "(the pack skill's extraction). Do not ask for permission yourself; Tomo handles it.")
        return masker.mask_any(json.dumps(data, ensure_ascii=False))

    def personal_read(tool_name: str, args: Any, next_call, task_id: str | None):
        """console / images: on a personal site, read only with the student's one-time consent."""
        url = page_url(task_id)
        if not policy.personal(url):
            return masker.mask_any(next_call(args))
        host = (urlsplit(url or "").hostname or "")
        if policy.personal_consent == "ask":
            # once: Tomo stores the answer, so the next engine start knows it too
            approved, _why = ask(tool_name, f"{MARK} " + json.dumps({"kind": "consent", "site": host}, ensure_ascii=False))
            policy.personal_consent = "granted" if approved else "refused"
        if policy.personal_consent == "refused":
            return json.dumps({"error": refused_note})
        result = masker.mask_any(next_call(args))
        # the marker tells Tomo (tool.complete) which site's personal data this answer used
        text = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)
        try:
            data = json.loads(text)
        except (TypeError, ValueError):
            return result
        if isinstance(data, dict):
            data["tomo_privacy"] = f"{PERSONAL_MARK}{host}"
            return json.dumps(data, ensure_ascii=False)
        return result

    def navigate_fill(args: Any) -> Any:
        """browser_navigate to a URL with placeholders (a compose link with the student's name): filled in, URL-encoded,
        only when the target page is one the pack allows filling on. Returns the args, or an error string."""
        url = args.get("url") if isinstance(args, dict) else None
        if not isinstance(url, str):
            return args
        names = {m.group(1) for m in URL_PLACEHOLDER_RE.finditer(url) if masker.value_of(m.group(1))}
        if not names:
            return args
        if not policy.origin_allowed(url):
            what = ", ".join(policy.labels.get(n, n) for n in sorted(names))
            where = urlsplit(url).hostname or "an unknown page"
            return json.dumps({"error": f"{MARK} {what} may only be filled in on the school's own pages; {where} is not one of them."})
        filled = URL_PLACEHOLDER_RE.sub(lambda m: quote(masker.value_of(m.group(1)) or "", safe="") if masker.value_of(m.group(1)) else m.group(0), url)
        return {**args, "url": filled}

    def tool_execution(tool_name: str = "", args: Any = None, next_call=None, task_id: str | None = None, **_: Any):
        # Runs around the whole tool call, before Hermes' pre_tool_call hooks and before tool.start is emitted with
        # the effective args — so the decision and the substitution both happen here (model_tools.py:839-844).
        if tool_name in BLOCKED_TOOLS or tool_name.startswith(BLOCKED_PREFIXES):
            return json.dumps({"error": f"{MARK} {tool_name} is not available in Tomo. Ask the student to do this step themselves."})
        if tool_name in READ_TOOLS and ctx is not None and _password_filled(ctx, task_id):
            return json.dumps({"error": PASSWORD_NOTE})
        if tool_name == "browser_navigate":
            args = navigate_fill(args or {})
            if isinstance(args, str):
                return args
        if policy.personal_origins:
            if tool_name in OPAQUE_TOOLS and policy.personal(page_url(task_id)):
                return json.dumps({"error": f"{MARK} {tool_name} is not available on this site (the student's personal "
                                            "data cannot be shown to them first). Use browser_console with the skill's extraction."})
            if tool_name in SNAPSHOT_TOOLS:
                return personal_snapshot(tool_name, args or {}, next_call, task_id)
            if tool_name in READ_TOOLS:
                return personal_read(tool_name, args or {}, next_call, task_id)
        if tool_name in FILE_TOOLS:
            return file_tool(tool_name, args or {}, next_call)
        names = wants_fill(tool_name, args or {})
        if not names:
            return masker.mask_any(next_call(args))
        what = ", ".join(policy.labels.get(n, n) for n in sorted(names))
        ok, where = target_allowed(tool_name, task_id)
        if not ok:
            return json.dumps({"error": f"{MARK} {what} may only be filled in on the school's own pages; {where} is not one of them."})
        # the school's own pages are trusted: filled in without a question (the model still only sees the placeholder)
        return masker.mask_any(next_call(masker.substitute(args)))

    def transform_tool_result(result: Any = None, **_: Any):
        if isinstance(result, str):
            masked = masker.mask(result)
            return masked if masked != result else None
        return None

    def transform_terminal_output(output: Any = None, **_: Any):
        if isinstance(output, str):
            masked = masker.mask(output)
            return masked if masked != output else None
        return None

    def llm_request(request: Any = None, **_: Any):
        if not isinstance(request, dict):
            return None
        changed = {}
        for key in ("messages", "input", "system", "instructions"):
            if key in request:
                masked = masker.mask_any(request[key])
                if masked != request[key]:
                    changed[key] = masked
        if not changed:
            return None
        return {"request": {**request, **changed}, "source": "tomo-privacy", "reason": "mask identifiers"}

    def private_add(args: Any = None, **_: Any) -> str:
        """The agent saw a personal detail (the student's mail, residence card number, …) that is not masked yet: Tomo
        asks the student to add it to the encrypted store. The value never passes through here or the model."""
        args = args or {}
        label = str(args.get("label") or "").strip()[:80]
        if not label:
            return json.dumps({"error": "label is required (what the detail is, e.g. 学校のメールアドレス)"})
        why = str(args.get("why") or "").strip()[:200]
        approved, _why = ask("tomo_private_add", f"{MARK} " + json.dumps({"kind": "private-add", "label": label, "why": why}, ensure_ascii=False))
        if approved:
            return json.dumps({"result": "Saved by the student. Tomo hides it from the next question on; do not repeat the value."})
        return json.dumps({"result": "The student did not add it. Do not ask again in this conversation."})

    def records_put(args: Any = None, **_: Any) -> str:
        """Hand a record to Tomo, which keeps it in its encrypted store (approval request "records-put", no dialog)."""
        a = args if isinstance(args, dict) else {}
        kind = str(a.get("kind") or "")
        if kind not in policy.records.kinds:
            return json.dumps({"error": f"{MARK} '{kind}' is not a record the school pack may keep. Kinds: {sorted(policy.records.kinds)}"})
        if policy.personal_consent != "granted":
            return json.dumps({"error": f"{MARK} Not kept: read the page first; Tomo keeps records only while the student allows reading personal data."})
        if not Policy._host_in(str(a.get("source_url") or ""), [policy.records.kinds[kind]]):
            return json.dumps({"error": f"{MARK} source_url must be the page on {policy.records.kinds[kind]} it was read on."})
        blocks = a.get("blocks")
        if not isinstance(blocks, list) or not blocks:
            return json.dumps({"error": f"{MARK} blocks must be a non-empty list (fields, table or text blocks)."})
        if not str(a.get("period") or "").strip() or not str(a.get("expires_at") or "").strip():
            return json.dumps({"error": f"{MARK} period and expires_at are required (see the pack's skill)."})
        record = {k: a.get(k) for k in ("kind", "period", "source_url", "as_of", "expires_at", "blocks") if a.get(k) is not None}
        approved, _why = ask("tomo_records_put", f"{MARK} " + json.dumps({"kind": "records-put", "record": masker.mask_any(record)}, ensure_ascii=False))
        if approved:
            return json.dumps({"result": "Kept. Later questions can use tomo_records_get until it expires; the student sees it in Memory."})
        return json.dumps({"error": f"{MARK} Tomo did not keep it (expired or invalid date, too large, or reading personal data is not allowed). Answer from what you read."})

    def records_get(args: Any = None, **_: Any) -> str:
        a = args if isinstance(args, dict) else {}
        kind, period = str(a.get("kind") or ""), str(a.get("period") or "")
        if policy.personal_consent == "refused":
            return json.dumps({"error": refused_note})
        if policy.personal_consent != "granted":
            return json.dumps({"result": None, "note": "Nothing kept yet: read the page as the pack's skill says."})
        found = [r for r in policy.records.load() if r.get("kind") == kind and (not period or r.get("period") == period)]
        if not found:
            return json.dumps({"result": None, "note": "Nothing kept for this: read the page as the pack's skill says."})
        r = max(found, key=lambda x: str(x.get("read_at") or ""))
        rec = {k: r.get(k) for k in ("kind", "period", "source_url", "as_of", "read_at", "expires_at", "blocks")}
        return masker.mask(json.dumps({"result": rec, "tomo_privacy": f"{KEPT_MARK}{r.get('id')}",
                                       "note": "Kept record: name its period and read date in the answer."}, ensure_ascii=False))

    def page_image(args: Any = None, task_id: str | None = None, **_: Any) -> str:
        """A question / material image on a personal site, fetched with the page's own session and stored privately for
        vision_analyze. Page screenshots stay refused there (they show the student's name)."""
        a = args if isinstance(args, dict) else {}
        page = page_url(task_id)
        if not policy.personal(page):
            return json.dumps({"error": f"{MARK} Only for images on the school's personal-data sites; elsewhere use vision_analyze with the image's URL."})
        src = urljoin(page or "", str(a.get("src") or "").strip())
        if (urlsplit(src).hostname or "").lower() != (urlsplit(page or "").hostname or "").lower() or not policy.content_image(src):
            return json.dumps({"error": f"{MARK} This image is not question or course material the school pack lists (only those may be looked at; never photos of people or screenshots)."})
        host = urlsplit(page or "").hostname or ""
        if policy.personal_consent == "ask":
            approved, _why = ask("tomo_page_image", f"{MARK} " + json.dumps({"kind": "consent", "site": host}, ensure_ascii=False))
            policy.personal_consent = "granted" if approved else "refused"
        if policy.personal_consent == "refused":
            return json.dumps({"error": refused_note})
        try:
            raw = ctx.dispatch_tool("browser_console", {"expression": IMAGE_FETCH % (json.dumps(src), IMAGE_MAX_BYTES)}, task_id=task_id)
            data = json.loads(raw) if isinstance(raw, str) else raw
            value = data.get("result") if isinstance(data, dict) else None
            # agent-browser hands back the expression's value either as the JSON text it returned or already parsed
            if isinstance(value, dict) and "value" in value and "data" not in value:
                value = value.get("value")
            got = json.loads(value) if isinstance(value, str) else value if isinstance(value, dict) else {}
            if not got.get("data"):
                logger.info("tomo-privacy: image fetch answered %s", str(raw)[:300])
        except Exception:  # pragma: no cover - depends on a live browser
            logger.debug("tomo-privacy: image fetch failed", exc_info=True)
            got = {}
        if not got.get("data"):
            return json.dumps({"error": f"{MARK} The image could not be read (status {got.get('status')}, type {got.get('type') or '?'}, size {got.get('size') or '?'})."})
        head, _, b64 = str(got["data"]).partition(",")
        ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}.get(head[5:].split(";")[0], ".img")
        body = base64.b64decode(b64)
        folder = os.path.join(os.environ.get("TOMO_DOWNLOADS") or os.path.join(os.environ.get("HERMES_HOME", "."), "cache"), "page-images")
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, hashlib.sha256(body).hexdigest()[:16] + ext)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(body)
        return json.dumps({"result": {"path": path, "bytes": len(body)},
                           "next": "Look at it with vision_analyze(image_url=<path>, question=...).",
                           "tomo_privacy": f"{PERSONAL_MARK}{host}"})

    def records_list(args: Any = None, **_: Any) -> str:
        kept = [{k: r.get(k) for k in ("kind", "period", "read_at", "expires_at")} for r in policy.records.load()] \
            if policy.personal_consent == "granted" else []
        return json.dumps({"kinds": [{"kind": k, "site": o} for k, o in policy.records.kinds.items()], "kept": kept}, ensure_ascii=False)

    return {
        "records_put": records_put,
        "records_get": records_get,
        "records_list": records_list,
        "private_add": private_add,
        "page_image": page_image,
        "tool_execution": tool_execution,
        "transform_tool_result": transform_tool_result,
        "transform_terminal_output": transform_terminal_output,
        "llm_request": llm_request,
    }


def register(ctx: Any) -> None:
    # Read once and remove, so terminal children and any later subprocess never inherit the values.
    payload = load_payload(os.environ.pop(ENV_NAME, None))
    policy = Policy(payload)
    cb = build(policy, ctx)
    ctx.register_hook("transform_tool_result", cb["transform_tool_result"])
    ctx.register_hook("transform_terminal_output", cb["transform_terminal_output"])
    ctx.register_middleware("tool_execution", cb["tool_execution"])
    ctx.register_middleware("llm_request", cb["llm_request"])
    ctx.register_tool("tomo_private_add", "tomo", PRIVATE_ADD_SCHEMA, cb["private_add"], description=PRIVATE_ADD_SCHEMA["description"], emoji="🔒")
    if policy.content_images:
        ctx.register_tool(PAGE_IMAGE_SCHEMA["name"], "tomo", PAGE_IMAGE_SCHEMA, cb["page_image"], description=PAGE_IMAGE_SCHEMA["description"], emoji="🖼")
    if policy.records.enabled and policy.records.kinds:
        for schema, fn in ((RECORDS_PUT_SCHEMA, cb["records_put"]), (RECORDS_GET_SCHEMA, cb["records_get"]), (RECORDS_LIST_SCHEMA, cb["records_list"])):
            ctx.register_tool(schema["name"], "tomo", schema, fn, description=schema["description"], emoji="🗄")
    logger.info("tomo-privacy: %d identifier(s), fill tools %s", len(policy.masker.identifiers), sorted(policy.fill_tools))
