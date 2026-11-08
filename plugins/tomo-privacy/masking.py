"""Identifier masking for Tomo: real values ⇄ {{PLACEHOLDER}}. Python twin of src/shared/privacy/masker.ts (same
rules, shared cases in test/fixtures/masking-cases.json).

  * NFKC: full-width letters/digits (２３Ｂ０００１) match their ASCII value; case-insensitive; hiragana ⇄ katakana;
  * identifiers (kind "id") never match inside a longer alphanumeric token;
  * names (kind "name"): any (or no) whitespace between the parts; romaji also in reverse order and with a comma.
    A name with one space is "family given"; kanji without a space is a Chinese name (first character = family name);
    several spaces = no family name. The parts on their own become {{NAME_FAMILY}} / {{NAME_GIVEN}}: two or more
    kanji when no other kanji touches them (湘南さん, not 湘南工科大学), romaji of three or more letters as a word,
    and one kanji, up to two letters or kana only when a form of address follows (李さん, Li-san).
Longer matches win over shorter ones, a full name before its parts.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Iterable

PLACEHOLDER_RE = re.compile(r"\{\{([A-Z][A-Z0-9_]*)\}\}")
_SPACE = r"[\s　]*"
_LATIN_SEP = r"[\s　]*[,，]?[\s　]*"
_ALNUM_EDGE = "0-9A-Za-z０-９Ａ-Ｚａ-ｚ"
_HAN = "\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3005"
_HONORIFIC = (r"(?=[\s　]*(?:さん|さま|様|くん|君|ちゃん|先生|せんせい|氏|殿|同学|同學|老师|老師)"
              r"|[\s　-]*(?:san|sama|kun|chan|sensei)(?![A-Za-z]))")
_LATIN_RE = re.compile(r"^[0-9A-Za-z'.-]+$")
_HAN_RE = re.compile("^[" + _HAN + "]+$")


def _fullwidth(text: str) -> str:
    """ASCII letters/digits → their full-width forms (the inverse of what NFKC folds)."""
    out = []
    for ch in text:
        code = ord(ch)
        out.append(chr(code + 0xFEE0) if 0x21 <= code <= 0x7E and ch.isalnum() else ch)
    return "".join(out)


def _other_kana(ch: str) -> str:
    """Hiragana ⇄ katakana (ふりがな and フリガナ are the same name)."""
    code = ord(ch)
    if 0x3041 <= code <= 0x3096:
        return chr(code + 0x60)
    if 0x30A1 <= code <= 0x30F6:
        return chr(code - 0x60)
    return ch


def _char_class(ch: str) -> str:
    """Pattern for one character that also accepts its full-width / NFKC / other-kana variants."""
    variants = {ch, unicodedata.normalize("NFKC", ch), _fullwidth(ch), _other_kana(ch)}
    if len(variants) == 1:
        return re.escape(ch)
    return "(?:" + "|".join(re.escape(v) for v in sorted(variants, key=len, reverse=True)) + ")"


def _chars(text: str) -> str:
    return "".join(_char_class(c) for c in text)


def name_parts(value: str) -> tuple[str, str] | None:
    """Family and given name of one spelling (see the module docstring); None when the name is not split."""
    tokens = [t for t in re.split(r"[\s　]+", unicodedata.normalize("NFKC", value or "").strip()) if t]
    if len(tokens) == 2:
        return tokens[0], tokens[1]
    if len(tokens) == 1 and _HAN_RE.match(tokens[0]) and len(tokens[0]) >= 2:
        return tokens[0][0], tokens[0][1:]
    return None


def _part_pattern(part: str) -> str:
    """A name part on its own, guarded so that it does not hit inside other words."""
    if _LATIN_RE.match(part):
        return f"(?<![{_ALNUM_EDGE}])" + _chars(part) + f"(?![{_ALNUM_EDGE}])" + (_HONORIFIC if len(part) <= 2 else "")
    if _HAN_RE.match(part) and len(part) >= 2:
        return f"(?<![{_HAN}])" + _chars(part) + f"(?![{_HAN}])"
    return _chars(part) + _HONORIFIC


@dataclass
class Identifier:
    name: str  # placeholder variable, e.g. STUDENT_NUMBER
    values: list[str]
    kind: str = "id"  # "id" | "name"


@dataclass
class Masker:
    identifiers: list[Identifier] = field(default_factory=list)

    def __post_init__(self) -> None:
        # (length of the text it matches, priority: full names first, pattern, placeholder)
        rules: list[tuple[int, int, str, str]] = []
        self._derived: dict[str, str] = {}
        for ident in self.identifiers:
            first = name_parts(ident.values[0]) if ident.kind == "name" and ident.values else None
            if first:
                self._derived[ident.name + "_FAMILY"], self._derived[ident.name + "_GIVEN"] = first
            for raw in ident.values:
                value = unicodedata.normalize("NFKC", raw or "").strip()
                if len(re.sub(r"[\s　]+", "", value)) < 2:  # a single character would mask half the conversation
                    continue
                if ident.kind != "name":
                    # never inside a longer alphanumeric token (23B00011 is not 23B0001)
                    rules.append((len(value), 0, f"(?<![{_ALNUM_EDGE}])" + _chars(value) + f"(?![{_ALNUM_EDGE}])", "{{" + ident.name + "}}"))
                    continue
                tokens = [t for t in re.split(r"[\s　]+", value) if t]
                latin = all(_LATIN_RE.match(t) for t in tokens)
                length = len("".join(tokens))
                rules.append((length, 0, (_LATIN_SEP if latin else _SPACE).join(_chars(t) for t in tokens), "{{" + ident.name + "}}"))
                if latin and len(tokens) == 2:
                    rules.append((length, 0, _LATIN_SEP.join(_chars(t) for t in reversed(tokens)), "{{" + ident.name + "}}"))
                parts = name_parts(value)
                if parts:
                    rules.append((len(parts[0]), 1, _part_pattern(parts[0]), "{{" + ident.name + "_FAMILY}}"))
                    rules.append((len(parts[1]), 1, _part_pattern(parts[1]), "{{" + ident.name + "_GIVEN}}"))
        rules.sort(key=lambda r: (-r[0], r[1]))
        self._patterns: list[tuple[re.Pattern[str], str]] = [(re.compile(p, re.IGNORECASE), ph) for _, _, p, ph in rules]
        self._by_name = {i.name: i for i in self.identifiers}

    @classmethod
    def from_payload(cls, payload: dict[str, Any]) -> "Masker":
        return cls([Identifier(i["name"], list(i.get("values") or []), i.get("kind", "id"))
                    for i in payload.get("identifiers", [])])

    def mask(self, text: str) -> str:
        if not text or not self._patterns:
            return text
        for pattern, placeholder in self._patterns:
            text = pattern.sub(placeholder, text)
        return text

    def mask_any(self, value: Any) -> Any:
        """Mask every string inside lists / dicts (keys included); other values pass through."""
        if isinstance(value, str):
            return self.mask(value)
        if isinstance(value, list):
            return [self.mask_any(v) for v in value]
        if isinstance(value, tuple):
            return tuple(self.mask_any(v) for v in value)
        if isinstance(value, dict):
            return {self.mask_any(k) if isinstance(k, str) else k: self.mask_any(v) for k, v in value.items()}
        return value

    def contains_real_value(self, text: str) -> bool:
        return self.mask(text) != text

    def value_of(self, name: str) -> str | None:
        ident = self._by_name.get(name)
        if ident and ident.values:
            return ident.values[0]
        return self._derived.get(name)

    def placeholders_in(self, value: Any) -> set[str]:
        found: set[str] = set()
        for s in _strings(value):
            found.update(m.group(1) for m in PLACEHOLDER_RE.finditer(s))
        return found

    def substitute(self, value: Any) -> Any:
        """{{NAME}} → real value inside every string (unknown names stay as they are)."""
        if isinstance(value, str):
            return PLACEHOLDER_RE.sub(lambda m: self.value_of(m.group(1)) or m.group(0), value)
        if isinstance(value, list):
            return [self.substitute(v) for v in value]
        if isinstance(value, dict):
            return {k: self.substitute(v) for k, v in value.items()}
        return value


def _strings(value: Any) -> Iterable[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, (list, tuple)):
        for v in value:
            yield from _strings(v)
    elif isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)


def load_payload(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {}
