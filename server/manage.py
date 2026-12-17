"""Kelola versi peta dan antrean bangun peta dari baris perintah (butuh DATABASE_URL).

Contoh (di dalam container):
    python -m server.manage register demo "Data contoh" /maps/demo --publish
    python -m server.manage list
    python -m server.manage publish 3
    python -m server.manage job floor10 "Lantai 10" --map /data/inbox/video1.mp4 \
        --query /data/inbox/video2.mp4
    python -m server.manage jobs
    python -m server.manage previews    # pratinjau untuk job lama, dari frame yang tersimpan
    python -m server.manage thumbs      # foto kecil frame scan untuk halaman area (job lama)
    python -m server.manage align --version 7 --align /data/eval/align.json \
        --navgraph /data/eval/navgraph.json   # di container worker (/maps bisa ditulis)
    python -m server.manage mesh import --version 7 /data/inbox/mesh.glb \
        # di container worker (/maps bisa ditulis)
    python -m server.manage building list
    python -m server.manage building add pens "Politeknik Elektronika"
Setelah menerbitkan versi baru, muat ulang layanan: docker compose restart api
"""

import argparse
import json
import os
import re
import secrets
import shutil
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from sqlmodel import Session, select

from server import (
    alignment,
    floorplan,
    frame_package,
    jobs,
    mapset,
    mesh_jobs,
    navgraph,
    navmesh,
    quick_align,
)
from server.db import (
    DEFAULT_ORG_SLUG,
    Alignment,
    Area,
    Building,
    MapJob,
    MapSet,
    MapVersion,
    MeshJob,
    Organization,
    engine_from_env,
    lock_area,
    publish,
    register,
)
from server.map_layout import missing_files
from server.pipeline import missing_inputs, run_dir
from server.worker import DATA, MAPS, backfill_previews, backfill_reports, backfill_thumbs


def _guard_map_set(session: Session, area_id: str, force: bool) -> None:
    """Jaga keanggotaan area selama CLI mengubah versi atau penyelarasan."""
    lock_area(session, area_id)
    entry = mapset.member_entry(session, area_id)
    if entry is None:
        return
    group = session.get(MapSet, entry.map_set_id)
    message = (
        f"Area {area_id} anggota MapSet {group.slug}. Perubahan ini dapat membuat pose menjadi "
        "basi. Gunakan editor MapSet atau --force untuk melanjutkan."
    )
    if not force:
        raise SystemExit(message)
    print(f"PERINGATAN: {message}")


def _warn_dashboard_alignment(version_id: int, dashboard_id: int) -> None:
    print(
        f"PERINGATAN: penyelarasan dari dashboard (id {dashboard_id}) sedang berlaku "
        f"untuk versi id {version_id} dan didahulukan; align.json ini hanya dipakai untuk "
        "versi tanpa penyelarasan dari dashboard. Ubah lewat halaman Kalibrasi."
    )


def _protect_survey(destination: Path, dashboard: Alignment | None) -> None:
    replace_hint = "gunakan --replace-survey untuk melanjutkan"
    if dashboard is not None and dashboard.params.get("method", "survey") == "survey":
        raise ValueError(f"penyelarasan survey dari dashboard sedang berlaku, {replace_hint}")
    if destination.exists():
        try:
            prior = json.loads(destination.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as exc:
            raise ValueError(f"metode align.json lama tidak dapat dibaca, {replace_hint}") from exc
        if not isinstance(prior, dict):
            raise ValueError(f"metode align.json lama tidak dapat dibaca, {replace_hint}")
        if prior.get("method", "survey") == "survey":
            raise ValueError(f"align.json versi ini berisi penyelarasan survey, {replace_hint}")


def _quick_align(args: argparse.Namespace, session: Session) -> None:
    version = session.get(MapVersion, args.version)
    if version is None:
        raise SystemExit(f"versi peta id {args.version} tidak ada")
    if args.install:
        _guard_map_set(session, version.area_id, args.force)
    map_dir = Path(version.path)
    run = run_dir(map_dir)
    destination = run / "align.json"
    try:
        if args.out is not None and (
            args.out.resolve() == destination.resolve()
            or (args.out.exists() and destination.exists() and args.out.samefile(destination))
        ):
            raise ValueError("jangan arahkan --out ke align.json versi ini, gunakan --install")

        centers, ups = quick_align.load_model(run / "sfm")
        if args.method == "arcore":
            result = quick_align.from_arcore(centers, quick_align.read_frames(args.frames))
            quality = (
                f"{result['matched_frames']} frame cocok, median residu "
                f"{result['residual_median_m']:.3f} m, maksimum {result['residual_max_m']:.3f} m"
            )
        else:
            pairs = [(a, b, float(distance)) for a, b, distance in args.pair]
            result = quick_align.from_known_distance(centers, ups, pairs)
            spread = result["gravity_spread_deg"]
            quality = f"{len(pairs)} pasangan, sebaran gravitasi {spread:.3f} derajat"
            if len(pairs) == 2:
                quality += f", selisih skala {result['scale_spread_percent']:.3f}%"

        dashboard = None
        if args.install:
            dashboard = session.exec(
                select(Alignment).where(
                    Alignment.map_version_id == version.id, Alignment.status == "applied"
                )
            ).first()
            if not args.replace_survey:
                _protect_survey(destination, dashboard)

        print(f"{result['method']}, skala {result['meter_from_model']['scale']:.6g}: {quality}")
        for warning in quick_align.warnings(result):
            print(f"PERINGATAN: {warning}")
        output = json.dumps(result, indent=2, allow_nan=False) + "\n"
        if args.out is not None:
            args.out.write_text(output, encoding="utf-8")
        if args.install:
            with TemporaryDirectory() as directory:
                source = Path(directory) / "align.json"
                source.write_text(output, encoding="utf-8")
                written, _ = alignment.install(
                    map_dir, run.name, navgraph.maps_root() / version.area_id, source, None
                )
            for path in written:
                print(f"dipasang: {path}")
            if dashboard is not None:
                _warn_dashboard_alignment(version.id, dashboard.id)
            if mesh_job := mesh_jobs.queue_mesh(session, version.id):
                print(f"mesh: {mesh_job.status} (job {mesh_job.id})")
    except (OSError, RuntimeError, ValueError) as exc:
        raise SystemExit(str(exc)) from exc


def _mesh_import(args: argparse.Namespace, session: Session) -> None:
    version = session.get(MapVersion, args.version)
    if version is None:
        raise SystemExit(f"versi peta id {args.version} tidak ada")
    # ponytail: pekerja mesh bisa mengklaim job di jeda antara pemeriksaan ini dan penulisan
    # berkas; batas ini diterima tanpa kunci tambahan.
    existing = session.exec(select(MeshJob).where(MeshJob.map_version_id == version.id)).first()
    if existing is not None and existing.status == "running":
        raise SystemExit(f"a mesh build is running for version {version.id}; wait for it to finish")
    try:
        data = args.path.read_bytes()
        align = alignment.version_alignment(session, version, navgraph.maps_root())
        if align is None:
            raise ValueError(f"versi peta id {version.id} belum diselaraskan")
        map_dir = Path(version.path)
        centers, _ = quick_align.load_model(run_dir(map_dir) / "sfm")
        cams_model = np.array(list(centers.values()), dtype=float).reshape(-1, 3)
        cams_g = floorplan.to_building(cams_model, align["meter_from_model"])
        result = navmesh.place_mesh(data, map_dir, cams_g)
        mesh_jobs.record_import(session, version.id, align, result["sha256"])
        print(f"mesh: {navmesh.mesh_path(map_dir)}")
        print(f"sha256: {result['sha256']}")
        print(f"coverage: {result['coverage']:.3f} ({result['cameras']} kamera)")
    except (OSError, RuntimeError, ValueError) as exc:
        raise SystemExit(str(exc)) from exc


_REBUILD_JPG = re.compile(r"[0-9]{6}\.jpg")


def _pack_frame_zip(
    zip_path: Path, photos: list[Path], metadata_files: list[tuple[str, Path]]
) -> None:
    """Bungkus foto dan metadata ke ZIP berformat paket foto aplikasi Capture."""
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED) as archive:
        for photo in photos:
            archive.write(photo, arcname=f"images/{photo.name}")
        for arcname, source in metadata_files:
            archive.write(source, arcname=arcname)


def _rebuild(args: argparse.Namespace, session: Session) -> None:
    old_job = session.get(MapJob, args.job_id)
    if old_job is None:
        raise SystemExit(f"pekerjaan id {args.job_id} tidak ditemukan")
    if old_job.status not in ("done", "failed"):
        raise SystemExit(
            f"pekerjaan {old_job.id} berstatus {old_job.status}; "
            "hanya pekerjaan selesai atau gagal yang bisa dibangun ulang"
        )

    dataset_dir = DATA / "jobs" / str(old_job.id) / "dataset"
    mapping_dir = dataset_dir / "mapping"
    query_dir = dataset_dir / "query"
    capture_dir = MAPS / old_job.area_id / f"job-{old_job.id}" / "capture"
    frames_path = capture_dir / "frames.jsonl"

    mapping_photos = (
        sorted(p for p in mapping_dir.iterdir() if p.is_file() and _REBUILD_JPG.fullmatch(p.name))
        if mapping_dir.is_dir()
        else []
    )
    if not mapping_photos:
        raise SystemExit(f"foto peta tidak ditemukan di {mapping_dir}")
    if not frames_path.is_file():
        raise SystemExit(f"frames.jsonl tidak ditemukan di {frames_path}")

    query_photos = (
        sorted(p for p in query_dir.iterdir() if p.is_file() and _REBUILD_JPG.fullmatch(p.name))
        if query_dir.is_dir()
        else []
    )

    area = session.get(Area, old_job.area_id)
    area_name = args.name or (area.name if area is not None else old_job.area_id)
    building_id = area.building_id if area is not None else None

    pkg_dir = DATA / "rebuilds" / f"from-{old_job.id}-{secrets.token_hex(4)}"
    pkg_dir.mkdir(parents=True, exist_ok=False)
    try:
        metadata_files = [
            (name, capture_dir / name)
            for name in sorted(frame_package.METADATA)
            if (capture_dir / name).is_file()
        ]
        peta_zip = pkg_dir / "peta.zip"
        _pack_frame_zip(peta_zip, mapping_photos, metadata_files)
        videos: list[dict] = [
            {
                "path": str(peta_zip.resolve()),
                "role": "peta",
                "kind": "frames",
                "name": f"rebuild-job-{old_job.id}-peta.zip",
            }
        ]
        if query_photos:
            uji_zip = pkg_dir / "uji.zip"
            _pack_frame_zip(uji_zip, query_photos, [])
            videos.append(
                {
                    "path": str(uji_zip.resolve()),
                    "role": "uji",
                    "kind": "frames",
                    "name": f"rebuild-job-{old_job.id}-uji.zip",
                }
            )
        new_job = jobs.create_job(
            session,
            old_job.area_id,
            area_name,
            "cli",
            videos,
            status="queued",
            building_id=building_id,
        )
    except Exception as exc:
        shutil.rmtree(pkg_dir, ignore_errors=True)
        raise SystemExit(str(exc)) from exc

    print(
        f"pekerjaan {new_job.id} diantrekan untuk {new_job.area_id} "
        f"(bangun ulang dari pekerjaan {old_job.id}: "
        f"{len(mapping_photos)} foto peta, {len(query_photos)} foto uji)"
    )


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("register", help="tambah versi kandidat untuk sebuah area")
    r.add_argument("area_id")
    r.add_argument("name")
    r.add_argument("path", help="folder peta di dalam container, misalnya /maps/demo")
    r.add_argument("--publish", action="store_true", help="langsung jadikan versi aktif")
    r.add_argument("--building", default="hcm", help="slug gedung untuk area baru (bawaan hcm)")
    p = sub.add_parser("publish", help="jadikan sebuah versi aktif")
    p.add_argument("version_id", type=int)
    sub.add_parser("list", help="tampilkan semua versi peta")
    j = sub.add_parser("job", help="antrekan pembangunan peta dari video atau folder frame")
    j.add_argument("area_id")
    j.add_argument("name")
    j.add_argument("--map", nargs="+", required=True, help="video atau folder frame untuk peta")
    j.add_argument("--query", nargs="*", default=[], help="video atau folder frame untuk uji")
    j.add_argument("--by", default="cli", help="dicatat sebagai pembuat pekerjaan")
    j.add_argument("--building", default="hcm", help="slug gedung untuk area baru (bawaan hcm)")
    sub.add_parser("jobs", help="tampilkan antrean pekerjaan")
    rb = sub.add_parser(
        "rebuild", help="bangun ulang peta dari foto dan frames.jsonl pekerjaan lama"
    )
    rb.add_argument("job_id", type=int, help="id pekerjaan lama yang sudah selesai atau gagal")
    rb.add_argument("--name", default=None, help="nama tampilan area (bawaan nama area lama)")
    sub.add_parser(
        "previews", help="buat pratinjau job selesai yang belum punya, dari frame tersimpan"
    )
    sub.add_parser("thumbs", help="buat foto kecil frame scan untuk job selesai yang belum punya")
    rep = sub.add_parser("report", help="isi ulang kartu laporan scan untuk job selesai")
    rep.add_argument("--job", type=int, default=None, help="hanya satu id job tertentu")
    rep.add_argument("--force", action="store_true", help="hitung ulang walau versi laporan sama")
    al = sub.add_parser(
        "align", help="pasang align.json (versi peta) dan/atau navgraph.json (area) terukur"
    )
    al.add_argument("--version", type=int, required=True, help="id versi peta (lihat 'list')")
    al.add_argument("--align", type=Path, help="align.json dari spike/eval_meter.py")
    al.add_argument("--navgraph", type=Path, help="navgraph.json untuk area versi itu")
    qa = sub.add_parser("quick-align", help="hitung penyelarasan dari pose atau jarak antar-frame")
    qa.add_argument("--version", type=int, required=True, help="id versi peta (lihat 'list')")
    qa.add_argument("--method", required=True, choices=("arcore", "distance"))
    qa.add_argument("--frames", type=Path, help="frames.jsonl untuk metode arcore")
    qa.add_argument("--pair", nargs=3, action="append", metavar=("FRAME_A", "FRAME_B", "METER"))
    qa.add_argument("--out", type=Path, help="ekspor hasil JSON")
    qa.add_argument("--install", action="store_true", help="pasang align.json untuk versi ini")
    qa.add_argument("--replace-survey", action="store_true", help="izinkan install saat ada survey")
    for command in (r, p, al, qa):
        command.add_argument("--force", action="store_true", help="izinkan perubahan area MapSet")
    b = sub.add_parser("building", help="kelola gedung")
    b_sub = b.add_subparsers(dest="building_cmd", required=True)
    b_sub.add_parser("list", help="tampilkan daftar gedung")
    b_add = b_sub.add_parser("add", help="tambah gedung baru (organisasi bawaan)")
    b_add.add_argument("slug", help="slug unik gedung")
    b_add.add_argument("name", help="nama gedung")
    m = sub.add_parser("mesh", help="kelola berkas mesh 3D per versi peta")
    m_sub = m.add_subparsers(dest="mesh_cmd", required=True)
    m_imp = m_sub.add_parser("import", help="impor berkas GLB ke folder versi peta")
    m_imp.add_argument("--version", type=int, required=True, help="id versi peta (lihat 'list')")
    m_imp.add_argument("path", type=Path, help="berkas GLB sumber")
    a = ap.parse_args()
    if a.cmd == "quick-align":
        if a.method == "arcore" and (a.frames is None or a.pair):
            qa.error("metode arcore membutuhkan --frames saja")
        if a.method == "distance" and (a.frames is not None or not 1 <= len(a.pair or []) <= 2):
            qa.error("metode distance membutuhkan satu atau dua --pair FRAME_A FRAME_B METER")

    with Session(engine_from_env()) as s:
        if a.cmd == "building":
            if a.building_cmd == "list":
                buildings = list(s.exec(select(Building).order_by(Building.name)))
                stmt_areas = select(Area.id, Area.building_id)
                counts: dict[int, int] = {}
                for _, bld_id in s.exec(stmt_areas):
                    counts[bld_id] = counts.get(bld_id, 0) + 1
                for bld in buildings:
                    print(f"{bld.slug}  {bld.name}  {counts.get(bld.id, 0)}")
            elif a.building_cmd == "add":
                default_org = s.exec(
                    select(Organization).where(Organization.slug == DEFAULT_ORG_SLUG)
                ).first()
                if default_org is None:
                    raise SystemExit("default organization not found")
                existing = s.exec(
                    select(Building).where(
                        Building.org_id == default_org.id, Building.slug == a.slug
                    )
                ).first()
                if existing is not None:
                    raise SystemExit(f"building {a.slug} already exists")
                bld = Building(org_id=default_org.id, slug=a.slug, name=a.name)
                s.add(bld)
                s.commit()
                print(f"gedung {bld.slug} ({bld.name}) ditambahkan")
        elif a.cmd == "register":
            bld = s.exec(select(Building).where(Building.slug == a.building)).first()
            if bld is None:
                raise SystemExit(f"building {a.building} not found")
            if a.publish and not a.force:
                _guard_map_set(s, a.area_id, a.force)
            # Setelan sama dengan layanan (server/app.py): diperiksa persis berkas yang dimuat.
            missing = missing_files(
                Path(a.path),
                int(os.environ.get("EUTOPOS_MAX_KP", 1024)),
                int(os.environ.get("EUTOPOS_RESIZE", 1024)),
                int(os.environ.get("EUTOPOS_GLOBAL_RESIZE", 512)),
            )
            if missing:
                raise SystemExit(
                    "peta tidak lengkap, tidak didaftarkan. Berkas yang tidak ada:\n  "
                    + "\n  ".join(map(str, missing))
                )
            try:
                v = register(s, a.area_id, a.name, a.path, building_id=bld.id)
            except ValueError as e:
                raise SystemExit(str(e)) from e
            if a.publish:
                # register sudah commit. Periksa lagi karena area bisa bergabung setelahnya.
                _guard_map_set(s, v.area_id, a.force)
                v = publish(s, v.id)
            print(f"{v.area_id} v{v.version} (id {v.id}): {v.status}, {v.path}")
        elif a.cmd == "publish":
            target = s.get(MapVersion, a.version_id)
            if target is not None:
                _guard_map_set(s, target.area_id, a.force)
            v = publish(s, a.version_id)
            print(f"{v.area_id} v{v.version} (id {v.id}) sekarang aktif")
        elif a.cmd == "job":
            bld = s.exec(select(Building).where(Building.slug == a.building)).first()
            if bld is None:
                raise SystemExit(f"building {a.building} not found")
            # Disimpan absolut: pekerja berjalan dari folder kerja lain.
            videos = [{"path": str(Path(p).resolve()), "role": "peta"} for p in a.map]
            videos += [{"path": str(Path(p).resolve()), "role": "uji"} for p in a.query]
            if missing := missing_inputs(videos):
                raise SystemExit(f"berkas tidak ditemukan: {', '.join(missing)}")
            try:
                job = jobs.create_job(
                    s, a.area_id, a.name, a.by, videos, status="queued", building_id=bld.id
                )
            except ValueError as e:
                raise SystemExit(str(e)) from e
            print(f"pekerjaan {job.id} diantrekan untuk {job.area_id}")
        elif a.cmd == "jobs":
            for job in s.exec(select(MapJob).order_by(MapJob.id.desc())):
                when = f"{job.created_at:%Y-%m-%d %H:%M}"
                version = f"  versi id {job.map_version_id}" if job.map_version_id else ""
                stage = job.stage or "-"
                print(f"{job.id:4d}  {job.area_id}  {job.status:9}  {stage:8}  {when}{version}")
        elif a.cmd == "rebuild":
            _rebuild(a, s)
        elif a.cmd == "previews":
            made, skipped = backfill_previews(s, DATA, MAPS)
            print(f"{made} pratinjau dibuat, {skipped} dilewati (frame tidak ditemukan)")
        elif a.cmd == "thumbs":
            made, skipped = backfill_thumbs(s, DATA, MAPS)
            print(f"foto kecil dibuat untuk {made} job, {skipped} dilewati (frame tidak ditemukan)")
        elif a.cmd == "report":
            made, skipped = backfill_reports(s, MAPS, job_id=a.job, force=a.force)
            print(f"{made} laporan dibuat, {skipped} dilewati")
        elif a.cmd == "quick-align":
            _quick_align(a, s)
        elif a.cmd == "mesh":
            if a.mesh_cmd == "import":
                _mesh_import(a, s)
        elif a.cmd == "align":
            v = s.get(MapVersion, a.version)
            if v is None:
                raise SystemExit(f"versi peta id {a.version} tidak ada")
            if a.align is not None:
                _guard_map_set(s, v.area_id, a.force)
            run_name = (
                f"kp{int(os.environ.get('EUTOPOS_MAX_KP', 1024))}"
                f"-r{int(os.environ.get('EUTOPOS_RESIZE', 1024))}"
            )
            try:
                written, warnings = alignment.install(
                    Path(v.path), run_name, navgraph.maps_root() / v.area_id, a.align, a.navgraph
                )
            except ValueError as e:
                raise SystemExit(f"tidak ada yang dipasang: {e}") from e
            for w in warnings:
                print(f"PERINGATAN: {w}")
            for p in written:
                print(f"dipasang: {p}")
            dashboard = (
                a.align
                and s.exec(
                    select(Alignment.id).where(
                        Alignment.map_version_id == v.id, Alignment.status == "applied"
                    )
                ).first()
            )
            if dashboard:
                _warn_dashboard_alignment(v.id, dashboard)
            elif a.align and v.status == "published":
                print(
                    f"Versi id {v.id} sedang aktif: layanan memakai align.json baru pada "
                    "permintaan berikutnya, tanpa restart (cek /health aligned)."
                )
            elif a.align:
                print(
                    f"align.json ikut dimuat saat versi id {v.id} diterbitkan (dashboard atau "
                    "'manage publish')."
                )
            if a.align:
                if mesh_job := mesh_jobs.queue_mesh(s, v.id):
                    print(f"mesh: {mesh_job.status} (job {mesh_job.id})")
        else:
            for v in s.exec(select(MapVersion).order_by(MapVersion.area_id, MapVersion.version)):
                print(f"id {v.id}  {v.area_id} v{v.version}  {v.status:9}  {v.path}")


if __name__ == "__main__":
    main()
