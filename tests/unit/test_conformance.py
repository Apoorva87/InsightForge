"""The shared conformance cases: the Python checker must report exactly the paths the contract names.

platform/tests/conformance.test.js runs the same file against the server's validator.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from insightforge.storage.check import check_documents

CASES = json.loads((Path(__file__).resolve().parents[2] / "docs" / "spec" / "conformance" / "cases.json").read_text())


def apply(document: dict, operations: list[dict]) -> dict:
    document = copy.deepcopy(document)
    for operation in operations:
        *parents, last = operation["path"].lstrip("/").split("/")
        target = document
        for key in parents:
            target = target[int(key)] if isinstance(target, list) else target[key]
        if operation["op"] == "remove":
            del target[int(last) if isinstance(target, list) else last]
            continue
        value = operation["repeat"][0] * operation["repeat"][1] if "repeat" in operation else operation["value"]
        if isinstance(target, list) and int(last) == len(target):
            target.append(value)
        else:
            target[int(last) if isinstance(target, list) else last] = value
    return document


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda case: case["name"])
def test_checker_reports_the_paths_the_contract_names(case):
    document = apply(CASES["base"], case["patch"])
    report = check_documents(document["lesson"], document.get("quiz"), lesson_id="conformance")
    assert sorted({problem["path"] for problem in report["problems"]}) == sorted(case["expect"])
    assert report["ok"] is (not case["expect"])


def test_the_base_package_also_passes_the_authoring_gates():
    report = check_documents(CASES["base"]["lesson"], CASES["base"]["quiz"], strict=True)
    assert report["quality"] == [] and report["ok"]
