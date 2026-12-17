import json

import pytest

from server import gate


def summary(queries, accepted, parts=1, align=None, run=None):
    if isinstance(parts, int):
        raw_parts = [{}] * parts
    else:
        raw_parts = [{"frames": p} if isinstance(p, int) else p for p in parts]
    data = {"inspect": {"queries": queries, "accepted": accepted, "parts": raw_parts}}
    if align is not None:
        data["align"] = align
    if run is not None:
        data["run"] = run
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
        (
            summary(8, 8, [480], run={"mapper": "incremental"}),
            "publish",
            [],
        ),
        (
            summary(
                8,
                8,
                [480],
                run={
                    "mapper": "arcore_posed",
                    "posed": {
                        "arcore_jumps": {"jump_count": 0, "max_speed_mps": 0.29, "jumps": []},
                        "covisibility": {
                            "components": [
                                {"frames": 480, "first": "000001.jpg", "last": "000480.jpg"}
                            ],
                            "boundaries": [],
                        },
                        "weak_frames_percent": 4.8,
                        "mean_reprojection_error_px": 1.65,
                        "pose_shift_over_1m_percent": 50.0,
                    },
                },
            ),
            "publish",
            [],
        ),
        (
            summary(
                8,
                8,
                [480],
                run={
                    "mapper": "arcore_posed",
                    "posed": {
                        "arcore_jumps": {
                            "jump_count": 2,
                            "max_speed_mps": 3.36,
                            "jumps": [
                                {
                                    "frame_a": "000191.jpg",
                                    "frame_b": "000192.jpg",
                                    "speed_mps": 3.19,
                                },
                                {
                                    "frame_a": "000218.jpg",
                                    "frame_b": "000219.jpg",
                                    "speed_mps": 3.36,
                                },
                            ],
                        },
                    },
                },
            ),
            "reject",
            ["arcore_jump"],
        ),
        (
            summary(
                8,
                8,
                [480],
                run={
                    "mapper": "arcore_posed",
                    "posed": {
                        "covisibility": {
                            "components": [
                                {"frames": 453, "first": "000001.jpg", "last": "000480.jpg"},
                                {"frames": 27, "first": "000192.jpg", "last": "000218.jpg"},
                            ],
                            "boundaries": [
                                {
                                    "frame_a": "000191.jpg",
                                    "frame_b": "000192.jpg",
                                    "raw_matches": 448,
                                    "kind": "inconsistent",
                                }
                            ],
                        },
                    },
                },
            ),
            "reject",
            ["posed_inconsistent_block"],
        ),
        (
            summary(
                8,
                8,
                [480],
                run={
                    "mapper": "arcore_posed",
                    "posed": {
                        "covisibility": {
                            "components": [
                                {"frames": 240, "first": "000001.jpg", "last": "000240.jpg"},
                                {"frames": 240, "first": "000241.jpg", "last": "000480.jpg"},
                            ],
                            "boundaries": [
                                {
                                    "frame_a": "000240.jpg",
                                    "frame_b": "000241.jpg",
                                    "raw_matches": 2,
                                    "kind": "visual_gap",
                                }
                            ],
                        },
                    },
                },
            ),
            "publish",
            [],
        ),
        (
            summary(
                8,
                8,
                [480],
                run={"mapper": "arcore_posed", "posed": {"points3D": 40000}},
            ),
            "publish",
            [],
        ),
        (
            summary(
                8,
                8,
                [480],
                align={"status": "applied", "residual_over_1m_percent": 9.0},
                run={
                    "mapper": "arcore_posed",
                    "posed": {
                        "arcore_jumps": {
                            "jump_count": 1,
                            "max_speed_mps": 3.1,
                            "jumps": [
                                {
                                    "frame_a": "000191.jpg",
                                    "frame_b": "000192.jpg",
                                    "speed_mps": 3.1,
                                }
                            ],
                        }
                    },
                },
            ),
            "reject",
            ["arcore_misaligned", "arcore_jump"],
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
        "incremental-unchanged",
        "posed-clean",
        "posed-jump",
        "posed-inconsistent",
        "posed-stairs-gap",
        "posed-legacy-stats",
        "posed-and-arcore",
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


def test_posed_stairs_gap_warning_names_frames():
    clean = gate.evaluate(
        summary(
            8,
            8,
            [480],
            run={
                "mapper": "arcore_posed",
                "posed": {
                    "arcore_jumps": {"jump_count": 0, "max_speed_mps": 0.29, "jumps": []},
                    "covisibility": {
                        "components": [
                            {"frames": 480, "first": "000001.jpg", "last": "000480.jpg"}
                        ],
                        "boundaries": [],
                    },
                    "weak_frames_percent": 4.8,
                    "mean_reprojection_error_px": 1.65,
                },
            },
        )
    )
    assert clean.decision == "publish"
    assert clean.reasons == ()
    assert clean.warnings == ()

    v = gate.evaluate(
        summary(
            8,
            8,
            [480],
            run={
                "mapper": "arcore_posed",
                "posed": {
                    "arcore_jumps": {"jump_count": 0, "max_speed_mps": 0.3, "jumps": []},
                    "covisibility": {
                        "components": [
                            {"frames": 430, "first": "000001.jpg", "last": "000430.jpg"},
                            {"frames": 276, "first": "000431.jpg", "last": "000706.jpg"},
                        ],
                        "boundaries": [
                            {
                                "frame_a": "000430.jpg",
                                "frame_b": "000431.jpg",
                                "raw_matches": 2,
                                "kind": "visual_gap",
                            }
                        ],
                    },
                },
            },
        )
    )
    assert v.decision == "publish"
    assert v.reasons == ()
    assert [w.code for w in v.warnings] == ["visual_gap_bridged_by_arcore"]
    assert "000430.jpg" in v.warnings[0].message
    assert "000431.jpg" in v.warnings[0].message
    assert "ARCore" in v.warnings[0].message


def test_posed_quality_warnings():
    v = gate.evaluate(
        summary(
            8,
            8,
            [480],
            run={
                "mapper": "arcore_posed",
                "posed": {
                    "weak_frames_percent": 14.0,
                    "mean_reprojection_error_px": 2.4,
                },
            },
        )
    )
    assert v.decision == "publish"
    assert v.reasons == ()
    assert [w.code for w in v.warnings] == ["posed_weak_frames", "posed_high_reprojection"]
    assert "14.0" in v.warnings[0].message
    assert "2.4" in v.warnings[1].message


def test_gate_visual_jump_rejects_and_names_frames():
    v = gate.evaluate(
        summary(
            8,
            8,
            [624],
            run={
                "mapper": "arcore_posed",
                "posed": {
                    "visual_jump": {
                        "measured": 619,
                        "skipped": 8,
                        "max_position_m": 1.8,
                        "max_rotation_deg": 8.1,
                        "jumps": [
                            {
                                "frame_a": "000591.jpg",
                                "frame_b": "000592.jpg",
                                "position_m": 1.8,
                                "rotation_deg": 8.1,
                                "inliers": 534,
                            }
                        ],
                        "rotation_outliers": [],
                    }
                },
            },
        )
    )
    assert v.decision == "reject"
    assert [r.code for r in v.reasons] == ["visual_jump"]
    assert "000591.jpg" in v.reasons[0].message
    assert "000592.jpg" in v.reasons[0].message


def test_gate_visual_jump_rotation_outlier_warns_only():
    v = gate.evaluate(
        summary(
            8,
            8,
            [201],
            run={
                "mapper": "arcore_posed",
                "posed": {
                    "visual_jump": {
                        "measured": 206,
                        "skipped": 5,
                        "max_position_m": 0.24,
                        "max_rotation_deg": 14.0,
                        "jumps": [],
                        "rotation_outliers": [
                            {
                                "frame_a": "000185.jpg",
                                "frame_b": "000186.jpg",
                                "position_m": 0.08,
                                "rotation_deg": 14.0,
                                "inliers": 120,
                            }
                        ],
                    }
                },
            },
        )
    )
    assert v.decision == "publish"
    assert v.reasons == ()
    assert [w.code for w in v.warnings] == ["photo_rotation_outlier"]
    assert "000185.jpg" in v.warnings[0].message
    assert "000186.jpg" in v.warnings[0].message


def test_gate_visual_jump_error_warns_unchecked():
    v = gate.evaluate(
        summary(
            8,
            8,
            [200],
            run={
                "mapper": "arcore_posed",
                "posed": {
                    "visual_jump": {"error": "corrupt features.h5"},
                },
            },
        )
    )
    assert v.decision == "publish"
    assert v.reasons == ()
    assert [w.code for w in v.warnings] == ["visual_jump_unchecked"]
    assert "corrupt features.h5" in v.warnings[0].message
