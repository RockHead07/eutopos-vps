"""Penyusun jalur kerja dan argv pekerja mesh. Tidak menjalankan alat atau mengakses filesystem."""

import sys
from pathlib import Path

OPENMVS_VERSION = "2.4.0"
_NICE = ["nice", "-n", "12"]
_OPENMVS_THREADS = ["--max-threads", "4"]


def work_dir(data: Path, map_job_id: int) -> Path:
    """Folder kerja mesh; map_job_id adalah id MapJob, bukan MeshJob."""
    return data / "jobs" / str(map_job_id) / "mesh"


def undistort_command(sfm: Path, images: Path, dense: Path, full: Path, export: Path) -> list[str]:
    """Argv CLI untuk undistort resolusi dense (640) dan penuh, serta ekspor metadata SfM."""
    return [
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


def dense_command(dense: Path, fused: Path) -> list[str]:
    """Argv CLI untuk PatchMatch stereo CUDA dan stereo fusion menjadi fused.ply."""
    return [
        sys.executable,
        "-m",
        "server.mesh_dense",
        "dense",
        "--workspace",
        str(dense),
        "--out",
        str(fused),
    ]


def interface_colmap_command(input_dir: Path, scene: Path, workdir: Path) -> list[str]:
    """Argv OpenMVS InterfaceCOLMAP dengan folder kerja eksplisit dan garis miring penutup -i."""
    in_arg = f"{str(input_dir).rstrip('/')}/"
    return [
        *_NICE,
        "InterfaceCOLMAP",
        "-w",
        str(workdir),
        "-i",
        in_arg,
        "-o",
        str(scene),
        *_OPENMVS_THREADS,
    ]


def reconstruct_command(scene: Path, out: Path, workdir: Path) -> list[str]:
    """Argv OpenMVS ReconstructMesh sesuai resep 12b (M1-5)."""
    return [
        *_NICE,
        "ReconstructMesh",
        "-w",
        str(workdir),
        "-i",
        str(scene),
        "-o",
        str(out),
        "--free-space-support",
        "1",
        "--remove-spurious",
        "5",
        *_OPENMVS_THREADS,
    ]


def texture_command(scene: Path, mesh: Path, out: Path, workdir: Path) -> list[str]:
    """Argv OpenMVS TextureMesh atas foto resolusi penuh sesuai resep 12b."""
    return [
        *_NICE,
        "TextureMesh",
        "-w",
        str(workdir),
        "-i",
        str(scene),
        "-m",
        str(mesh),
        "-o",
        str(out),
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
        *_OPENMVS_THREADS,
    ]
