"""Penyusun jalur kerja mesh per pekerjaan bangun peta."""

from pathlib import Path


def work_dir(data: Path, map_job_id: int) -> Path:
    """Folder kerja mesh; map_job_id adalah id MapJob, bukan MeshJob."""
    return data / "jobs" / str(map_job_id) / "mesh"
