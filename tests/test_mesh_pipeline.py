"""Uji penyusun perintah pekerja mesh (fungsi murni tanpa menjalankan alat eksternal)."""

import sys
from pathlib import Path

from server import mesh_pipeline


def test_commands_match_recipe():
    data = Path("/data")
    assert mesh_pipeline.work_dir(data, 7) == data / "jobs" / "7" / "mesh"
    assert mesh_pipeline.OPENMVS_VERSION == "2.4.0"

    sfm = Path("/maps/floor10/job-7/kp1024-r1024/sfm")
    images = Path("/data/jobs/7/dataset")
    dense = Path("/data/jobs/7/mesh/dense")
    full = Path("/data/jobs/7/mesh/full")
    export = Path("/data/jobs/7/mesh")
    assert mesh_pipeline.undistort_command(sfm, images, dense, full, export) == [
        sys.executable,
        "-m",
        "server.mesh_dense",
        "undistort",
        "--sfm",
        str(sfm),
        "--images",
        str(images),
        "--dense",
        str(dense),
        "--full",
        str(full),
        "--export",
        str(export),
    ]

    fused = Path("/data/jobs/7/mesh/fused.ply")
    assert mesh_pipeline.dense_command(dense, fused) == [
        sys.executable,
        "-m",
        "server.mesh_dense",
        "dense",
        "--workspace",
        str(dense),
        "--out",
        str(fused),
    ]

    mvs_dense = Path("/data/jobs/7/mesh/mvs-dense")
    inp = mvs_dense / "input"
    scene = mvs_dense / "scene.mvs"
    assert mesh_pipeline.interface_colmap_command(inp, scene, mvs_dense) == [
        "nice",
        "-n",
        "12",
        "InterfaceCOLMAP",
        "-w",
        str(mvs_dense),
        "-i",
        f"{inp}/",
        "-o",
        str(scene),
        "--max-threads",
        "4",
    ]

    raw_ply = mvs_dense / "raw.ply"
    assert mesh_pipeline.reconstruct_command(scene, raw_ply, mvs_dense) == [
        "nice",
        "-n",
        "12",
        "ReconstructMesh",
        "-w",
        str(mvs_dense),
        "-i",
        str(scene),
        "-o",
        str(raw_ply),
        "--free-space-support",
        "1",
        "--remove-spurious",
        "5",
        "--max-threads",
        "4",
    ]

    mvs_full = Path("/data/jobs/7/mesh/mvs-full")
    full_scene = mvs_full / "scene.mvs"
    ext_mesh = Path("/data/jobs/7/mesh/external-mesh.ply")
    textured = mvs_full / "textured.glb"
    assert mesh_pipeline.texture_command(full_scene, ext_mesh, textured, mvs_full) == [
        "nice",
        "-n",
        "12",
        "TextureMesh",
        "-w",
        str(mvs_full),
        "-i",
        str(full_scene),
        "-m",
        str(ext_mesh),
        "-o",
        str(textured),
        "--decimate",
        "1",
        "--close-holes",
        "0",
        "--resolution-level",
        "0",
        "--global-seam-leveling",
        "0",
        "--local-seam-leveling",
        "0",
        "--max-texture-size",
        "4096",
        "--export-type",
        "glb",
        "--max-threads",
        "4",
    ]
