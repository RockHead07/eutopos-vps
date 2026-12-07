import os
from pathlib import Path

import h5py
import numpy as np
import pycolmap
import pytest
import torch

from server import active_map
from server.localizer import Localizer, Result
from server.map_frames import MapFrame, frame_params_from_env, read_map_frames


def test_read_map_frames_places_frames_in_building_frame(tmp_path):
    model = pycolmap.Reconstruction()
    camera = pycolmap.Camera.create_from_model_name(1, "SIMPLE_PINHOLE", 40, 64, 48)
    model.add_camera_with_trivial_rig(camera)
    view = pycolmap.Rotation3d([0, np.pi / 2, 0])
    run = tmp_path / "kp1024-r1024"
    (run / "sfm").mkdir(parents=True)
    with (
        h5py.File(run / "features.h5", "w") as local,
        h5py.File(tmp_path / "global-r512.h5", "w") as global_features,
    ):
        for i in range(1, 4):
            name = f"image-{i}.jpg"
            image = pycolmap.Image(name=name, camera_id=1, image_id=i)
            pose = pycolmap.Rigid3d(view, [0.0, 0.0, float(i)]).inverse()
            model.add_image_with_trivial_frame(image, pose)
            group = local.create_group(name)
            group["keypoints"] = np.ones((2, 2), dtype=np.float32)
            group["descriptors"] = np.full((4, 2), i, dtype=np.float32)
            group["image_size"] = [64, 48]
            global_features.create_group(name)["global_descriptor"] = [1.0, 0.0]
    model.write(run / "sfm")
    quarter = np.sqrt(0.5)
    align = {
        "meter_from_model": {
            "scale": 2.0,
            "rotation_xyzw": [0, 0, quarter, quarter],
            "translation": [3, 4, 5],
        }
    }
    frames = read_map_frames(tmp_path, align, max_kp=1024, resize=1024, global_resize=512)
    assert len(frames) == 3
    for frame in frames:
        i = int(frame.name.split("-")[1].split(".")[0])
        np.testing.assert_allclose(frame.center_g, [3, 4, 5 + 2 * i], atol=1e-9)
        assert frame.heading_deg == pytest.approx(90.0)
        assert frame.camera.width == 64
        assert frame.keypoints.shape == (2, 2)
        assert frame.descriptors.shape == (4, 2)


def test_read_map_frames_missing_files_raises(tmp_path):
    with pytest.raises(FileNotFoundError, match=r"images\.bin"):
        read_map_frames(tmp_path, {}, max_kp=1024, resize=1024, global_resize=512)


def test_localize_features_passes_same_shapes_as_localize(monkeypatch):
    loc = Localizer.__new__(Localizer)
    loc.dev = torch.device("cpu")
    loc.resize = loc.global_resize = 64
    desc = np.array([0.3, 0.7], dtype=np.float32)
    kp = np.array([[10.0, 20.0], [20.0, 30.0]], dtype=np.float32)
    local = np.ones((4, 2), dtype=np.float32)
    loc.megaloc = lambda _: {"global_descriptor": torch.tensor(desc[None])}
    loc.aliked = lambda _: {"keypoints": [torch.tensor(kp)], "descriptors": [torch.tensor(local)]}
    camera = pycolmap.Camera.create_from_model_name(1, "SIMPLE_PINHOLE", 40, 64, 48)
    frame = MapFrame(
        "test.jpg",
        np.zeros(3),
        np.eye(3),
        None,
        desc,
        kp,
        local,
        np.array([64, 48], dtype=np.int32),
        camera,
    )
    calls = []
    result = Result(False, 0, 0, None, None)

    def capture(*args, **kwargs):
        calls.append(args)
        assert kwargs.get("prior_xy") is None
        return result

    monkeypatch.setattr(loc, "_localize_from_features", capture)
    assert loc.localize(np.zeros((48, 64, 3), dtype=np.float32), camera) is result
    assert loc.localize_features(frame) is result
    for extracted, stored in zip(calls[0][:4], calls[1][:4], strict=True):
        assert stored.shape == extracted.shape
        assert stored.dtype == extracted.dtype
        np.testing.assert_array_equal(stored, extracted)
    assert calls[1][4] is camera


def test_global_scores_returns_best_score_per_query():
    loc = Localizer.__new__(Localizer)
    loc.db_global = np.array([[1.0, 0], [0, 1.0]], dtype=np.float32)
    np.testing.assert_allclose(loc.global_scores(np.array([[0.5, 0.1], [0.5, 1.0]])), [0.5, 1.0])


@pytest.mark.skipif(not os.environ.get("EUTOPOS_MAP_DIR"), reason="EUTOPOS_MAP_DIR kosong")
def test_localize_features_self_localizes_on_real_map():
    map_dir = Path(os.environ["EUTOPOS_MAP_DIR"])
    loc = active_map.load_localizer(map_dir)
    assert loc.align is not None
    frames = read_map_frames(map_dir, loc.align, **frame_params_from_env())
    frame = max(frames, key=lambda f: np.count_nonzero(loc.db[f.name]["points3D_ids"] >= 0))
    result = loc.localize_features(frame)
    assert result.ok
    center, _ = loc.to_building(result.cam_from_world)
    assert np.linalg.norm(center - frame.center_g) <= 0.05
