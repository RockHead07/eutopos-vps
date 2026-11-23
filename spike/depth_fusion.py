"""Fuse recorded ARCore depth in a right-handed, Z-up world."""

import argparse
import json
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np


def load_depth_m(
    path: Path, width: int, height: int, confidence: Path | None, min_conf: int
) -> np.ndarray:
    if width <= 0 or height <= 0:
        raise ValueError("depth dimensions must be positive")
    expected = width * height
    raw = path.read_bytes()
    if len(raw) != 2 * expected:
        raise ValueError(f"{path}: expected {2 * expected} depth bytes, got {len(raw)}")
    depth = np.frombuffer(raw, dtype="<u2").astype(np.float32).reshape(height, width)
    invalid = depth == 0
    if confidence is not None:
        raw_confidence = confidence.read_bytes()
        if len(raw_confidence) != expected:
            raise ValueError(f"{confidence}: expected {expected} confidence bytes")
        quality = np.frombuffer(raw_confidence, dtype=np.uint8).reshape(height, width)
        invalid |= quality < min_conf
    depth *= np.float32(0.001)
    depth[invalid] = np.nan
    return depth


def depth_intrinsics(K: dict, depth_wh: tuple[int, int], orientation: str) -> np.ndarray:
    # Recorded K already describes the rotated JPEG. Match the depth dimensions after rotation.
    raw_width, raw_height = depth_wh
    shape_probe = np.broadcast_to(np.uint8(0), (raw_height, raw_width))
    height, width = orient_like_photo(shape_probe, orientation).shape
    sx, sy = width / K["width"], height / K["height"]
    return np.array(
        [[K["fx"] * sx, 0, K["cx"] * sx], [0, K["fy"] * sy, K["cy"] * sy], [0, 0, 1]],
        dtype=float,
    )


def orient_like_photo(depth: np.ndarray, orientation: str) -> np.ndarray:
    # FrameCapture always rotates CPU pixels 90 degrees clockwise before JPEG encoding.
    # The recorded screen orientation is diagnostic until the real overlay is checked.
    return np.rot90(depth, k=-1)


def world_from_camera(position: list[float], rotation_xyzw: list[float]) -> np.ndarray:
    """Transform OpenCV camera coordinates to the right-handed building basis in meters."""
    quaternion = np.asarray(rotation_xyzw, dtype=float)
    norm = np.linalg.norm(quaternion)
    if not np.isfinite(norm) or norm == 0:
        raise ValueError("invalid camera quaternion")
    x, y, z, w = quaternion / norm
    unity_rotation = np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )
    pose = np.eye(4)
    # Camera reflection: OpenCV down -> Unity up. World reflection: (x, y, z) -> (x, z, y).
    pose[:3, :3] = (unity_rotation * [1, -1, 1])[[0, 2, 1]]
    pose[:3, 3] = np.asarray(position, dtype=float)[[0, 2, 1]]
    return pose


def read_stream(session: Path) -> list[dict]:
    frames = []
    seen = set()
    with (session / "depth_stream.jsonl").open(encoding="utf-8-sig") as stream:
        for number, line in enumerate(stream, start=1):
            try:
                row = json.loads(line)
                file = row["file"]
                if not isinstance(file, str) or not file:
                    raise ValueError("missing sample file name")
                if file in seen:
                    raise ValueError(f"duplicate sample file: {file}")
                depth = {key: row[key] for key in ("file", "confidence", "width", "height")}
                frame = {**row, "depth": depth}
                for key in ("position", "rotation_xyzw", "K"):
                    if key not in frame:
                        raise ValueError(f"missing {key}")
            except (TypeError, KeyError, ValueError) as exc:
                raise ValueError(f"depth_stream.jsonl line {number}: {exc}") from exc
            seen.add(file)
            frames.append(frame)
    return frames


def _orientation(session: Path) -> str:
    metadata = session / "meta.json"
    if not metadata.is_file():
        return ""
    return json.loads(metadata.read_text(encoding="utf-8-sig")).get("screen_orientation", "")


def _filtered_depth(
    session: Path, entry: dict, orientation: str, min_conf: int, max_depth_m: float
) -> np.ndarray:
    confidence = entry.get("confidence")
    depth = load_depth_m(
        session / entry["file"],
        entry["width"],
        entry["height"],
        session / confidence if confidence else None,
        min_conf,
    )
    depth[depth > max_depth_m] = np.nan
    return orient_like_photo(depth, orientation)


def consistency(frames, session, min_conf, max_depth_m, radius_m=0.05) -> float:
    """Fraction of valid points in every third frame supported by a non-adjacent frame."""
    from scipy.spatial import cKDTree

    orientation = _orientation(session)
    clouds = []
    offsets = [0]
    for frame in frames:
        entry = frame.get("depth")
        if entry:
            depth = _filtered_depth(session, entry, orientation, min_conf, max_depth_m)
            k = depth_intrinsics(frame["K"], (entry["width"], entry["height"]), orientation)
            v, u = np.nonzero(np.isfinite(depth))
            z = depth[v, u]
            camera = np.column_stack([(u - k[0, 2]) * z / k[0, 0], (v - k[1, 2]) * z / k[1, 1], z])
            pose = world_from_camera(frame["position"], frame["rotation_xyzw"])
            cloud = camera @ pose[:3, :3].T + pose[:3, 3]
            clouds.append(cloud)
            offsets.append(offsets[-1] + len(cloud))
        else:
            offsets.append(offsets[-1])

    if offsets[-1] == 0:
        return 0.0
    points = np.concatenate(clouds)
    del clouds
    all_points = cKDTree(points)
    matched, total = 0, 0
    for i in range(0, len(frames), 3):
        query = points[offsets[i] : offsets[i + 1]]
        if not len(query):
            continue
        # Compare counts against just the current frame and its immediate neighbors.
        # This excludes adjacent indices without materializing lists of individual neighbors.
        nearby_frames = points[offsets[max(0, i - 1)] : offsets[min(len(frames), i + 2)]]
        nearby = cKDTree(nearby_frames)
        counts = all_points.query_ball_point(query, radius_m, return_length=True)
        excluded_counts = nearby.query_ball_point(query, radius_m, return_length=True)
        matched += int(np.count_nonzero(counts > excluded_counts))
        total += len(query)
    return matched / total if total else 0.0


def fuse(
    frames: list[dict],
    session: Path,
    voxel_m: float,
    trunc_m: float,
    exclude: set[str],
    min_conf: int = 1,
    max_depth_m: float = 4.5,
) -> "open3d.geometry.TriangleMesh":  # noqa: F821
    try:
        import open3d
    except ImportError as exc:
        raise RuntimeError("Open3D is required only for TSDF fusion") from exc

    orientation = _orientation(session)
    integration = open3d.pipelines.integration
    volume = integration.ScalableTSDFVolume(
        voxel_length=voxel_m,
        sdf_trunc=trunc_m,
        color_type=integration.TSDFVolumeColorType.NoColor,
    )
    for frame in frames:
        if frame["file"] in exclude or not (entry := frame.get("depth")):
            continue
        depth = _filtered_depth(session, entry, orientation, min_conf, max_depth_m)
        if not np.isfinite(depth).any():
            continue
        k = depth_intrinsics(frame["K"], (entry["width"], entry["height"]), orientation)
        height, width = depth.shape
        intrinsic = open3d.camera.PinholeCameraIntrinsic(
            width, height, k[0, 0], k[1, 1], k[0, 2], k[1, 2]
        )
        # Open3D skips zero depth. Keep invalid samples out of the TSDF.
        depth_image = open3d.geometry.Image(np.ascontiguousarray(np.nan_to_num(depth, nan=0)))
        color = open3d.geometry.Image(np.zeros((height, width, 3), dtype=np.uint8))
        rgbd = open3d.geometry.RGBDImage.create_from_color_and_depth(
            color, depth_image, depth_scale=1, depth_trunc=65.536, convert_rgb_to_intensity=False
        )
        world_to_camera = np.linalg.inv(
            world_from_camera(frame["position"], frame["rotation_xyzw"])
        )
        volume.integrate(rgbd, intrinsic, world_to_camera)
    return volume.extract_triangle_mesh()


def self_test():
    k = depth_intrinsics(
        {"fx": 400, "fy": 600, "cx": 200, "cy": 300, "width": 400, "height": 600},
        (3, 2),
        "Portrait",
    )
    np.testing.assert_allclose(k, [[2, 0, 1], [0, 3, 1.5], [0, 0, 1]])
    np.testing.assert_array_equal(
        orient_like_photo(np.arange(6).reshape(2, 3), "Portrait"), [[3, 0], [4, 1], [5, 2]]
    )

    # Tilt the Unity camera downward so the camera Y sign affects distance to the test plane.
    # At identity, +camera Z would be perpendicular to that Y axis, hiding a Y reflection.
    half = np.pi / 8
    pose = world_from_camera([1, 2, 3], [np.sin(half), 0, 0, np.cos(half)])
    np.testing.assert_allclose(pose[:3, 3], [1, 3, 2])
    np.testing.assert_allclose(np.linalg.det(pose[:3, :3]), 1, atol=1e-12)
    pixels = np.array([[1.0, 1.5, 1], [2, 2.25, 1], [0, 0.75, 1]])
    rays = np.linalg.solve(k, pixels.T).T
    # Synthetic horizontal plane has a nonzero camera-Y coefficient, with center depth 2 m.
    normal = np.array([0.0, 0.0, 1.0])
    root_half = np.sqrt(0.5)
    samples = rays * (2 / (rays[:, 1] + 1))[:, None]
    expected_z = 2 - 2 * root_half

    def verify(candidate):
        hit = samples @ candidate[:3, :3].T + candidate[:3, 3]
        error = float(np.max(np.abs(hit @ normal - expected_z)))
        assert error < 0.001, f"plane residual {error:.6f} m"
        return error

    error = verify(pose)
    flipped = pose.copy()
    flipped[:3, 1] *= -1
    try:
        verify(flipped)
    except AssertionError as exc:
        print(f"Axis-sign negative control rejected: {exc}")
    else:
        raise AssertionError("axis-sign negative control unexpectedly passed")

    with TemporaryDirectory() as directory:
        depth = Path(directory) / "frame.u16"
        confidence = Path(directory) / "frame.c8"
        depth.write_bytes(np.array([0, 2000, 2500, 3000], dtype="<u2").tobytes())
        confidence.write_bytes(bytes([255, 255, 127, 128]))
        values = load_depth_m(depth, 2, 2, confidence, 128)
        assert values.dtype == np.float32
        np.testing.assert_allclose(values, [[np.nan, 2], [np.nan, 3]], atol=1e-6)
    print(f"Self-test passed: max plane residual={error:.3e} m; determinant=+1; depth mask OK")


def _stream_self_test():
    from types import SimpleNamespace
    from unittest.mock import patch

    calls = []

    class Volume:
        def __init__(self, **kwargs):
            pass

        def integrate(self, depth, intrinsic, extrinsic):
            calls.append(depth)

        def extract_triangle_mesh(self):
            return calls

    def rgbd(_color, depth, **kwargs):
        assert kwargs["depth_scale"] == 1
        return depth

    stub = SimpleNamespace(
        pipelines=SimpleNamespace(
            integration=SimpleNamespace(
                ScalableTSDFVolume=Volume, TSDFVolumeColorType=SimpleNamespace(NoColor=0)
            )
        ),
        geometry=SimpleNamespace(
            Image=lambda arr: arr,
            RGBDImage=SimpleNamespace(create_from_color_and_depth=rgbd),
        ),
        camera=SimpleNamespace(PinholeCameraIntrinsic=lambda *args: args),
    )
    with TemporaryDirectory() as directory:
        session = Path(directory)
        (session / "depth_stream").mkdir()
        row = {
            "file": "depth_stream/000001.u16",
            "confidence": "depth_stream/000001.c8",
            "width": 3,
            "height": 1,
            "t_ns": 123,
            "position": [0, 0, 0],
            "rotation_xyzw": [0, 0, 0, 1],
            "tracking": "Tracking",
            "K": {"fx": 1, "fy": 3, "cx": 0.5, "cy": 1.5, "width": 1, "height": 3},
        }
        (session / "depth_stream.jsonl").write_text(json.dumps(row) + "\n", encoding="utf-8")
        (session / row["file"]).write_bytes(np.array([2000, 4600, 3000], dtype="<u2").tobytes())
        (session / row["confidence"]).write_bytes(bytes([1, 255, 0]))
        frames = read_stream(session)
        assert frames[0]["file"] == row["file"]
        assert frames[0]["depth"] == {
            key: row[key] for key in ("file", "confidence", "width", "height")
        }
        with patch.dict("sys.modules", {"open3d": stub}):
            mesh = fuse(frames, session, 0.02, 0.08, set())
            assert len(mesh) == 1
            np.testing.assert_allclose(mesh[0], [[2], [0], [0]])

        # Cast rays at a horizontal plane from two different Unity camera tilts.
        # A row with no depth preserves the real two-index separation.
        size, focal, principal = 64, 128, 31.5
        v, _ = np.indices((size, size))
        frames = []
        for i, angle in enumerate((45, 30)):
            theta = np.deg2rad(angle)
            height = 1.4
            projected = height / (np.sin(theta) + np.cos(theta) * (v - principal) / focal)
            path = session / f"plane-{i}.u16"
            raw = np.rot90(np.rint(projected * 1000).astype("<u2"), k=1)
            path.write_bytes(raw.tobytes())
            frames.append(
                {
                    "file": f"plane-{i}",
                    "depth": {"file": path.name, "width": size, "height": size},
                    "K": {
                        "fx": focal,
                        "fy": focal,
                        "cx": principal,
                        "cy": principal,
                        "width": size,
                        "height": size,
                    },
                    "position": [0, height, -height / np.tan(theta)],
                    "rotation_xyzw": [np.sin(theta / 2), 0, 0, np.cos(theta / 2)],
                }
            )
        assert consistency(frames, session, 1, 4.5) == 0
        frames.insert(1, {"file": "no-depth", "depth": None})
        correct = consistency(frames, session, 1, 4.5)
        original_pose = world_from_camera

        def flip_y(*args):
            pose = original_pose(*args)
            pose[:3, 1] *= -1
            return pose

        with patch.dict(globals(), {"world_from_camera": flip_y}):
            flipped = consistency(frames, session, 1, 4.5)
        assert correct > 0.95, correct
        assert flipped < 0.25 and correct - flipped > 0.7, (correct, flipped)
    print("Stream self-test passed: read_stream, fuse interface, range and confidence mask")
    print(f"Consistency self-test: correct={correct:.3f}, camera Y flipped={flipped:.3f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true", required=True)
    parser.parse_args()
    self_test()
    _stream_self_test()
    if find_spec("open3d") is None:
        print("Open3D unavailable; TSDF fusion not exercised")
