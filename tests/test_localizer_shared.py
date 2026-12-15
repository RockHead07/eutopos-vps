"""Pemisahan model dan data peta, dengan model CPU sintetis."""

import json
from types import SimpleNamespace

import numpy as np
import pytest
import torch

from server import localizer
from server.localizer import Localizer, ModelPool


@pytest.fixture
def make(tmp_path, monkeypatch):
    monkeypatch.setattr(localizer, "missing_files", lambda *_: [])
    monkeypatch.setattr(localizer, "trust_megaloc_hub_repo", lambda: None)
    monkeypatch.setattr(localizer, "QueryLocalizer", lambda *_: None)
    monkeypatch.setattr(
        localizer.pycolmap, "Reconstruction", lambda _: SimpleNamespace(cameras={1: object()})
    )
    monkeypatch.setattr(Localizer, "_load_db", lambda *_: {"ref": {"global": [1.0]}})
    monkeypatch.setattr(localizer, "dynamic_load", lambda *_: lambda conf: torch.nn.Identity())
    summary = tmp_path / "kp1024-r1024" / "summary.json"
    summary.parent.mkdir()

    def create(pool=None, threshold=0.01, source=None):
        summary.write_text(json.dumps({"detection_threshold": threshold}), encoding="utf-8")
        return Localizer(tmp_path, models=pool, align_source=source)

    return create


def test_two_localizers_share_models(make):
    pool = ModelPool("cpu", max_kp=1024)
    a, b = make(pool), make(pool)
    assert a.megaloc is b.megaloc and a.lightglue is b.lightglue and a.aliked is b.aliked
    assert a.feature_key == b.feature_key == (1024, 1024, 512, 0.01)


def test_different_thresholds_get_their_own_aliked(make):
    pool = ModelPool("cpu", max_kp=1024)
    a, b = make(pool), make(pool, 0.2)
    assert a.aliked is not b.aliked and a.megaloc is b.megaloc
    assert a.feature_key != b.feature_key


def test_without_pool_each_localizer_loads_its_own_models(make):
    a, b = make(), make()
    assert a.megaloc is not b.megaloc
    assert a.aliked is not b.aliked
    assert a.lightglue is not b.lightglue


def test_batch_equals_extract_then_query(make):
    loc = make()
    loc.megaloc = lambda data: {"global_descriptor": data["image"].mean(dim=(2, 3))}
    loc.aliked = lambda data: {
        "keypoints": torch.tensor([[[1.0, 2.0]]]),
        "descriptors": data["image"][:, :, :1, 0],
    }
    loc._localize_from_features = lambda *args, **kwargs: args
    images = [np.full((8, 12, 3), i, np.float32) for i in [5, 27]]
    cameras = [object(), object()]
    batch = loc.localize_batch(images, cameras)
    queries = loc.extract(images)
    assert len(batch) == len(queries) == 2
    for args, query, camera in zip(batch, queries, cameras, strict=True):
        assert set(query.t) == {"prep", "global", "local"}
        other = loc.localize_query(query, camera)
        assert args[-1] is other[-1] is camera
        assert all(np.array_equal(a, b) for a, b in zip(args[:-1], other[:-1], strict=True))


def test_with_align_freezes_alignment_and_shares_map(make):
    current = {"name": "X"}
    a = make(source=lambda: current)
    b = a.with_align(current)
    current = {"name": "Y"}
    assert b.align == {"name": "X"} and a.align == current
    assert b.db is a.db and b.model is a.model and b.aliked is a.aliked
