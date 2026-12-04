"""Potong frame video 360 (equirectangular) menjadi tampilan perspektif untuk spike/run.py.

PRD `docs/prd/2026-10-05-360-capture-support.md` Fase 1, Jalur A: setiap tampilan dianggap gambar
biasa. Geometri (rotasi kamera virtual, sinar, proyeksi ke equirectangular) dipakai dari
pycolmap.panorama, sama dengan pipeline panorama resmi COLMAP; preset 4 tampilan horizontal atau 12
(4 yaw x 3 pitch), FOV 90 derajat. Nama `v<arah>_<frame>.jpg`: urutan nama = semua frame satu arah,
lalu arah berikutnya, sehingga pasangan berurutan --seq di run.py menghubungkan frame yang
berdekatan waktunya (PRD bagian 7.2).

    python spike/extract_frames.py video360.mp4 --out data/x/frames360 --fps 2
    python spike/pano_views.py data/x/frames360 data/x/mapping --views 4
    python spike/run.py data/x --out outputs/x --camera-params <dicetak skrip ini> ...

Panorama diasumsikan tegak: ekspor dengan horizon leveling menyala.
"""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from pycolmap import panorama as pano

PRESETS = {
    4: pano.PANO_RENDER_OPTIONS[pano.PanoRenderType.PERSPECTIVE_NON_OVERLAPPING],
    12: pano.PANO_RENDER_OPTIONS[pano.PanoRenderType.PERSPECTIVE_OVERLAPPING],
}


def view_name(view: int, frame: str) -> str:
    return f"v{view:02d}_{frame}"


class Renderer:
    """Peta piksel per tampilan dihitung sekali untuk satu ukuran panorama."""

    def __init__(self, views: int, pano_width: int, pano_height: int):
        if pano_width != 2 * pano_height:
            raise ValueError(f"bukan equirectangular 2:1: {pano_width}x{pano_height}")
        opt = PRESETS[views]
        self.options = opt
        self.camera = pano.create_virtual_camera(
            pano_width=pano_width,
            pano_height=pano_height,
            hfov_deg=opt.hfov_deg,
            vfov_deg=opt.vfov_deg,
        )
        rays = pano.get_virtual_camera_rays(self.camera)
        w, h = self.camera.width, self.camera.height
        self.maps = []
        for cam_from_pano in pano.get_virtual_rotations(opt.num_steps_yaw, opt.pitches_deg):
            xy = pano.spherical_img_from_cam((pano_width, pano_height), rays @ cam_from_pano)
            xy = xy.reshape(w, h, 2).astype(np.float32) - 0.5  # titik asal piksel COLMAP ke OpenCV
            x, y = np.moveaxis(xy, [0, 1, 2], [2, 1, 0])
            self.maps.append((np.ascontiguousarray(x), np.ascontiguousarray(y)))

    def render(self, image: np.ndarray) -> list[np.ndarray]:
        return [
            cv2.remap(image, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
            for x, y in self.maps
        ]

    def camera_params(self) -> str:
        """SIMPLE_PINHOLE f,cx,cy untuk run.py --camera-params (fokal dari geometri render)."""
        p = self.camera.params
        return ",".join(f"{v:g}" for v in p)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("frames", type=Path, help="folder frame equirectangular (JPEG)")
    ap.add_argument("out", type=Path, help="folder tujuan, biasanya <dataset>/mapping")
    ap.add_argument("--views", type=int, choices=sorted(PRESETS), default=4)
    a = ap.parse_args()
    frames = sorted(p for p in a.frames.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    if not frames:
        raise SystemExit(f"tidak ada frame di {a.frames}")
    a.out.mkdir(parents=True, exist_ok=True)
    renderer = None
    for f in frames:
        image = cv2.imread(str(f), cv2.IMREAD_COLOR)
        if image is None:
            raise SystemExit(f"tidak bisa dibaca: {f}")
        if renderer is None:
            renderer = Renderer(a.views, image.shape[1], image.shape[0])
        elif image.shape[1] != renderer.camera.width * 360 // renderer.options.hfov_deg:
            raise SystemExit(f"ukuran panorama berbeda: {f}")
        for k, view in enumerate(renderer.render(image)):
            cv2.imwrite(
                str(a.out / view_name(k, f.stem + ".jpg")), view, [cv2.IMWRITE_JPEG_QUALITY, 95]
            )
    info = {
        "views": a.views,
        "frames": len(frames),
        "hfov_deg": renderer.options.hfov_deg,
        "pitches_deg": list(renderer.options.pitches_deg),
        "camera_params": renderer.camera_params(),
    }
    (a.out.parent / "pano_views.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
    print(f"{len(frames)} frame x {a.views} tampilan -> {a.out}")
    print(f"run.py --camera-params {info['camera_params']}")


if __name__ == "__main__":
    main()
