import json

import pytest

from server import gate


def summary(queries, accepted, parts=1, align=None):
    if isinstance(parts, int):
        raw_parts = [{}] * parts
    else:
        raw_parts = [{"frames": p} if isinstance(p, int) else p for p in parts]
    data = {"inspect": {"queries": queries, "accepted": accepted, "parts": raw_parts}}
    if align is not None:
        data["align"] = align
    return data


def test_publish_when_ratio_met():
    v = gate.evaluate(summary(10, 7))
    assert (v.decision, v.reasons, v.queries, v.accepted) == ("publish", (), 10, 7)


@pytest.mark.parametrize(
    "data, decision, codes",
    [
        (summary(10, 6), "reject", ["low_acceptance"]),
        (summary(10, 10, 2), "reject", ["map_fragmented"]),
        (summary(0, 0), "hold", ["no_test_photos"]),
        (summary(4, 4), "hold", ["too_few_test_photos"]),
        ({}, "hold", ["no_test_photos"]),
        (summary(4, 1, 2), "reject", ["map_fragmented", "too_few_test_photos"]),
        (summary(12, 12, [703, 2]), "publish", []),
        (summary(12, 12, [430, 276]), "reject", ["map_fragmented"]),
        (summary(12, 12, [5]), "publish", []),
        (summary(12, 12, [5, 50]), "reject", ["map_fragmented"]),
        (
            summary(12, 12, [706], align={"status": "applied", "residual_over_1m_percent": 39.0}),
            "reject",
            ["arcore_misaligned"],
        ),
        (
            summary(12, 12, [706], align={"status": "applied", "residual_over_1m_percent": 5.0}),
            "publish",
            [],
        ),
        (
            summary(
                12,
                12,
                [706],
                align={
                    "status": "skipped",
                    "reason": "residual_too_high",
                    "residual_over_1m_percent": 31.3,
                },
            ),
            "reject",
            ["arcore_misaligned"],
        ),
        (
            summary(12, 12, [706], align={"status": "failed", "reason": "x"}),
            "publish",
            [],
        ),
        (summary(12, 12, [{}, {}]), "reject", ["map_fragmented"]),
        (
            summary(
                10,
                6,
                [430, 276],
                align={"status": "applied", "residual_over_1m_percent": 12.5},
            ),
            "reject",
            ["map_fragmented", "arcore_misaligned", "low_acceptance"],
        ),
    ],
    ids=[
        "low-ratio",
        "fragmented",
        "no-photos",
        "too-few",
        "missing-inspect",
        "reject-outranks",
        "tiny-fragment",
        "real-fragment",
        "tiny-main-only",
        "tiny-main-plus-real-part",
        "arcore-misaligned",
        "arcore-exactly-5",
        "arcore-skipped-high-median",
        "align-failed",
        "legacy-parts-without-frames",
        "reason-order",
    ],
)
def test_gate_decisions(data, decision, codes):
    v = gate.evaluate(data)
    assert v.decision == decision
    assert [reason.code for reason in v.reasons] == codes


def test_tiny_fragments_become_warning():
    v = gate.evaluate(summary(12, 12, [703, 2, 3]))
    assert v.decision == "publish"
    assert [w.code for w in v.warnings] == ["small_fragments"]
    assert "2" in v.warnings[0].message
    assert "5" in v.warnings[0].message


def test_as_dict_has_warnings_key():
    v = gate.evaluate(summary(10, 7))
    assert gate.as_dict(v)["warnings"] == []


def test_as_dict_is_json_safe():
    v = gate.evaluate(summary(10, 6))
    result = json.loads(json.dumps(gate.as_dict(v)))
    assert result == {
        "decision": "reject",
        "reasons": [{"code": v.reasons[0].code, "message": v.reasons[0].message}],
        "warnings": [],
        "queries": 10,
        "accepted": 6,
    }


def test_reject_text_lists_messages():
    v = gate.evaluate(summary(4, 1, 2))
    result = gate.reject_text(v)
    assert result.startswith("Rejected by the test-photo gate: ")
    assert all(reason.message in result for reason in v.reasons)
