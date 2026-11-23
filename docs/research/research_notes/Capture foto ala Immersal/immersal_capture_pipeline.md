# Immersal photo-based capture and map-construction pipeline (as of 20 Nov 2026)

Scope note. Sources: Immersal developer docs (Retype site, developers.immersal.com/docs, undated pages, fetched 20 Nov 2026; the markdown sources are reachable by appending `index.md`), the `immersal/imdk-unity` GitHub repo (HEAD fba192e, committed 9 Nov 2026; CHANGELOG top entry 2.5.0 dated 2026-10-23). The old GitBook docs (immersal.gitbook.io/sdk/...) return 404. I read only the C# source in the repo; native binaries were not analysed (see licence note in Q3). Things labelled "Inference" are my reasoning, not Immersal statements.

## Q1. Capture workflow (Mapper app and SDK): photos or video, trigger, AR pose + intrinsics, recommended counts/overlap/lighting, guidance, limits

### Takeaway
Immersal captures discrete still images (not video). Each image carries the AR tracker pose (ARKit/ARCore), pinhole intrinsics (fx, fy, ox, oy), a tracking-session id `run`, and optional GPS. Mapper 2.0 has a Manual mode (one tap per photo) and a Realtime mode (automatic capture on a fixed time interval; the open sample uses 1.0 s). The only live guidance documented is a feature-match check against the previous image ("Image connected to previous") plus a point-cloud preview. Limits are per-map image counts by licence tier, not by area.

### Cited Findings
- Mapper 2.0 has two capture modes: "Manual Mode", where you capture each image by hand while walking round the target, and "Realtime Mode", where you press record, move around, and it captures automatically. Images are saved on the device and then uploaded for construction. After construction you can download the map and test localization in AR. — [Immersal Mapper 2.0](https://developers.immersal.com/docs/mapsmapping/howtomap/mapper-2.0/)
- Mapper 2.0 stores images on the device. "Submit" copies the workspace and creates a map construction job. — [Maps & mapping](https://developers.immersal.com/docs/mapsmapping/)
- Realtime trigger in the open SDK sample: a loop calls `RealtimeCapture()` and then `Task.Delay(m_CaptureInterval * 1000)`, with `[SerializeField] private float m_CaptureInterval = 1.0f;`. This is a fixed time interval. There is no distance or angle trigger in this sample. Mapping stops when AR tracking is lost (`m_IsTracking = args.state == ARSessionState.SessionTracking`; "Not tracking"). — [imdk-unity RealtimeCaptureManager.cs](https://github.com/immersal/imdk-unity/blob/main/Samples~/Core/Scripts/Mapping/RealtimeCaptureManager.cs)
- That sample builds the map on the device: each frame goes to the native `Immersal.Core.MapAddImage(pixels, width, height, channels, ref intrinsics, ref pos, ref rot)` with the pose taken from `cameraData.CameraPositionOnCapture` / `CameraRotationOnCapture * ScreenOrientation`, converted to right-handed (`SwitchHandedness()`). The live sparse cloud is read back with `MapPointsGet`, and the map is finalised with `MapPrepare(...)` and `MapGet(...)`. It can then optionally be uploaded (`JobMapUploadAsync`). — [RealtimeCaptureManager.cs](https://github.com/immersal/imdk-unity/blob/main/Samples~/Core/Scripts/Mapping/RealtimeCaptureManager.cs); [Core.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/Core.cs)
- Older Mapper (deprecated) flow: each press of Capture compares the image with the previous one by visual matching. On success it shows an "Image connected to previous" notification. The docs say this sequential link is "not a requirement", but every image must match at least two others to be used. Images go into an upload queue and upload automatically. — [Immersal Mapper (Older)](https://developers.immersal.com/docs/mapsmapping/howtomap/immersal-mapper/)
- The SDK's native capture call is `CaptureImage(capture, captureSizeMax, pixels, width, height, channels, useMatching)`. It returns `CaptureInfo { captureSize; connected; }` and outputs PNG bytes ("A preallocated byte array for the captured PNG image"). This is the mechanism behind the "connected" feedback. — [Core.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/Core.cs)
- Older Mapper options:
  - "Capture RGB images": colour instead of grayscale. Files are larger but the mesh output gets colour textures, and "Visual positioning performance is not affected".
  - "Capture GPS coordinates": used to geo-align the map.
  - "Use tracker poses (beta)": uses ARKit/ARCore poses to speed up construction and lets unconnected areas join one map, at the cost of accuracy if the tracker drifts.
  — [Immersal Mapper (Older)](https://developers.immersal.com/docs/mapsmapping/howtomap/immersal-mapper/)
- Per-image metadata in the REST capture request: `run`, `index`, `anchor`, `fx, fy, ox, oy`, `px, py, pz`, `r00..r22` (3x3 rotation), `latitude, longitude, altitude`. The SDK also sends `deviceModel`. The image is a "Base64-encoded PNG image, 8-bit grayscale or 24-bit RGB". — [REST API: Capture Image](https://developers.immersal.com/docs/rest-api/); [REST.cs SDKImageRequest](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/REST/REST.cs)
- Intrinsics come from AR Foundation: `m_CameraManager.TryGetIntrinsics(out XRCameraIntrinsics intr)`, then focalLength.x/y and principalPoint.x/y. — [ARFoundationSupport.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/XR/Platforms/ARFoundationSupport.cs)
- Capture resolution in the SDK:
  - The `CameraResolution { Default, HD, FullHD, Max }` setting picks the closest CPU-image config (1280x720, 1920x1080, or the largest). Android defaults to FullHD and iOS to Default. A code comment says the Huawei AR Engine only supports 640x480 or 1440x1080. — [ARFoundationSupport.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/XR/Platforms/ARFoundationSupport.cs)
  - `ImmersalSDK` has "Downsample image to HD resolution", default `true`. — [ImmersalSDK.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/ImmersalSDK.cs)
  - Images go to the native code as 1 channel (GRAY8) or 3 (RGB24). — [ARFoundationSupport.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/XR/Platforms/ARFoundationSupport.cs)
- Recommended technique (official "How To Map"):
  - Aim for "even as much as 50% overlap" between images, or one third to one half of the image area.
  - The same feature point should appear in at least 3 images. The system requires at least 2.
  - Get at least 3 "different but similar viewpoints" of any object.
  - Avoid pure rotation from one spot ("No parallax ... the resulting map either fails or is inaccurate"). Capture further apart, or as many small "panoramas".
  - Rooms: "outside-in" mapping, walking the perimeter and looking across the room. Landscape or portrait are both allowed and can be mixed.
  - Split large indoor spaces into a map per room/area, or connect areas with an "image path".
  - Localization works best when map viewpoints resemble the viewpoints users will have.
  — [How To Map](https://developers.immersal.com/docs/mapsmapping/howtomap/)
- Environment limits stated:
  - Highly reflective surfaces create false features.
  - Large uniform-colour areas have no detectable features.
  - Low light makes features fuzzy and noisy.
  - Features on moving objects are bad.
  — [How To Map](https://developers.immersal.com/docs/mapsmapping/howtomap/)
- Image limits per map:
  - Free: 100. Pro: 500. Enterprise: no limit. — [Pricing](https://developers.immersal.com/docs/immersal-sdk/pricing/)
  - FAQ: "100 images is enough for up to 100-120m² indoor areas or even up to 200-500m² open outdoor areas". They mapped about 1,000,000 m² of Helsinki with 120+ maps aligned together. — [FAQ](https://developers.immersal.com/docs/immersal-sdk/faq/)
  - The REST `/status` example shows `"imageMax": 300 // workpace image capacity (images per map limit)`. This is an example value and differs from the tier figures above. — [REST API: Account Status](https://developers.immersal.com/docs/rest-api/)
  - Polycam pipeline: "Each map should take no more than 1400 images". — [Polycam pipeline](https://developers.immersal.com/docs/mapsmapping/advanced/polycam-pipeline/)
- Custom-image sample script: downsamples input to about 2 MP (`scaleFactor = sqrt(2000000 / mpix)`) and scales fx/fy/ox/oy by the same factor. It submits grayscale PNGs with 4 parallel uploads. — [Custom Images](https://developers.immersal.com/docs/mapsmapping/advanced/custom-images/)
- 360 and Polycam docs prefer photos over video because photos have "higher resolution" and avoid "motion blur". You can also capture densely in key areas and sparsely elsewhere, and the resulting map is "usually smaller in size yet superior in quality". Photo-mode advice in the Polycam pipeline: "Take a photo every certain distance (e.g., every two meters)". — [360 camera pipeline](https://developers.immersal.com/docs/mapsmapping/advanced/360-camera-pipeline/); [Polycam pipeline](https://developers.immersal.com/docs/mapsmapping/advanced/polycam-pipeline/)

### Inferences
- What the closed Mapper 2.0 Realtime mode uses as its trigger is not documented. The open sample's fixed 1 s timer is the only verifiable reference. A distance- or angle-gated trigger, plus the "connected to previous" match check, would be an eutopos improvement, not a copy of Immersal.
- Grayscale is enough for localization. RGB is only needed if you want a coloured or textured mesh. Eutopos could store RGB and derive grayscale.
- About 2 MP (HD to FullHD) is clearly Immersal's working resolution for both mapping and localization.

### Gaps
- No official numbers for capture distance to surfaces or lighting in lux. The guidance is qualitative only.
- The Mapper 2.0 Realtime interval and any motion or blur gating are undocumented. The app is closed and was deliberately not reverse engineered.
- Whether Mapper 2.0 uploads raw images (server construction) or an on-device-built map is not stated explicitly. The docs say "upload images to the server for map construction" for Manual mode. Realtime mode in the open sample builds on the device.

## Q2. REST API and map construction: endpoints, options, outputs, algorithm, limitations

### Takeaway
Workflow: `/clear` the workspace, POST each image to `/capture` (binary) or `/captureb64` with pose and intrinsics, then POST `/construct`. The construct options visible in docs and SDK are `preservePoses`, `featureCount` (1024), `featureCountMax` (8192), `featureType` (SDK default 2), `featureFilter`, `trackLengthMin` (2), `triangulationDistanceMax` (512 m), `windowSize`, `mapTrim`, `compressionLevel` and `dense` (1). There are four outputs: the `.bytes` localization map, a sparse `.ply` cloud, a dense triangle mesh `.ply`, and a textured mesh `.glb`. The docs describe the algorithm only as feature-point triangulation across views (SfM-style). The dense and texturing stage is unnamed.

### Cited Findings
- Endpoints:
  - `POST https://api.immersal.com/captureb64`: "Submit the image and metadata to the user's workspace. The camera pose should be submitted in a right-handed coordinate system and the rotation is submitted as a row matrix". If fx, fy, ox and oy are omitted, the image is treated as 360 equirectangular. Possible errors include `"image limit" //user image limit per map exceeded`.
  - `POST /capture`: binary body = JSON bytes + NUL byte + image bytes. Chunked, resumable uploads go through `/upload` with `hash` and `offset`.
  - `POST /construct`: starts a job. Returns `{id, size}` where size is the number of images.
  - `/restore`: brings a past map's images back into the workspace. "TIP: Restore multiple map's images without clearing workspace ... capturing multiple lighting conditions as separate maps and later combine them to a 'super map'".
  - `/fuse`: stitches up to 32 maps.
  - `/getposes`: returns poses of the images that connected. "Not all images necessarily connect."
  - `/sparse`, `/dense`, `/tex`: download the sparse cloud, dense output and textured mesh.
  - Job status is one of `"done" | "sparse" | "processing" | "failed" | "pending"`.
  — [REST API](https://developers.immersal.com/docs/rest-api/)
- `preservePoses` (bool, default False): "Uses submitted pose data to optimize map construction. Requires good quality pose data". — [REST API: Map Construct](https://developers.immersal.com/docs/rest-api/)
- Tuning parameters as documented:
  - `featureCount`: max kept per image, default 1024.
  - `featureCountMax`: max extracted, default 8192.
  - `featureFilter`: 0/1. Favours large, low-frequency features in grass or gravel-like scenes.
  - `trackLengthMin`: minimum images per feature, default 2, usually tuned between 2 and 5.
  - `triangulationDistanceMax`: default 512 m. The baseline should be about 5-10% of the target distance.
  - `dense`: default 1. "determines whether the job will generate a dense map and a 3D model ('.glb' file)". Can be disabled for Polycam, 360 or LiDAR inputs to speed things up.
  - Workflow: tune, then test with held-out test photos, then compare success rate against map size.
  — [Map Optimization](https://developers.immersal.com/docs/mapsmapping/advanced/mapoptimizationandcustomization/)
- SDK request struct `SDKConstructRequest { name, featureCount, featureType, preservePoses, windowSize, mapTrim, featureFilter, compressionLevel, dense }`. `JobConstructAsync` defaults are `featureCount = 1024, featureType = 2, windowSize = 0, preservePoses = false, mapTrim = false, featureFilter = 0, compressionLevel = 0, constructDense = true`. The semantics of `featureType`, `windowSize` and `mapTrim` are not documented anywhere I found. — [REST.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/REST/REST.cs); [RESTJobsAsync.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/REST/RESTJobsAsync.cs)
- Outputs: "The map file with .bytes extension ... used by our SDK for localization", "A sparse point cloud ... .ply", "A dense triangle mesh representation of the map as a .ply file" (screenshot captioned "Dense triangle mesh representation with vertex colors"), and "A textured triangle mesh ... .glb". SHA256 hashes are exposed for verification. — [Developer Portal](https://developers.immersal.com/docs/mapsmapping/developerportal/)
- Naming inconsistency: the REST doc calls `/dense` "Download Dense Point Cloud", while the portal calls the dense output a "dense triangle mesh ... .ply". — [REST API](https://developers.immersal.com/docs/rest-api/) vs [Developer Portal](https://developers.immersal.com/docs/mapsmapping/developerportal/)
- Algorithm as stated: "Map construction works by finding the same Feature Points in multiple images from different viewpoints and estimating the 3D structure of scene by triangulating those feature points." — [How To Map](https://developers.immersal.com/docs/mapsmapping/howtomap/)
- "Immersal map construction requires two elements as input: images and camera pose. Specifically, the camera pose is from device's SLAM." For a 360 camera, which has no SLAM, "The camera pose has to be estimated through Structure-from-Motion(SfM) approach" in third-party software such as Metashape. — [360 camera pipeline](https://developers.immersal.com/docs/mapsmapping/advanced/360-camera-pipeline/)
- Third-party notices in the SDK list OpenCV (Apache 2.0), libpng, LuaSocket (MIT) and libsodium (ISC). The repo ships `opencv_world4100.dll` (OpenCV 4.10). — [Third Party Notices.md](https://github.com/immersal/imdk-unity/blob/main/Third%20Party%20Notices.md)
- Documented limitations:
  - Reflective surfaces, uniform textureless areas, low light, moving objects and no-parallax captures. — [How To Map](https://developers.immersal.com/docs/mapsmapping/howtomap/)
  - A failed construction is "Most likely the uploaded images did not overlap". — [Immersal Mapper (Older)](https://developers.immersal.com/docs/mapsmapping/howtomap/immersal-mapper/)
  - The Polycam LiDAR range is under 5 m, but "Immersal can still use these images for map construction" beyond that range. — [Polycam pipeline](https://developers.immersal.com/docs/mapsmapping/advanced/polycam-pipeline/)

### Inferences
- The pipeline appears to be: feature extraction (OpenCV-based, about 8192 features per image), matching, then triangulation and bundle adjustment. Pose priors come from ARKit/ARCore, or are held fixed with `preservePoses`. After that, `trackLengthMin` filtering and keeping the top `featureCount` features per image produce the compact `.bytes` map. A separate optional "dense" stage (MVS plus meshing plus texturing) yields the `.ply` mesh and the `.glb`, and is clearly decoupled. The "sparse" job status means the localization map is done but the dense stage is not (or failed). This is inference from the parameter and status names. Immersal does not name its MVS or meshing method.
- No depth sensor is needed because dense geometry is computed from multi-view photos with known poses. The dense mesh is a by-product for content authoring, not something localization needs. For eutopos this maps to COLMAP/OpenMVS-style MVS + Poisson/Delaunay meshing + texturing as an optional, separate job.
- "RGB capture → coloured texture" implies texturing uses the uploaded images themselves. Grayscale uploads still produce geometry.

### Gaps
- No official description of the MVS, meshing or texturing algorithms, the mesh resolution, or processing times.
- No documented meaning for `featureType` (SDK default 2), `windowSize` or `mapTrim`.
- No official guidance on textureless hospital-style corridors beyond "uniform color ... can not be mapped".

## Q3. What the open-source imdk-unity repo reveals, and licence or REA status

### Takeaway
The C# layer is readable and confirms the request schemas, default construct parameters, the capture-resolution logic and the on-device realtime mapping API. All the real computer vision (capture/matching, map building, localization) is in proprietary native plugins. The repo has no LICENSE file, and its source headers say "All Rights Reserved", so REA was not used.

### Cited Findings
- The repo README says "Immersal SDK Core"; Unity 6000.x LTS / 2022.3 LTS, AR Foundation 5.1+; install via git URL. — [imdk-unity README](https://github.com/immersal/imdk-unity)
- The source header reads: "Copyright (C) 2026 Immersal Ltd. All Rights Reserved ... The Immersal SDK cannot be copied, distributed, or made available to third-parties for commercial purposes without written permission of Immersal Ltd." There is no LICENSE file in the tree; only `Third Party Notices.md`. — [RealtimeCaptureManager.cs](https://github.com/immersal/imdk-unity/blob/main/Samples~/Core/Scripts/Mapping/RealtimeCaptureManager.cs)
- The docs also have a Licenses page. Note that I only skimmed it. — [Licenses](https://developers.immersal.com/docs/immersal-sdk/licenses/)
- Native entry points declared in C#:
  - `icvCaptureImage` (returns PNG plus a `connected` flag)
  - `icvMapAddImage`, `icvMapPrepare`, `MapPointsGet`, `MapImageGetCount` (on-device mapping)
  - `icvLocalize(..., solverType, cameraRotation)`
  - `icvLocalizePrior(..., priorPos, priorScale, priorNNCountMin/Max, priorRadius, filterRadius)` (localization with a position prior)
  - ECEF/WGS84 conversions
  - Binaries: `poseplugin.aar` and `nativebindings.aar` (Android), and `opencv_world4100.dll`.
  — [Core.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/Core.cs)
- `JobCaptureAsync` maps `intrinsics (x, y, z, w)` to `fx, fy, ox, oy`, maps the `Matrix4x4 rotation` m00..m22 to r00..r22, and sends `deviceModel`. — [RESTJobsAsync.cs](https://github.com/immersal/imdk-unity/blob/main/Runtime/Scripts/REST/RESTJobsAsync.cs)
- Map metadata JSON samples ship with `sha256_dense`, and the sample maps include `-sparse.ply` and `.bytes` files. — [Samples~/Core/Map Data](https://github.com/immersal/imdk-unity/tree/main/Samples~/Core/Map%20Data)
- CHANGELOG 2.5.0 (2026-10-23): "Updated all native plugins to version 2.5.0". The repo was cloned at HEAD fba192e (9 Nov 2026). — [CHANGELOG.md](https://github.com/immersal/imdk-unity/blob/main/CHANGELOG.md)

### Inferences
- `icvLocalizePrior` suggests Immersal supports localization constrained by a prior position (for example from AR tracking or a floor), which is relevant to eutopos's global vs prior-based localization design.
- The on-device `MapAddImage` path shows Immersal can build a small map entirely on the phone. Server construction is the path for large maps.

### Gaps
- REA not used: no explicit licence permits analysis, and the native PosePlugin, OpenCV-bundled binaries and the Mapper app are proprietary. Their internals (feature type, matcher, BA, MVS) remain unknown.

## Q4. Official statements on scale / metric maps from AR poses

### Takeaway
Yes. Immersal says AR-tracker poses that share one `run` give the map its orientation and metric scale. With non-SLAM sources (photogrammetry or 360), the user must fix scale and Y-up before submitting and set `preservePoses=True`.

### Cited Findings
- "run: An integer for the current device tracking session. Images with the same parameter are in the same relative coordinate space and the camera pose for the images can be used to compute orientation and map scale. ... With ARKit, this should be incremented whenever tracking is lost or when the images are from different mapping sessions." — [Custom Images](https://developers.immersal.com/docs/mapsmapping/advanced/custom-images/)
- REST: `run` is the "Index for the active mapping session. Should be updated if the SLAM tracking is lost (session and local coordinates are reset)". It links ARKit `worldAlignment.gravity` (meaning gravity-aligned Y-up). — [REST API: Capture Image](https://developers.immersal.com/docs/rest-api/)
- Coordinate conventions:
  - Right-handed, forward = -Z.
  - Rotation is a 3x3 matrix. The Custom Images page calls it "column-major", while the REST page says "row matrix". This conflict is unresolved in the docs.
  - The image frame is "similar to OpenCV where the image up direction is the negative Y axis".
  — [Custom Images](https://developers.immersal.com/docs/mapsmapping/advanced/custom-images/); [REST API](https://developers.immersal.com/docs/rest-api/)
- Photogrammetry input: "You need to have the photogrammetry model in the correct metric scale, 1 unit = 1 meter. It's also good to have the model aligned so that the Y axis points up." The sample sets `preservePoses = True  # Map will match the photogrammetry software coordinates`. — [Custom Images](https://developers.immersal.com/docs/mapsmapping/advanced/custom-images/)
- 360/SfM: "The point cloud's default scale differs from the actual object scale". Fix it with markers of known dimension covering X/Y/Z, measured for example with the iOS LiDAR "Measure" app. — [360 camera pipeline](https://developers.immersal.com/docs/mapsmapping/advanced/360-camera-pipeline/)
- Polycam: enable "Loop closure" so poses are "more reliable ... than the original one from ARKit". The docs say "The original pose data from ARKit is no longer reliable, but after optimization, the errors can be corrected". — [Polycam pipeline](https://developers.immersal.com/docs/mapsmapping/advanced/polycam-pipeline/)

### Inferences
- With the default `preservePoses=False`, Immersal probably runs its own SfM and uses the per-`run` AR poses as priors or for a similarity alignment that recovers metric scale and gravity. With `preservePoses=True`, the AR or loop-closed poses are trusted more directly. This is inference from the wording "used to compute orientation and map scale" and "Uses submitted pose data to optimize". Eutopos's ARCore-posed photos (where SfM agreed with ARCore poses to about 10 cm in the 19 Nov spike) fit this model: SfM for geometry, then a Sim(3) alignment to the ARCore poses per run for scale and gravity.

### Gaps
- Immersal does not publish how scale is estimated (for example a Sim(3) fit or scale priors in BA), nor accuracy figures for scale error.
