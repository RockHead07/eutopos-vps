"""spike/pano_views.py: frame 360 equirectangular menjadi tampilan perspektif (PRD 360, Fase 1)."""

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "spike"))
pytest.importorskip("pycolmap")
import pano_views as pv

W, H = 2048, 1024


def banded_pano():
    """Pita vertikal berwarna: kolom ke-u membawa nilai merah = indeks pita (8 pita)."""
    pano = np.zeros((H, W, 3), np.uint8)
    for b in range(8):
        pano[:, b * W // 8 : (b + 1) * W // 8, 0] = 30 * b + 10
    return pano


def band_at(u):
    return 30 * (int(u * 8) % 8) + 10


def test_four_horizontal_views_face_yaw_0_90_180_270():
    views = pv.Renderer(4, W, H).render(banded_pano())
    assert len(views) == 4
    for k, view in enumerate(views):
        h, w = view.shape[:2]
        # tampilan k menghadap yaw 90k derajat = kolom equirect u = 0,5 + 0,25k
        assert view[h // 2, w // 2, 0] == band_at((0.5 + 0.25 * k) % 1.0), k


def test_virtual_camera_matches_the_render_geometry():
    r = pv.Renderer(4, 4096, 2048)
    assert (r.camera.width, r.camera.height) == (1024, 1024)
    assert r.camera_params() == "512,512,512"  # f = lebar / (2 tan 45 derajat)


def test_twelve_views_cover_three_pitches():
    assert len(pv.Renderer(12, W, H).render(banded_pano())) == 12


def test_names_sort_by_view_then_time():
    names = sorted(pv.view_name(v, f) for f in ("f0002.jpg", "f0001.jpg") for v in (1, 0))
    assert names == ["v00_f0001.jpg", "v00_f0002.jpg", "v01_f0001.jpg", "v01_f0002.jpg"]


def test_non_equirect_frames_are_refused():
    with pytest.raises(ValueError, match="2:1"):
        pv.Renderer(4, 1920, 1080)
