"""tomo-privacy and the local file tools: placeholders in a path are filled in (a file the student added may sit in a
folder named after them), only in paths; write_file / patch stay inside Tomo's workshop. Driven without Hermes."""
import json
import os
import sys

import importlib.util

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tomo-privacy"))  # its `masking` module

HERE = os.path.dirname(__file__)
spec = importlib.util.spec_from_file_location("tomo_privacy_f", os.path.join(HERE, "..", "tomo-privacy", "__init__.py"),
                                              submodule_search_locations=[os.path.join(HERE, "..", "tomo-privacy")])
tp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tp)

PAYLOAD = {"identifiers": [{"name": "FULL_NAME", "values": ["LinMei", "Lin Mei"], "kind": "name", "label": "name"}]}


def run(tool, args, workshop):
    seen = []

    def next_call(a):
        seen.append(a)
        return json.dumps({"content": "Report by Lin Mei", "path": a.get("path")})

    cb = tp.build(tp.Policy(PAYLOAD), None, None, workshop=workshop)
    out = cb["tool_execution"](tool_name=tool, args=args, next_call=next_call)
    return (seen[0] if seen else None), out


def test_read_file_gets_the_real_path_and_the_result_is_masked(tmp_path):
    ws = tmp_path / "workshop"
    ws.mkdir()
    called, out = run("read_file", {"path": "/Users/{{FULL_NAME}}/Desktop/授業資料 第3回.pdf"}, str(ws))
    assert called["path"] == "/Users/LinMei/Desktop/授業資料 第3回.pdf"
    assert "Lin Mei" not in out and "LinMei" not in out and "{{FULL_NAME}}" in out


def test_only_paths_are_filled_never_the_content(tmp_path):
    ws = tmp_path / "workshop"
    ws.mkdir()
    called, _ = run("write_file", {"path": "summary.md", "content": "For {{FULL_NAME}}"}, str(ws))
    assert called["content"] == "For {{FULL_NAME}}"


def test_writes_inside_the_workshop_pass_relative_and_absolute(tmp_path):
    ws = tmp_path / "workshop"
    (ws / "downloads").mkdir(parents=True)
    for path in ["要約.md", "downloads/tmp.txt", str(ws / "out" / "a.md")]:
        called, out = run("write_file", {"path": path, "content": "x"}, str(ws))
        assert called is not None, path


def test_writes_outside_the_workshop_are_refused(tmp_path):
    ws = tmp_path / "workshop"
    ws.mkdir()
    for path in ["/Users/{{FULL_NAME}}/Desktop/授業資料.pdf", "../escape.md", str(tmp_path / "other.txt"), "~/notes.md"]:
        called, out = run("write_file", {"path": path, "content": "x"}, str(ws))
        assert called is None, path
        assert "outside Tomo's workshop" in json.loads(out)["error"]


def test_patch_files_are_filled_and_checked(tmp_path):
    ws = tmp_path / "workshop"
    ws.mkdir()
    inside = "*** Begin Patch\n*** Add File: notes/{{FULL_NAME}}.md\n+hello\n*** End Patch"
    called, _ = run("patch", {"mode": "patch", "patch": inside}, str(ws))
    assert "*** Add File: notes/LinMei.md" in called["patch"]
    outside = "*** Begin Patch\n*** Update File: /Users/{{FULL_NAME}}/Desktop/report.docx\n@@\n-a\n+b\n*** End Patch"
    called, out = run("patch", {"mode": "patch", "patch": outside}, str(ws))
    assert called is None and "outside" in json.loads(out)["error"]


def test_without_a_workshop_reads_and_writes_pass(tmp_path):
    called, _ = run("write_file", {"path": str(tmp_path / "x.md"), "content": "x"}, "")
    assert called is not None
