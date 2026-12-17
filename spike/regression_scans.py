"""Uji regresi rekonstruksi berpose dua tahap dan gerbang terhadap pemindaian nyata.

Membaca folder data dari variabel lingkungan ``EUTOPOS_REGRESSION_DIR``. Data pemindaian
tidak pernah ditulis atau diubah; keluaran disimpan ke ``--out`` (opsional).
Kode keluar: 0 semua sesuai harapan, 1 ada yang berbeda, 2 data tidak tersedia.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
SPIKE_DIR = Path(__file__).resolve().parent
for _p in (str(ROOT), str(SPIKE_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)


def compare_expectation(verdict: dict, expected: dict) -> list[str]:
    """Bandingkan keluaran gate.as_dict dengan satu entri harapan.json.

    ``keputusan`` harus sama persis. ``alasan`` dan ``peringatan`` adalah daftar kode
    yang wajib muncul; kode lain tetap boleh ada.
    """
    mismatches: list[str] = []
    exp_decision = expected.get("keputusan")
    got_decision = verdict.get("decision")
    if got_decision != exp_decision:
        mismatches.append(f"keputusan={got_decision!r} (harapan {exp_decision!r})")

    got_reasons = {
        r.get("code")
        for r in (verdict.get("reasons") or [])
        if isinstance(r, dict) and r.get("code")
    }
    for code in expected.get("alasan") or []:
        if code not in got_reasons:
            mismatches.append(f"alasan wajib tidak muncul: {code}")

    got_warnings = {
        w.get("code")
        for w in (verdict.get("warnings") or [])
        if isinstance(w, dict) and w.get("code")
    }
    for code in expected.get("peringatan") or []:
        if code not in got_warnings:
            mismatches.append(f"peringatan wajib tidak muncul: {code}")

    return mismatches


def _load_frames(frames_path: Path) -> dict[str, dict]:
    import posed_sfm

    by_base: dict[str, dict] = {}
    with frames_path.open("rb") as source:
        for num, raw in enumerate(source, 1):
            if not raw.strip():
                continue
            entry = json.loads(raw.decode("utf-8-sig" if num == 1 else "utf-8"))
            by_base[posed_sfm._basename(str(entry["file"]))] = entry
    return by_base


def run_job(job_dir: Path, out_dir: Path | None = None) -> dict:
    """Jalankan rekonstruksi dua tahap, pemeriksa lompatan, dan gerbang pada satu pekerjaan."""
    import loop_check
    import posed_sfm
    import pycolmap
    import visual_jump

    from server import gate

    frames_path = job_dir / "capture" / "frames.jsonl"
    pairs_path = job_dir / "pairs-sfm.txt"
    kp_dir = job_dir / "kp1024-r1024"
    features_path = kp_dir / "features.h5"
    matches_path = kp_dir / "matches.h5"
    inspect_path = job_dir / "inspect.json"
    summary_path = (
        kp_dir / "summary.json" if (kp_dir / "summary.json").is_file() else job_dir / "summary.json"
    )
    global_path = job_dir / "global-r512.h5"

    by_base = _load_frames(frames_path)
    refs = sorted(
        {
            tok
            for line in pairs_path.read_text(encoding="utf-8").splitlines()
            for tok in line.split()
        }
    )
    matched = {ref: by_base[posed_sfm._basename(ref)] for ref in refs}
    poses = {
        ref: posed_sfm.arcore_cam_from_world(f["position"], f["rotation_xyzw"])
        for ref, f in matched.items()
    }
    segments = {
        ref: f["segment"]
        for ref, f in matched.items()
        if f.get("segment") is not None and not isinstance(f.get("segment"), bool)
    } or None

    k = matched[refs[0]]["K"]
    focal = 0.5 * (float(k["fx"]) + float(k["fy"]))
    camera = pycolmap.Camera(
        model="SIMPLE_RADIAL",
        width=int(k["width"]),
        height=int(k["height"]),
        params=[focal, float(k["cx"]), float(k["cy"]), 0.0],
        camera_id=1,
    )

    t0 = time.perf_counter()
    with TemporaryDirectory() as tmp_dir:
        model, recon_stats = posed_sfm.reconstruct_posed(
            Path(tmp_dir) / "sfm",
            job_dir,
            pairs_path,
            features_path,
            matches_path,
            refs,
            poses,
            camera,
            segments=segments,
        )
        try:
            vj = visual_jump.check(model, features_path, matches_path, refs, segments=segments)
        except Exception as exc:
            vj = {"error": str(exc)}
    elapsed = round(time.perf_counter() - t0, 2)

    orig_summary = (
        json.loads(summary_path.read_text(encoding="utf-8")) if summary_path.is_file() else {}
    )
    if global_path.is_file():
        lc = loop_check.check(matched, global_path, features_path, matches_path)
    else:
        lc = (orig_summary.get("posed") or {}).get("loop_check")

    arcore_j = posed_sfm.arcore_jumps([matched[ref] for ref in refs])
    posed_summary = {
        **recon_stats,
        "arcore_jumps": arcore_j,
        "visual_jump": vj,
    }
    if lc is not None:
        posed_summary["loop_check"] = lc

    inspect_data = json.loads(inspect_path.read_text(encoding="utf-8"))
    gate_input = {
        "inspect": inspect_data,
        "run": {"mapper": "arcore_posed", "posed": posed_summary},
    }
    verdict = gate.as_dict(gate.evaluate(gate_input))

    components = [c["frames"] for c in recon_stats.get("covisibility", {}).get("components", [])]
    return {
        "job": job_dir.name,
        "verdict": verdict,
        "components": components,
        "boundaries": recon_stats.get("covisibility", {}).get("boundaries", []),
        "max_position_m": vj.get("max_position_m", 0.0),
        "max_rotation_deg": vj.get("max_rotation_deg", 0.0),
        "visual_jump": vj,
        "stages": recon_stats.get("stages"),
        "points3D": recon_stats.get("points3D"),
        "weak_frames_count": recon_stats.get("weak_frames_count"),
        "mean_reprojection_error_px": recon_stats.get("mean_reprojection_error_px"),
        "seconds": elapsed,
    }


def _format_row(item: dict, mismatches: list[str]) -> str:
    verdict = item["verdict"]
    reasons = ",".join(r["code"] for r in verdict.get("reasons", [])) or "-"
    warnings = ",".join(w["code"] for w in verdict.get("warnings", [])) or "-"
    comps = str(item.get("components", []))
    status = "OK" if not mismatches else "BEDA: " + "; ".join(mismatches)
    return (
        f"{item['job']:>4s} | {verdict['decision']:<7s} | {reasons:<26s} | "
        f"{warnings:<28s} | {comps:<12s} | {item['max_position_m']:>6.2f} m | "
        f"{item['max_rotation_deg']:>5.1f} deg | {item['seconds']:>6.1f}s | {status}"
    )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Regresi rekonstruksi dua tahap pada pemindaian nyata")
    ap.add_argument("--jobs", default=None, help="daftar id pekerjaan dipisah koma, mis. 43,42")
    ap.add_argument("--out", type=Path, default=None, help="folder simpan keluaran mentah JSON")
    args = ap.parse_args(argv)

    env_dir = os.environ.get("EUTOPOS_REGRESSION_DIR", "").strip()
    if not env_dir:
        print("EUTOPOS_REGRESSION_DIR belum disetel.", file=sys.stderr)
        return 2
    reg_dir = Path(env_dir)
    harapan_path = reg_dir / "harapan.json"
    if not reg_dir.is_dir() or not harapan_path.is_file():
        print(f"Data regresi atau harapan.json tidak ditemukan di {reg_dir}", file=sys.stderr)
        return 2

    harapan = json.loads(harapan_path.read_text(encoding="utf-8"))
    if args.jobs:
        job_ids = [j.strip() for j in args.jobs.split(",") if j.strip()]
    else:
        job_ids = list(harapan.keys())

    for jid in job_ids:
        if jid not in harapan or not (reg_dir / jid).is_dir():
            print(f"Pekerjaan {jid!r} tidak ditemukan di {reg_dir} / harapan.json", file=sys.stderr)
            return 2

    if args.out is not None:
        args.out.mkdir(parents=True, exist_ok=True)

    header = (
        f"{'Job':>4s} | {'Keput.':<7s} | {'Alasan':<26s} | {'Peringatan':<28s} | "
        f"{'Komponen':<12s} | {'Maks Pos':>8s} | {'Maks Put':>9s} | {'Waktu':>7s} | Status"
    )
    print(header, flush=True)
    print("-" * len(header), flush=True)

    all_ok = True
    summary_rows: list[dict] = []
    for jid in job_ids:
        item = run_job(reg_dir / jid, args.out)
        mismatches = compare_expectation(item["verdict"], harapan[jid])
        if mismatches:
            all_ok = False
        row_out = {**item, "expected": harapan[jid], "mismatches": mismatches}
        summary_rows.append(row_out)
        if args.out is not None:
            (args.out / f"{jid}.json").write_text(
                json.dumps(row_out, indent=2) + "\n", encoding="utf-8"
            )
        print(_format_row(item, mismatches), flush=True)

    if args.out is not None:
        (args.out / "ringkasan.json").write_text(
            json.dumps(summary_rows, indent=2) + "\n", encoding="utf-8"
        )

    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
