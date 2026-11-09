"""tomo-privacy kept records: tomo_records_put hands a record to Tomo through the approval channel (kind
"records-put") only for kinds the pack declares, read on their site, with consent; tomo_records_get reads Tomo's
encrypted copy (AES-256-GCM, the format src/main/records/records.ts writes) and marks the result; expired records
and a refused consent give nothing. Driven without Hermes."""
import base64
import json
import os
import tempfile

import importlib.util
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

HERE = os.path.dirname(__file__)
spec = importlib.util.spec_from_file_location("tomo_privacy_r", os.path.join(HERE, "..", "tomo-privacy", "__init__.py"),
                                              submodule_search_locations=[os.path.join(HERE, "..", "tomo-privacy")])
tp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tp)

KEY = bytes(range(32))
RID = "0f8fad5b-d9cb-469f-a165-70867728950e"
RECORD = {"id": RID, "kind": "portal.self-check", "origin": "portal.example-u.ac.jp", "period": "2026年度 後学期",
          "source_url": "https://portal.example-u.ac.jp/x", "blocks": [{"type": "fields", "items": [["学生氏名", "Lin Mei"], ["判定学年", "2年"]]}],
          "read_at": "2026-11-01T00:00:00Z", "expires_at": "2999-04-01T00:00:00Z"}


def write_copy(path, records, key=KEY):
    """The same file Tomo writes: {"v":1,"iv","tag","data"} (base64)."""
    iv = os.urandom(12)
    sealed = AESGCM(key).encrypt(iv, json.dumps({"records": records}).encode("utf-8"), None)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"v": 1, "iv": base64.b64encode(iv).decode(), "tag": base64.b64encode(sealed[-16:]).decode(),
                   "data": base64.b64encode(sealed[:-16]).decode()}, f)


def tools(consent="granted", records=(RECORD,), approve=True, key=KEY):
    d = tempfile.mkdtemp()
    file = os.path.join(d, "records.enc")
    write_copy(file, list(records))
    payload = {
        "identifiers": [{"name": "FULL_NAME", "values": ["Lin Mei"], "kind": "name", "label": "name"}],
        "personal": {"origins": ["portal.example-u.ac.jp"], "consent": consent},
        "records": {"key": base64.b64encode(key).decode(), "file": file, "kinds": [{"id": "portal.self-check", "origin": "portal.example-u.ac.jp"}]},
    }
    asked = []

    def approve_fn(tool, message):
        asked.append((tool, message))
        return approve, ""

    return tp.build(tp.Policy(payload), None, approve_fn), asked


PUT = {"kind": "portal.self-check", "period": "2026年度 後学期", "source_url": "https://portal.example-u.ac.jp/campusweb/a.do",
       "expires_at": "2027-04-01", "blocks": [{"type": "text", "text": "Lin Mei: 修得単位数 60"}]}


def test_put_hands_the_masked_record_to_tomo():
    cb, asked = tools()
    out = json.loads(cb["records_put"](PUT))
    assert "Kept" in out["result"]
    tool, message = asked[0]
    assert tool == "tomo_records_put" and message.startswith(tp.MARK)
    sent = json.loads(message[len(tp.MARK):])
    assert sent["kind"] == "records-put" and sent["record"]["period"] == "2026年度 後学期"
    assert "Lin Mei" not in message and "{{FULL_NAME}}" in message


def test_put_refuses_undeclared_kinds_other_sites_and_without_consent():
    cb, asked = tools()
    assert "not a record" in json.loads(cb["records_put"]({**PUT, "kind": "portal.timetable"}))["error"]
    assert "source_url" in json.loads(cb["records_put"]({**PUT, "source_url": "https://evil.example.com/"}))["error"]
    assert "blocks" in json.loads(cb["records_put"]({**PUT, "blocks": []}))["error"]
    cb2, asked2 = tools(consent="ask")
    assert "read the page first" in json.loads(cb2["records_put"](PUT))["error"]
    assert not asked and not asked2
    cb3, _ = tools(approve=False)
    assert "did not keep" in json.loads(cb3["records_put"](PUT))["error"]


def test_get_reads_the_copy_masks_and_marks_it():
    cb, _ = tools()
    raw = cb["records_get"]({"kind": "portal.self-check"})
    out = json.loads(raw)
    assert out["result"]["period"] == "2026年度 後学期" and out["result"]["read_at"] == "2026-11-01T00:00:00Z"
    assert out["tomo_privacy"] == f"{tp.KEPT_MARK}{RID}"
    assert "Lin Mei" not in raw and "{{FULL_NAME}}" in raw
    assert json.loads(cb["records_get"]({"kind": "portal.self-check", "period": "2025年度 後学期"}))["result"] is None


def test_nothing_when_expired_refused_or_the_key_is_wrong():
    cb, _ = tools(records=[{**RECORD, "expires_at": "2020-01-01T00:00:00Z"}])
    assert json.loads(cb["records_get"]({"kind": "portal.self-check"}))["result"] is None
    cb2, _ = tools(consent="refused")
    assert "error" in json.loads(cb2["records_get"]({"kind": "portal.self-check"}))
    assert json.loads(cb2["records_list"]({}))["kept"] == []
    cb3, _ = tools(consent="ask")
    assert json.loads(cb3["records_get"]({"kind": "portal.self-check"}))["result"] is None
    # a copy sealed with another key (an old engine start) reads as empty
    file = os.path.join(tempfile.mkdtemp(), "records.enc")
    write_copy(file, [RECORD])
    policy = tp.Policy({"personal": {"consent": "granted"}, "records": {"key": base64.b64encode(bytes(32)).decode(), "file": file, "kinds": []}})
    assert policy.records.load() == []


def test_list_shows_kinds_and_kept_records_without_content():
    cb, _ = tools()
    out = json.loads(cb["records_list"]({}))
    assert out["kinds"] == [{"kind": "portal.self-check", "site": "portal.example-u.ac.jp"}]
    assert out["kept"] == [{"kind": "portal.self-check", "period": "2026年度 後学期", "read_at": "2026-11-01T00:00:00Z", "expires_at": "2999-04-01T00:00:00Z"}]


def test_tools_only_with_a_pack_that_keeps_records():
    registered = []

    class Ctx:
        def register_hook(self, *a, **k): pass
        def register_middleware(self, *a, **k): pass
        def register_tool(self, name, *a, **k): registered.append(name)

    for records, expected in ((None, set()), ({"key": base64.b64encode(KEY).decode(), "file": "x", "kinds": [{"id": "a", "origin": "b"}]},
                                              {"tomo_records_put", "tomo_records_get", "tomo_records_list"})):
        registered.clear()
        os.environ[tp.ENV_NAME] = json.dumps({"identifiers": [], "records": records} if records else {"identifiers": []})
        tp.register(Ctx())
        assert set(registered) - {"tomo_private_add"} == expected
