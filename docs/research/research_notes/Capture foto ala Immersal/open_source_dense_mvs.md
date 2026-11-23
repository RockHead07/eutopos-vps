# Open-source dense MVS and meshing from posed photos (indoor corridor VPS)

Context: about 300 to 1500 phone keyframes at 1920x1080 with ARCore poses, sparse model already built with hloc (ALIKED+LightGlue) and pycolmap 4.2, one RTX 3070 8 GB on Windows (PC lab). Earlier attempts that failed on white walls: 2DGS+TSDF from video, and ARCore 160x90 depth TSDF. Research date 2026-11-20.

## COLMAP dense pipeline: steps, pycolmap 4.x exposure, CUDA/VRAM, license, reuse of an existing sparse model

### Takeaway
COLMAP 4.x covers the whole chain: undistort, PatchMatch stereo, fusion, Poisson/Delaunay/advancing-front meshing, QEM simplification, and texturing. It is BSD licensed and reads a standard COLMAP sparse model, so the hloc/pycolmap output plugs in directly. The hard limit is that PatchMatch needs a CUDA (or HIP) build, and the PyPI pycolmap wheels do not have one. The prebuilt CUDA wheels (`pycolmap-cuda12` 4.2.1) are Linux-only, so on Windows the options are the COLMAP CUDA binary or CLI, WSL2/Linux, or a source build.

### Cited Findings
- Dense steps in order: `image_undistorter` comes first, then `patch_match_stereo` (depth and normal maps), then `stereo_fusion` (dense point cloud with normals), then optional `poisson_mesher` or `delaunay_mesher`. The output layout also lists `meshed-advancing-front.ply`. Post-processing uses `mesh_simplifier` (face reduction) and `mesh_texturer` (texture atlas plus per-face UVs). — [COLMAP tutorial](https://colmap.github.io/tutorial.html)
- CLI descriptions:
  - `delaunay_mesher` meshes a sparse or dense cloud "using a graph cut on the Delaunay triangulation with visibility voting".
  - `mesh_simplifier` uses Quadric Error Metric decimation, with `--MeshSimplification.target_face_ratio` defaulting to 0.1.
  - `mesh_texturer` generates a texture atlas and UVs "from calibrated multi-view images".
  - The CLI example runs `patch_match_stereo` with `--PatchMatchStereo.geom_consistency true`.
  - [COLMAP CLI docs](https://colmap.github.io/cli.html)
- Version history (changelog): mesh simplification and texture mapping arrived in 4.0.0. Advancing-front meshing arrived in 4.1.0. 4.2.0 added ROCm/HIP for `patch_match_stereo`. The latest release is 4.2.1 (dated 09/29/2026), which fixed PoissonRecon PLY corruption, a non-terminating Delaunay case, and a CUDA illegal-memory-access bug on large images. — [COLMAP changelog](https://colmap.github.io/changelog.html)
- pycolmap bindings (from source on `main`):
  - `patch_match_stereo(workspace_path, workspace_format="COLMAP", pmvs_option_name="option-all", options=PatchMatchOptions(), config_path="", cancellation_token=None)` has the docstring "Runs Patch-Match-Stereo (requires CUDA or HIP)".
  - Without CUDA or HIP it throws "Dense stereo reconstruction requires CUDA or HIP, neither of which is available on your system."
  - `stereo_fusion(output_path, workspace_path, ..., input_type="geometric", options=StereoFusionOptions(), output_type="bin")` is also exposed.
  - [pycolmap mvs.cc](https://raw.githubusercontent.com/colmap/colmap/main/src/pycolmap/pipeline/mvs.cc)
- pycolmap meshing bindings:
  - `poisson_meshing(input_path, output_path, options)` and `simplify_mesh(input_path, output_path, options)` (QEM, PLY in and out) are always available.
  - `sparse_delaunay_meshing`, `dense_delaunay_meshing`, and `advancing_front_meshing` exist only when built with `COLMAP_CGAL_ENABLED`.
  - I saw no texturer binding in this file.
  - [pycolmap meshing.cc](https://raw.githubusercontent.com/colmap/colmap/main/src/pycolmap/pipeline/meshing.cc)
- The pycolmap docs list `undistort_images()`, `patch_match_stereo()`, `stereo_fusion()`, `poisson_meshing()`, plus `PatchMatchOptions`, `StereoFusionOptions`, `PoissonMeshingOptions` and `DelaunayMeshingOptions`. GPU builds come as "wheels built for CUDA 12 (only for Linux - for now)" in package `pycolmap-cuda12`. The docs footer shows 4.3.0.dev0 (2026-11-08). — [pycolmap docs](https://colmap.github.io/pycolmap/index.html)
- `pycolmap-cuda12` latest is 4.2.1 (2026-09-29), Linux x86-64 wheels only (glibc 2.28+), for CPython 3.10 to 3.14. — [PyPI pycolmap-cuda12](https://pypi.org/project/pycolmap-cuda12/)
- Search snippets of the PyPI page say the standard wheels are "not built with CUDA support". On Windows the documented CUDA route is vcpkg (`vcpkg install colmap[cuda,tests]:x64-windows`) followed by a pip source build of pycolmap. — [PyPI pycolmap](https://pypi.org/project/pycolmap/), [COLMAP install](https://colmap.github.io/install) (seen as search snippets, not fetched in full)
- VRAM and speed knobs (FAQ):
  - If GPU memory runs out, reduce `--PatchMatchStereo.max_image_size` or the source views per reference in `stereo/patch-match.cfg` (for example `__auto__, 30` to `__auto__, 10`). "geom_consistency" raises GPU memory use.
  - For CPU RAM, reduce `PatchMatchStereo.cache_size` / `StereoFusion.cache_size` (in GB).
  - For speed: turn `geom_consistency` off with `filter true`, lower `max_image_size`, set `window_step 2`, and use fewer iterations and samples.
  - [COLMAP FAQ](https://colmap.github.io/faq.html)
- Weakly textured surfaces (FAQ): use a higher `max_image_size`, a larger `window_radius`, and possibly a lower `filter_min_ncc`. — [COLMAP FAQ](https://colmap.github.io/faq.html)
- The tutorial warns that a GPU without enough memory can make dense reconstruction "crash ungracefully", and that the display may freeze under the compute load. — [COLMAP tutorial](https://colmap.github.io/tutorial.html)
- License: "The COLMAP library is licensed under the new BSD license." Third-party dependencies are licensed separately, and building with them "may affect the resulting COLMAP license". — [COLMAP license](https://colmap.github.io/license.html)

### Inferences
- An hloc sparse model is a standard COLMAP `sparse/0` (cameras/images/points3D). `image_undistorter` takes `--input_path sparse/0`, so the existing model can feed the dense stage directly (OpenMVS docs show the same command, see below). Inference: hloc models usually carry SIMPLE_RADIAL/PINHOLE cameras, which undistort fine.
- 1920x1080 is below COLMAP's default `max_image_size` (believed to be 3200, not verified here), so images run at full resolution. On an 8 GB card the levers are fewer source views and possibly `geom_consistency`. Inference, not measured.
- The 3070 is on a Windows PC, so the shortest path is the official COLMAP Windows CUDA binary (CLI) for `patch_match_stereo`, with pycolmap (CPU wheel) kept for the rest. The other option is WSL2 with `pycolmap-cuda12`. Inference.
- `mesh_simplifier` (QEM) can reach a ~300k-triangle target natively. Example: a 3M-face Poisson mesh needs `target_face_ratio` of about 0.1. Inference.

### Gaps
- I did not check that COLMAP's Windows release zip ships with CUDA for 4.2.1. I did not fetch the releases page.
- No VRAM-versus-resolution figures for PatchMatch were found in the docs. The FAQ gives no formula for stereo.
- I did not check whether `mesh_texturer` is exposed in pycolmap (I saw no binding in meshing.cc). Its output format (OBJ+MTL vs PLY) was not checked either.
- No official runtime figures for N images at 1080p were found.

## OpenMVS: license, CUDA/VRAM, COLMAP import, indoor quality

### Takeaway
OpenMVS gives a full densify, mesh, refine, texture chain with direct GLB export and a documented COLMAP import. CUDA is optional, and Windows x64 binaries with a CUDA variant are published. The catch is the AGPL license, and one bundled component (ibfs) is "research purposes only". For a thesis or offline processing tool that is acceptable. For a shipped or hosted product it needs legal review.

### Cited Findings
- OpenMVS is "Licensed under the AGPL license." Bundled `ibfs` says "This software can be used for research purposes only." CGAL is GPL/LGPL. The others (Eigen MPL2, OpenCV BSD, Boost, ceres BSD) are permissive. — [OpenMVS COPYRIGHT.md](https://raw.githubusercontent.com/cdcseacave/openMVS/master/COPYRIGHT.md)
- COLMAP import:
  1. Undistort: `colmap image_undistorter --image_path <images_path> --input_path sparse/0 --output_path dense --output_type COLMAP`
  2. Import: `InterfaceCOLMAP -i dense -o scene.mvs --image-folder dense/images`
  - [OpenMVS wiki Usage](https://github.com/cdcseacave/openMVS/wiki/Usage)
- Modules and flags:
  - `DensifyPointCloud scene.mvs` runs PatchMatch by default. `--fusion-mode -2` runs SGM on CPU. `--fusion-prior-weight` defaults to 3, which favours completeness for meshing.
  - The example passes `--resolution-level 0 --number-views 24`.
  - `ReconstructMesh scene_dense.mvs -p scene_dense.ply` writes glTF when the name ends .gltf/.glb.
  - `RefineMesh ... --scales 1 --max-face-area 16`.
  - `TextureMesh ... --export-type glb|gltf`. Orange faces are not visible in any image.
  - [OpenMVS wiki Usage](https://github.com/cdcseacave/openMVS/wiki/Usage)
- Memory: `MvsScalablePipeline.py scene.mvs` splits the scene only if it won't fit in memory (`--memory auto|off|GB`). Sub-scenes are not stitched, so seams can appear. — [OpenMVS wiki Usage](https://github.com/cdcseacave/openMVS/wiki/Usage)
- CUDA is listed as "(optional)". Prebuilt Windows x64 binaries, including a CUDA variant, are published with releases. A GPU with no matching code falls back to CPU. — [OpenMVS wiki Building](https://github.com/cdcseacave/openMVS/wiki/Building)
- The README describes the input as camera poses plus a sparse point cloud and the output as a textured mesh. It names no license in the README itself and points to COPYRIGHT.md. — [OpenMVS README](https://raw.githubusercontent.com/cdcseacave/openMVS/master/README.md)
- The ACMP paper evaluates against OpenMVS and COLMAP on ETH3D high-res training (13 scenes) and positions planar priors as the fix for low-textured areas where OpenMVS/COLMAP photometric matching is unreliable. — [ACMP arXiv:1912.11744](https://arxiv.org/pdf/1912.11744) (via search summary)

### Inferences
- OpenMVS Delaunay graph-cut meshing plus RefineMesh tends to give watertight, plausible walls even where depth is sparse, because the visibility graph cut closes holes. Inference from method design, not a measured claim for this scene.
- OpenMVS's direct `--export-type glb` removes a conversion step for the web viewer.

### Gaps
- No documented OpenMVS VRAM figures. The latest release version number was not retrieved.
- There are no primary quantitative results specific to OpenMVS on textureless indoor scenes, beyond being a baseline in ACMP/ACMMP papers.
- Whether `ibfs` is compiled into the default build, and whether it can be excluded, was not checked.

## Texturing and web mesh simplification

### Takeaway
There are three texturing routes: COLMAP `mesh_texturer` (BSD, since 4.0.0), OpenMVS `TextureMesh` (AGPL, direct GLB), and mvs-texturing/TexRecon (BSD-3). For simplification, COLMAP `mesh_simplifier` / pycolmap `simplify_mesh` (QEM) is already in the installed stack.

### Cited Findings
- mvs-texturing: "Our software is licensed under the BSD 3-Clause license." It needs a triangulated model plus images registered to it. The build downloads MVE, and running it without arguments prints the expected formats. The README does not mention COLMAP. — [mvs-texturing GitHub](https://github.com/nmoehrle/mvs-texturing)
- COLMAP `mesh_texturer` generates an atlas and UVs from calibrated images (added 4.0.0). A 4.1.0 fix covered an occlusion-check edge case. — [COLMAP CLI](https://colmap.github.io/cli.html), [changelog](https://colmap.github.io/changelog.html)
- COLMAP `mesh_simplifier` uses QEM with `target_face_ratio` defaulting to 0.1. pycolmap `simplify_mesh` takes PLY in and out. — [COLMAP CLI](https://colmap.github.io/cli.html), [meshing.cc](https://raw.githubusercontent.com/colmap/colmap/main/src/pycolmap/pipeline/meshing.cc)
- OpenMVS `TextureMesh --export-type glb` and `TransformScene --convert 1 --export-type glb`. — [OpenMVS wiki Usage](https://github.com/cdcseacave/openMVS/wiki/Usage)

### Inferences
- Recommended order for a 10 MB GLB: simplify before texturing (target about 300k faces), then texture onto the low-poly mesh so the atlas carries the detail. A final glTF compression pass (Draco/meshopt, JPEG/WebP or KTX2 textures) would be needed to reach about 10 MB. Inference; those tools were not researched here.

### Gaps
- gltfpack/meshoptimizer, Draco, and Blender decimation licenses and options were not researched.
- I did not verify whether COLMAP `mesh_texturer` emits glTF or OBJ.

## Quality on textureless white walls and specular floors; planar priors; learned MVS

### Takeaway
Classical PatchMatch (COLMAP/OpenMVS) is known to leave holes on low-texture surfaces. Planar-prior PatchMatch (ACMP/ACMMP, MIT licensed, takes COLMAP input via a conversion script, CUDA) is the established open-source remedy and fits a corridor's planar walls well. Learned MVS (MVSFormer++, GeoMVSNet) scores higher on ETH3D, but reported memory is about 6 to 9 GB at high resolution, which is tight on 8 GB.

### Cited Findings
- ACMP: "The completeness of 3D models is still a challenging problem in multi-view stereo (MVS) due to the unreliable photometric consistency in low-textured areas". Planar models are embedded into PatchMatch with a probabilistic graphical model. It was evaluated on ETH3D high-res training against COLMAP, OpenMVS and ACMH (2 cm / 10 cm thresholds). — [arXiv:1912.11744](https://arxiv.org/pdf/1912.11744)
- ACMMP is the "Multi-Scale Geometric Consistency Guided and Planar Prior Assisted Multi-View Stereo" (TPAMI 2022, Xu, Kong, Tao, Pollefeys). Its README says: "Use script colmap2mvsnet_acm.py to convert COLMAP SfM result", then `./ACMMP $data_folder`. Requirements are CUDA >= 6.0, OpenCV >= 2.4, CMake, and it was tested on Ubuntu 16.04 with a GTX 1080 Ti. — [ACMMP GitHub](https://github.com/GhiXu/ACMMP)
- ACMMP license: MIT, "Copyright (c) 2021 Qingshan Xu". — [ACMMP LICENSE](https://github.com/GhiXu/ACMMP/blob/main/LICENSE)
- MP-MVS (arXiv:2309.13294) adds multi-scale-window PatchMatch plus a planar prior aimed at untextured regions. It was tested on ETH3D high-res and claims "can reach the state-of-the-art" without numbers in the abstract. The abstract says code "will be accessible" at github.com/RongxuanTan/MP-MVS (release not confirmed). — [arXiv:2309.13294](https://arxiv.org/abs/2309.13294)
- Learned MVS memory, from the MVSFormer++ appendix on an RTX A6000 at 1152x1536: GeoMVSNet uses 9189 MB at 0.369 s/img, MVSFormer++ uses 5964 MB at 0.354 s/img. — [MVSFormer++ arXiv:2401.11673](https://arxiv.org/html/2401.11673v1) (via search summary)
- The MVSMamba paper's ETH3D table lists MVSFormer++ with F-score 82.99%, 2.11 s, and 9.31 GB at 1600x2432 with 11 views. — [MVSMamba arXiv:2511.01315](https://arxiv.org/pdf/2511.01315) (via search summary)
- COLMAP FAQ advice for weak texture: raise `max_image_size` and `window_radius`, and lower `filter_min_ncc`. — [COLMAP FAQ](https://colmap.github.io/faq.html)

### Inferences
- The earlier failures (2DGS+TSDF from video, ARCore 160x90 depth TSDF) share the root cause classical PatchMatch also has: no photometric signal on white walls. Switching from 2DGS to COLMAP PatchMatch alone will likely still leave wall holes. Mitigations, in decreasing order of "fixes the cause":
  1. Planar priors (ACMMP).
  2. Delaunay/Poisson meshing that closes holes, plus visibility graph cut (OpenMVS ReconstructMesh, COLMAP delaunay_mesher).
  3. Tuning (window_radius, filter_min_ncc).
  - This ranking is inference.
- Specular floors violate the Lambertian photo-consistency all of these methods assume, so expect noisy or missing floor depth. Poisson or Delaunay meshing may bridge the gaps, but no primary source here quantifies it. Inference.
- ACMMP was tested on Ubuntu, so on Windows it would likely need WSL2 or a port. Inference.
- At 1920x1080 (about 2.07 MP, versus 1.77 MP at 1152x1536), MVSFormer++ would likely need around 6 to 7 GB. That fits 8 GB only marginally. Inference from the A6000 figures.

### Gaps
- No specific ETH3D leaderboard numbers for COLMAP/OpenMVS/ACMMP were retrieved, and I did not fetch the benchmark site.
- Licenses of MVSFormer++ and GeoMVSNet code were not found (check the repo LICENSE files).
- No primary study on specular indoor floors in MVS was found.

## Runtime estimates on an 8 GB GPU

### Takeaway
I found no primary documentation giving runtimes for a few hundred 1080p images on an 8 GB GPU. The only documented timing is per image for learned MVS on an A6000.

### Cited Findings
- MVSFormer++ runs at about 0.35 s/img at 1152x1536 on an A6000, and GeoMVSNet at about 0.37 s/img. — [arXiv:2401.11673](https://arxiv.org/html/2401.11673v1) (search summary)
- COLMAP documents only speed levers (geom_consistency off, window_step 2, fewer views and iterations), not throughput numbers. Restarting is safe because finished views are skipped. — [COLMAP FAQ](https://colmap.github.io/faq.html)

### Inferences
- No figure has been measured. A pilot on 50 to 100 frames is needed to time `patch_match_stereo` per view on the 3070 and extrapolate. Extrapolate linearly in image count, since each reference view runs independently. Inference.

### Gaps
- No COLMAP, OpenMVS, or ACMMP benchmark timings on consumer 8 GB GPUs were found in primary sources.
