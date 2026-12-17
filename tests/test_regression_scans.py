import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "spike"))
import regression_scans


def _verdict(decision: str, reasons: list[str], warnings: list[str] | None = None) -> dict:
    return {
        "decision": decision,
        "reasons": [{"code": c, "message": c} for c in reasons],
        "warnings": [{"code": c, "message": c} for c in (warnings or [])],
        "queries": 5,
        "accepted": 5,
    }


def test_compare_expectation_accepts_match_and_extra_codes():
    v = _verdict(
        "reject",
        ["visual_jump", "posed_inconsistent_block"],
        ["visual_gap_bridged_by_arcore", "photo_rotation_outlier"],
    )
    expected = {
        "keputusan": "reject",
        "alasan": ["visual_jump"],
        "peringatan": ["photo_rotation_outlier"],
    }
    assert regression_scans.compare_expectation(v, expected) == []


def test_compare_expectation_detects_decision_reason_and_warning_mismatch():
    v_wrong_decision = _verdict("publish", [], [])
    errs = regression_scans.compare_expectation(
        v_wrong_decision, {"keputusan": "reject", "alasan": ["visual_jump"]}
    )
    assert any("keputusan" in e for e in errs)
    assert any("visual_jump" in e for e in errs)

    v_missing_warn = _verdict("publish", [], [])
    errs_w = regression_scans.compare_expectation(
        v_missing_warn,
        {"keputusan": "publish", "alasan": [], "peringatan": ["photo_rotation_outlier"]},
    )
    assert any("photo_rotation_outlier" in e for e in errs_w)


def test_main_exits_2_when_env_or_data_missing(tmp_path, monkeypatch):
    monkeypatch.delenv("EUTOPOS_REGRESSION_DIR", raising=False)
    assert regression_scans.main([]) == 2

    monkeypatch.setenv("EUTOPOS_REGRESSION_DIR", str(tmp_path / "tidak-ada"))
    assert regression_scans.main([]) == 2

    # Folder ada tetapi tanpa harapan.json -> kode keluar 2.
    monkeypatch.setenv("EUTOPOS_REGRESSION_DIR", str(tmp_path))
    assert regression_scans.main([]) == 2


def test_main_exit_codes_0_and_1_with_stub_runner(tmp_path, monkeypatch):
    (tmp_path / "harapan.json").write_text(
        json.dumps(
            {
                "99": {
                    "keputusan": "reject",
                    "alasan": ["visual_jump"],
                }
            }
        ),
        encoding="utf-8",
    )
    (tmp_path / "99").mkdir()
    monkeypatch.setenv("EUTOPOS_REGRESSION_DIR", str(tmp_path))

    def fake_ok(job_dir: Path, out_dir: Path | None = None) -> dict:
        return {
            "job": job_dir.name,
            "verdict": _verdict("reject", ["visual_jump"]),
            "components": [100],
            "max_position_m": 1.8,
            "max_rotation_deg": 4.2,
            "seconds": 1.2,
        }

    def fake_mismatch(job_dir: Path, out_dir: Path | None = None) -> dict:
        return {
            "job": job_dir.name,
            "verdict": _verdict("publish", []),
            "components": [100],
            "max_position_m": 0.2,
            "max_rotation_deg": 1.0,
            "seconds": 1.1,
        }

    out_dir = tmp_path / "out"
    monkeypatch.setattr(regression_scans, "run_job", fake_ok)
    assert regression_scans.main(["--jobs", "99", "--out", str(out_dir)]) == 0
    assert (out_dir / "99.json").is_file()

    monkeypatch.setattr(regression_scans, "run_job", fake_mismatch)
    assert regression_scans.main(["--jobs", "99"]) == 1
