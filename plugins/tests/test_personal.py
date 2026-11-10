"""tomo-privacy personal-data gate: on the pack's personal sites, snapshots carry only headings and controls, values
read with browser_console need the student's one-time consent (Hatch, or asked once), screenshots / raw CDP are
refused, and a refusal blocks reading. Driven without Hermes: a fake ctx answers `location.href`, next_call returns canned tool output."""
import json
import os

import importlib.util

HERE = os.path.dirname(__file__)
spec = importlib.util.spec_from_file_location("tomo_privacy_p", os.path.join(HERE, "..", "tomo-privacy", "__init__.py"),
                                              submodule_search_locations=[os.path.join(HERE, "..", "tomo-privacy")])
tp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tp)

PORTAL = "https://portal.example-u.ac.jp/campusweb/campussquare.do?_flowExecutionKey=e1s1"
OTHER = "https://www.example-u.ac.jp/news"
SNAPSHOT = "\n".join([
    '- heading "単位修得状況照会" [level=2]',
    '- table:',
    '  - row:',
    '    - cell "学生氏名"',
    '    - cell "Lin Mei"',
    '    - cell "累積GPA"',
    '    - cell "3.12"',
    '    - cell "情報リテラシー" [ref=e18]',
    '    - columnheader "評価" [ref=e11]',
    '- button "画面に表示する" [ref=e7]',
    '- link "ログアウト" [ref=e2]',
])


def payload(consent="granted"):
    return {
        "identifiers": [{"name": "FULL_NAME", "values": ["Lin Mei"], "kind": "name", "label": "name"}],
        "fill": {"tools": ["browser_type"], "origins": ["portal.example-u.ac.jp"]},
        "personal": {"origins": ["portal.example-u.ac.jp"], "consent": consent},
    }


class Ctx:
    def __init__(self, url, password=False):
        self.url = url
        self.password = password

    def dispatch_tool(self, name, args, **_):
        assert name == "browser_console"
        if args == {"expression": tp.PASSWORD_CHECK}:
            return json.dumps({"success": True, "result": "1" if self.password else "0"})
        assert args == {"expression": "location.href"}
        return json.dumps({"success": True, "result": self.url})


def gate(url=PORTAL, consent="granted", approve=True, password=False):
    asked = []

    def approve_fn(tool, message):
        asked.append(message)
        return approve, ""

    cb = tp.build(tp.Policy(payload(consent)), Ctx(url, password), approve_fn)
    return cb["tool_execution"], asked


def nav_result(url):
    return json.dumps({"success": True, "url": url, "title": "CampusSquare", "snapshot": SNAPSHOT})


def test_navigate_on_personal_site_keeps_only_headings_and_controls():
    run, asked = gate()
    out = json.loads(run("browser_navigate", {"url": PORTAL}, lambda a: nav_result(PORTAL)))
    assert "画面に表示する" in out["snapshot"] and "単位修得状況照会" in out["snapshot"]
    assert "3.12" not in out["snapshot"] and "情報リテラシー" not in out["snapshot"]
    assert "Lin Mei" not in json.dumps(out, ensure_ascii=False)
    assert "Do not ask for permission" in out["tomo_privacy"]
    assert asked == []  # structure only: nothing to approve


def test_navigate_elsewhere_is_untouched_but_masked():
    run, _ = gate(url=OTHER)
    out = json.loads(run("browser_navigate", {"url": OTHER}, lambda a: nav_result(OTHER)))
    assert "3.12" in out["snapshot"] and "{{FULL_NAME}}" in out["snapshot"] and "tomo_privacy" not in out


def test_snapshot_tool_uses_the_real_page_url():
    run, _ = gate()
    out = json.loads(run("browser_snapshot", {}, lambda a: json.dumps({"success": True, "snapshot": SNAPSHOT})))
    assert "3.12" not in out["snapshot"]


def read(run, value="3.12"):
    return run("browser_console", {"expression": "x"}, lambda a: json.dumps({"success": True, "result": value}, ensure_ascii=False))


def test_console_read_with_consent_passes_without_a_question_and_is_marked():
    run, asked = gate(consent="granted")
    value = json.dumps({"累積GPA": "3.12", "name": "Lin Mei"}, ensure_ascii=False)
    out = read(run, value)
    assert "3.12" in out and "Lin Mei" not in out and asked == []
    assert json.loads(out)["tomo_privacy"] == tp.PERSONAL_MARK + "portal.example-u.ac.jp"


def test_undecided_consent_is_asked_once_and_remembered():
    run, asked = gate(consent="ask", approve=True)
    assert "3.12" in read(run) and "3.12" in read(run)
    assert len(asked) == 1
    desc = json.loads(asked[0].replace(tp.MARK, "", 1))
    assert desc == {"kind": "consent", "site": "portal.example-u.ac.jp"}


def test_undecided_consent_declined_reads_nothing_and_is_not_asked_again():
    run, asked = gate(consent="ask", approve=False)
    out = read(run)
    assert "3.12" not in out and "may not read" in out
    assert "3.12" not in read(run) and len(asked) == 1


def test_console_elsewhere_needs_no_approval():
    run, asked = gate(url=OTHER)
    out = run("browser_console", {"expression": "x"}, lambda a: json.dumps({"success": True, "result": "hello"}))
    assert "hello" in out and asked == []


def test_hatch_refusal_reads_nothing():
    run, asked = gate(consent="refused")
    ran = []
    out = run("browser_console", {"expression": "x"}, lambda a: ran.append(1) or json.dumps({"result": "3.12"}))
    assert ran == [] and "may not read" in out and asked == []
    nav = json.loads(run("browser_navigate", {"url": PORTAL}, lambda a: nav_result(PORTAL)))
    assert nav["snapshot"] == "" and "may not read" in nav["tomo_privacy"]


def test_screenshots_and_raw_cdp_are_refused_on_personal_sites():
    run, _ = gate()
    for tool in ("browser_vision", "browser_cdp"):
        ran = []
        out = run(tool, {}, lambda a: ran.append(1) or "{}")
        assert ran == [] and "not available on this site" in out
    run2, _ = gate(url=OTHER)
    assert run2("browser_vision", {}, lambda a: '{"ok": true}') == '{"ok": true}'


def test_structure_only_keeps_refs_and_headings():
    assert tp.structure_only(SNAPSHOT).splitlines() == [
        '- heading "単位修得状況照会" [level=2]', '    - columnheader "評価" [ref=e11]', '- button "画面に表示する" [ref=e7]',
        '- link "ログアウト" [ref=e2]']


def test_a_filled_password_field_blocks_page_reads_but_not_the_sign_in_click():
    # the browser filled in a remembered login: the agent may press the button, but nothing reads the page
    run, asked = gate(url=OTHER, password=True)
    ran = []
    out = run("browser_console", {"expression": "document.querySelector('input[type=password]').value"}, lambda a: ran.append(1) or "secret")
    assert ran == [] and "password" in out and "browser_click" in out and asked == []
    clicked = run("browser_click", {"ref": "@e3"}, lambda a: json.dumps({"success": True}))
    assert json.loads(clicked)["success"] is True


def test_private_add_asks_with_the_label_only_and_reports_the_answer():
    for approve, word in ((True, "Saved"), (False, "did not")):
        asked = []
        cb = tp.build(tp.Policy(payload()), Ctx(OTHER), lambda tool, msg: (asked.append(msg), (approve, ""))[1])
        out = cb["private_add"]({"label": "residence card number", "why": "It was on the page."})
        assert len(asked) == 1 and asked[0].startswith(tp.MARK)
        req = json.loads(asked[0][len(tp.MARK):])
        assert req == {"kind": "private-add", "label": "residence card number", "why": "It was on the page."}
        assert word in out


def test_navigate_fills_placeholders_only_where_filling_is_allowed():
    # a compose link with the student's name: filled (URL-encoded) on an allowed site, the result masked again
    run, _ = gate()
    seen = []

    def nav(args):
        seen.append(args["url"])
        return json.dumps({"success": True, "url": args["url"], "snapshot": '- textbox "本文" [ref=e3]'})

    out = run("browser_navigate", {"url": "https://portal.example-u.ac.jp/compose?body=%7B%7BFULL_NAME%7D%7D%20{{FULL_NAME}}"}, nav, None)
    assert seen == ["https://portal.example-u.ac.jp/compose?body=Lin%20Mei%20Lin%20Mei"]
    assert "Lin Mei" not in out
    # anywhere else: refused, nothing opened
    seen.clear()
    out = run("browser_navigate", {"url": "https://evil.example.com/?n={{FULL_NAME}}"}, nav, None)
    assert seen == [] and "may only be filled in" in json.loads(out)["error"]
    # a URL without placeholders passes unchanged
    run("browser_navigate", {"url": OTHER}, nav, None)
    assert seen == [OTHER]


MOODLE = "https://moodle2026.example-u.ac.jp/mod/quiz/attempt.php?attempt=1&page=3"
PNG = "data:image/png;base64," + __import__("base64").b64encode(b"\x89PNG fake").decode()


class ImageCtx:
    def __init__(self, url):
        self.url, self.fetched = url, []

    def dispatch_tool(self, name, args, **_):
        expr = args["expression"]
        if expr == "location.href":
            return json.dumps({"success": True, "result": self.url})
        if expr == tp.PASSWORD_CHECK:
            return json.dumps({"success": True, "result": "0"})
        self.fetched.append(expr)
        return json.dumps({"success": True, "result": json.dumps({"status": 200, "type": "image/png", "size": 9, "data": PNG})})


def image_tool(consent="granted", url=MOODLE, tmp=None):
    p = payload(consent)
    p["personal"] = {"origins": ["moodle{year}.example-u.ac.jp"], "consent": consent,
                     "images": {"moodle{year}.example-u.ac.jp": ["/pluginfile.php/*/question/*", "/pluginfile.php/*/mod_resource/*"]}}
    ctx = ImageCtx(url)
    return tp.build(tp.Policy(p), ctx, lambda tool, msg: (True, ""))["page_image"], ctx


def test_year_sites():
    assert tp.host_matches("moodle2026.example-u.ac.jp", "moodle{year}.example-u.ac.jp")
    assert not tp.host_matches("moodle26.example-u.ac.jp", "moodle{year}.example-u.ac.jp")
    assert not tp.host_matches("xmoodle2026.example-u.ac.jp", "moodle{year}.example-u.ac.jp")
    assert tp.Policy({"personal": {"origins": ["moodle{year}.example-u.ac.jp"]}}).personal(MOODLE)


def test_page_image_only_content_images(tmp_path, monkeypatch):
    monkeypatch.setenv("TOMO_DOWNLOADS", str(tmp_path))
    run, ctx = image_tool()
    out = json.loads(run({"src": "/pluginfile.php/9/question/questiontext/1/2/3/No7-4.png"}, task_id="t"))
    path = out["result"]["path"]
    assert open(path, "rb").read() == b"\x89PNG fake" and path.endswith(".png") and "vision_analyze" in out["next"]
    if os.name != "nt":  # Windows has no Unix modes; the file sits in the student's own profile there
        assert (os.stat(path).st_mode & 0o777) == 0o600
    assert out["tomo_privacy"].endswith("moodle2026.example-u.ac.jp")
    # a profile picture, another site, or no consent: refused, nothing fetched
    ctx.fetched.clear()
    assert "not question or course material" in json.loads(run({"src": "/pluginfile.php/5/user/icon/boost/f1"}, task_id="t"))["error"]
    assert "not question or course material" in json.loads(run({"src": "https://evil.example.com/pluginfile.php/9/question/x.png"}, task_id="t"))["error"]
    assert ctx.fetched == []
    refused, ctx2 = image_tool(consent="refused")
    assert "may not read" in json.loads(refused({"src": "/pluginfile.php/9/question/a.png"}, task_id="t"))["error"] and ctx2.fetched == []
    elsewhere, _ = image_tool(url="https://www.example-u.ac.jp/news")
    assert "personal-data sites" in json.loads(elsewhere({"src": "/a.png"}, task_id="t"))["error"]
