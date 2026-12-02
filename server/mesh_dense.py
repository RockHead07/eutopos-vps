"""CLI pembantu tahap undistort dan dense MVS lewat pycolmap (dijalankan oleh mesh_worker)."""

import argparse
import json
from pathlib import Path

import numpy as np


def _run_undistort(sfm: Path, images: Path, dense: Path, full: Path, export: Path) -> None:
    """Jalankan undistort untuk dense (640 px) dan tekstur penuh, lalu ekspor kamera dan SfM."""
    import pycolmap as pc

    for out_dir, max_size in ((dense, 640), (full, -1)):
        out_dir.mkdir(parents=True, exist_ok=True)
        pc.undistort_images(
            out_dir,
            sfm,
            images,
            num_patch_match_src_images=8,
            undistort_options=pc.UndistortCameraOptions(max_image_size=max_size),
            num_threads=4,
        )

    dense_rec = pc.Reconstruction(dense / "sparse")
    full_rec = pc.Reconstruction(full / "sparse")
    dense_names = {im.name for im in dense_rec.images.values() if im.has_pose}
    full_names = {im.name for im in full_rec.images.values() if im.has_pose}
    if not dense_names or dense_names != full_names:
        raise SystemExit(
            f"undistort registered image mismatch: dense={len(dense_names)}, full={len(full_names)}"
        )

    views = []
    for im in sorted((i for i in dense_rec.images.values() if i.has_pose), key=lambda i: i.name):
        cam = dense_rec.cameras[im.camera_id]
        views.append(
            {
                "name": im.name,
                "eye": np.asarray(im.projection_center(), dtype=float).tolist(),
                "R": np.asarray(im.cam_from_world().rotation.matrix(), dtype=float).tolist(),
                "K": np.asarray(cam.calibration_matrix(), dtype=float).tolist(),
                "width": int(cam.width),
                "height": int(cam.height),
            }
        )

    export.mkdir(parents=True, exist_ok=True)
    (export / "cameras.json").write_text(
        json.dumps({"pycolmap": pc.__version__, "views": views}), encoding="utf-8"
    )

    orig = pc.Reconstruction(sfm)
    centers = np.array(
        [im.projection_center() for im in orig.images.values() if im.has_pose], dtype=np.float64
    ).reshape(-1, 3)
    sparse = np.array([pt.xyz for pt in orig.points3D.values()], dtype=np.float64).reshape(-1, 3)
    np.save(export / "centers.npy", centers)
    np.save(export / "sparse.npy", sparse)


def _run_dense(workspace: Path, out: Path) -> None:
    """Jalankan PatchMatch stereo CUDA dan stereo fusion ke berkas PLY."""
    import pycolmap as pc

    if not pc.has_cuda:
        raise SystemExit("pycolmap CUDA is required for dense stereo reconstruction")
    pc.patch_match_stereo(
        workspace,
        options=pc.PatchMatchOptions(
            max_image_size=640,
            gpu_index="0",
            num_threads=4,
            num_samples=8,
            num_iterations=2,
            cache_size=4.0,
        ),
    )
    pc.stereo_fusion(
        output_path=out,
        workspace_path=workspace,
        input_type="geometric",
        options=pc.StereoFusionOptions(num_threads=4),
        output_type="ply",
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)

    u = sub.add_parser("undistort")
    u.add_argument("--sfm", type=Path, required=True)
    u.add_argument("--images", type=Path, required=True)
    u.add_argument("--dense", type=Path, required=True)
    u.add_argument("--full", type=Path, required=True)
    u.add_argument("--export", type=Path, required=True)

    d = sub.add_parser("dense")
    d.add_argument("--workspace", type=Path, required=True)
    d.add_argument("--out", type=Path, required=True)

    args = parser.parse_args()
    if args.cmd == "undistort":
        _run_undistort(args.sfm, args.images, args.dense, args.full, args.export)
    else:
        _run_dense(args.workspace, args.out)


if __name__ == "__main__":
    main()
