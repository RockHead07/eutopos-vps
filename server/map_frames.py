"""Frame dan fitur tersimpan untuk registrasi antarpeta."""

import os
from dataclasses import dataclass
from pathlib import Path

import h5py
import numpy as np
import pycolmap

from server import sim3
from server.map_layout import missing_files
from server.mapset_math import heading_deg
from server.pipeline import GLOBAL_RESIZE, MAX_KP, RESIZE


@dataclass(frozen=True)
class MapFrame:
    name: str
    center_g: np.ndarray
    rotation_g: np.ndarray
    heading_deg: float | None
    global_desc: np.ndarray
    keypoints: np.ndarray
    descriptors: np.ndarray
    image_size: np.ndarray
    camera: pycolmap.Camera


def frame_params_from_env() -> dict:
    return {
        "max_kp": int(os.environ.get("EUTOPOS_MAX_KP", MAX_KP)),
        "resize": int(os.environ.get("EUTOPOS_RESIZE", RESIZE)),
        "global_resize": int(os.environ.get("EUTOPOS_GLOBAL_RESIZE", GLOBAL_RESIZE)),
    }


def read_map_frames(
    map_dir: Path, align: dict, *, max_kp: int, resize: int, global_resize: int
) -> list[MapFrame]:
    if missing := missing_files(map_dir, max_kp, resize, global_resize):
        raise FileNotFoundError(f"map is incomplete in {map_dir}: {[p.name for p in missing]}")
    run_dir = map_dir / f"kp{max_kp}-r{resize}"
    camera_file = run_dir / "sfm" / "cameras.bin"
    if not camera_file.is_file():
        raise FileNotFoundError(camera_file)
    model = pycolmap.Reconstruction(run_dir / "sfm")
    # Kamera hasil pinjam dari rekonstruksi tidak hidup setelah fungsi selesai.
    cameras = {i: pycolmap.Camera(camera.todict()) for i, camera in model.cameras.items()}
    transform = sim3.from_align(align["meter_from_model"])
    frames = []
    with (
        h5py.File(run_dir / "features.h5", "r") as features,
        h5py.File(map_dir / f"global-r{global_resize}.h5", "r") as globals_,
    ):
        for image_id in sorted(model.reg_image_ids()):
            image = model.images[image_id]
            world_from_cam = image.cam_from_world().inverse()
            center = (transform * world_from_cam.translation[None])[0]
            rotation = (transform.rotation * world_from_cam.rotation).matrix()
            group = features[image.name]
            frames.append(
                MapFrame(
                    image.name,
                    center,
                    rotation,
                    heading_deg(rotation),
                    globals_[image.name]["global_descriptor"][()],
                    group["keypoints"][()],
                    group["descriptors"][()],
                    group["image_size"][()],
                    cameras[image.camera_id],
                )
            )
    return frames
