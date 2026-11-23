# Photo-based capture best practices for indoor mapping and VPS (non-Immersal vendors + photogrammetry tools)

Research date: 2026-11-20. Primary sources only unless marked. "Fact" = stated by the cited source; "Inference" = my reasoning, listed separately. Vendor product claims are marked (marketing) where they are promotional rather than technical.

## Q1. Vendor capture instructions (MultiSet, Niantic/Scaniverse, Google ARCore, Polycam, RealityScan, Apple)

### Takeaway
No vendor in this list publishes a still-photo indoor workflow with numeric overlap for VPS mapping: MultiSet, Niantic and Google all capture via a continuous AR-tracked scan (video-like) and give only qualitative rules (1-5 m distance, both directions in corridors, vary angle, avoid blank walls/glass). The only hard numbers come from photogrammetry tools: about 70% overlap (Apple, RealityScan), under 50% risks failure (Apple), and at most 30 degrees viewpoint change between neighbours (RealityScan).

### Cited Findings
**MultiSet**
- App supports all ARKit iPhone/iPad and all ARCore Android devices; LiDAR is optional, and on LiDAR devices the scan also records depth "for a more accurate map" ([MultiSet Mapping Instruction](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)). An older MultiSet docs page (seen only as a search snippet) said the app supported only LiDAR iPhones/iPads, so non-LiDAR support appears to be newer ([search result, older docs path](https://docs.multiset.ai/basics/maps/mapping-instruction)).
- Capture distance 1-5 m: too close loses context, too far loses feature detail ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).
- Repeating the same viewpoint in one session does not improve accuracy; capture surfaces from different angles and distances ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).
- Corridors: "Capture the same corridor walking in both directions" to increase viewpoint diversity ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).
- Move slowly, continuously, at a consistent pace; if the mesh gets patchy, slow down and reorient to already-scanned features. Landscape orientation recommended; separate tilted passes for floor/ceiling ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).
- Multi-session: each new session must share visible features with the previous one, especially at doorways and transitions (no percentage given) ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).
- Avoid mirrors, glass, blank walls, moving objects in the centre of the frame; prefer textured walls, furniture, columns, patterned floors, fixed machinery ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).
- The page says nothing about photo vs video, loops, lighting, or area/duration limits ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).

**Niantic Spatial / Scaniverse (Lightship VPS)**
- A scan records high- and low-resolution images plus device pose; depth only "if your device has LiDAR". Scans up to five minutes; recording the full five minutes "does not automatically improve results" ([Niantic Scaniverse techniques](https://nianticspatial.com/docs/scaniverse/techniques/)).
- Room "overview scan": walk the perimeter in three passes (device level, tilted up, tilted down). Large areas: perimeter loop then parallel lattice passes; one clockwise and one counter-clockwise pass outdoors ([Niantic Scaniverse techniques](https://nianticspatial.com/docs/scaniverse/techniques/)).
- "Scan doorways and hallways thoroughly" because weak coverage there causes unstable alignment between rooms; scan staircases completely for multi-floor ([Niantic Scaniverse techniques](https://nianticspatial.com/docs/scaniverse/techniques/)).
- Avoid repetitive surfaces (blank walls, identical tiles), featureless ceilings/floors, reflective/transparent surfaces ([Niantic Scaniverse techniques](https://nianticspatial.com/docs/scaniverse/techniques/)).
- Lighting: localization "typically works well even when lighting conditions differ"; add scans only for large changes (day vs night, harsh sun) ([Niantic Scaniverse techniques](https://nianticspatial.com/docs/scaniverse/techniques/)).
- Older Lightship docs: private scans 60 s or less, new mesh every 60 s; Wayfarer scans over 1 min split into multiple meshes (search-snippet level, not fetched) ([Lightship ARDK 3.0 manage private scans](https://lightship.dev/docs/ardk/3.0/how-to/vps/manage_private_scans); [Lightship ARDK 3.2 Wayfarer](https://lightship.dev/docs/ardk/3.2/how-to/vps/install_and_use_niantic_wayfarer)). The Geospatial Browser/Scaniverse integration is retired in favour of Scaniverse Web ([Niantic Lightship Scaniverse](https://nianticspatial.com/docs/nsdk/how-to/vps/tooling/lightship_scaniverse/)).
- No separate non-LiDAR guidance on the techniques page ([Niantic Scaniverse techniques](https://nianticspatial.com/docs/scaniverse/techniques/)).

**Google ARCore**
- Cloud Anchors: the rear camera must map the environment "from different viewing angles and positions before the host call"; Cloud Anchors are "best used for room-scale AR experiences". No numbers on duration, distance, texture ([Google Cloud Anchors](https://developers.google.com/ar/develop/cloud-anchors)).
- Geospatial API VPS is built from a global point cloud derived from Street View imagery; indoors it relies on VPS coverage, and apps check coverage with `checkVpsAvailabilityAsync` ([ARCore Geospatial overview](https://developers.google.com/ar/develop/geospatial); [Check VPS availability](https://developers.google.com/ar/develop/java/geospatial/check-vps-availability)). There is no user capture workflow for Geospatial.

**Apple RealityKit Object Capture** (object-scale, but the clearest primary numbers)
- "Position sequential images so they have a 70% overlap or more. Anything less than 50% overlap ... may fail or result in a low-quality recreation" ([Apple: Capturing photographs for Object Capture](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)).
- Accepts any digital camera; depth data, if present, is used only to compute real-world size; without depth the model may need manual scaling ([Apple](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)).
- Avoid highly reflective, transparent, translucent, single-colour or very smooth surfaces; you can draw/paint on surfaces to add texture ([Apple](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)).
- Use diffuse light, avoid hard shadows/highlights; keep camera settings constant; on iPhone long-press for AE/AF Lock; highest resolution, RAW if possible ([Apple](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)).
- WWDC23: the iOS capture flow also collects LiDAR point cloud alongside RGB, improving coverage and density ([WWDC23 session 10191](https://developer.apple.com/videos/play/wwdc2023/10191)).
- RoomPlan: not researched in depth here; it is a LiDAR-only parametric room API (Inference from general knowledge, not verified in this session).

**Epic RealityScan (mobile) and RealityCapture**
- About 70% overlap in all directions; change viewpoint by no more than 30 degrees between neighbouring poses; every reconstructed point must be in at least two images; "Avoid taking shots from the same spot while only changing the camera angle" ([RealityScan: Photogrammetry Camera Movement](https://dev.epicgames.com/documentation/realityscan-mobile/Photogrammetry-Camera-Movement); [RealityScan Step-by-Step Guide](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide)).
- RealityCapture knowledge base (2017): "Do not limit the number of images" ([Epic forum KB](https://forums.unrealengine.com/t/knowledge-base-taking-pictures-for-photogrammetry/766690)); the full article body could not be fetched.

**Polycam**
- Space Mode scans rooms with LiDAR on Pro devices or non-LiDAR capture on standard iPhones; on non-LiDAR devices output is mesh only (search snippet) ([Polycam: Which capture mode](https://learn.poly.cam/hc/en-us/articles/48565771018772)).
- Interior object-mode guide (search snippet only, page returned 403): 70-75% overlap; at every corner shoot the wall straight-on, at 45 degrees, then 90 degrees ([Polycam interior scans in Object Mode](https://learn.poly.cam/hc/en-us/articles/48339214285844)). "XL Photogrammetry" uses photos from all 3 passes ([Polycam interior walkthrough blog](https://poly.cam/blog/high-resolution-interior-photogrammetry-full-walkthrough-polycam-tutorial)).
- A 250-photo limit is reported by a third-party museum guide, not confirmed as current ([Make: 3D scanning in museums](https://makezine.com/article/craft/fine-art/3d-scanning-in-museums)).

### Inferences
- Commercial VPS vendors (MultiSet, Niantic, Google) all rely on continuous AR-tracked capture, not discrete photos. A "photo mode ala Immersal" for VPS is therefore less common than video-style capture; Immersal is an outlier in documenting still-photo capture.
- Common denominator for corridors: walk both directions (MultiSet), multiple passes at different tilts (Niantic), heavy coverage at doorways/junctions (Niantic, MultiSet), stay 1-5 m from walls (MultiSet).

### Gaps
- No vendor gives a photo count per metre of corridor or an overlap percentage for VPS mapping.
- Polycam interior guide and RealityCapture KB bodies could not be fetched (403 / truncated); figures above are search-snippet level.
- Apple RoomPlan requirements not fetched.
- No vendor discusses glossy floors specifically (only mirrors/glass).

## Q2. Photogrammetry tool guidance (Metashape, COLMAP, RealityScan)

### Takeaway
Established tools agree: high overlap (60/80% aerial, about 70% close range), translate the camera rather than rotate in place, keep every point visible in 2-3+ images, avoid textureless/shiny surfaces, constant low-ISO sharp exposures. Metashape's "Interior" diagram explicitly shows cameras placed along the walls looking inward/across, not clustered rotations from the room centre.

### Cited Findings
- Metashape 2.0 manual, Ch. 2 Capturing scenarios (pp. 5-7): camera 5 MP or more; 50 mm equivalent best, 20-80 mm range; avoid ultra-wide and fisheye; lowest ISO; aperture high enough for depth of field; shutter not too slow to avoid blur; RAW to TIFF preferred because JPG compression "may induce unwanted noise" ([Agisoft Metashape 2.0 manual PDF](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- Metashape: "Avoid untextured, shiny, highly reflective or transparent objects"; consider constant lighting; avoid moving objects; "Avoid absolutely flat objects or scenes" ([Metashape 2.0 manual](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- Metashape aerial overlap: 60% side + 80% forward (80/90% for forests); close-range: "more than required is better than not enough"; geometry only reconstructed if seen from at least two cameras ([Metashape 2.0 manual](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- Metashape figure "Interior (Incorrect)" shows clusters of cameras rotating in place in the room; "Interior (Correct)" shows cameras distributed around the perimeter pointing into the room. "Facade (Incorrect)" is one spot rotating; "Correct" is parallel shots while moving along the facade (p. 7) ([Metashape 2.0 manual](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- Metashape: do not crop/resize/rotate images; photometric edits are fine; reliable EXIF matters for focal length initialisation (p. 7-8) ([Metashape 2.0 manual](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- COLMAP tutorial: "Capture images with good texture. Avoid completely texture-less images (e.g., a white wall or empty desk)"; similar illumination, avoid HDR scenes; "high visual overlap ... each object is seen in at least 3 images"; "Do not take images from the same location by only rotating the camera"; "more images are not necessarily better" ([COLMAP Tutorial](https://colmap.github.io/tutorial.html)).
- COLMAP FAQ: for weakly textured surfaces in dense reconstruction, higher input resolution and larger patch window may help; ALIKED features may help under limited overlap or drastic illumination change, SIFT assumes moderate-high overlap and similar illumination ([COLMAP FAQ](https://colmap.github.io/faq.html)).
- RealityScan: at most 30 degrees between neighbouring poses, about 70% overlap, avoid rotation from one spot ([RealityScan Camera Movement](https://dev.epicgames.com/documentation/realityscan-mobile/Photogrammetry-Camera-Movement)).
- Textureless mitigation: Apple suggests drawing/painting on surfaces to add texture ([Apple Object Capture](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)); MultiSet and Niantic say point the camera toward feature-rich areas instead ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md); [Niantic](https://nianticspatial.com/docs/scaniverse/techniques/)).

### Inferences
- For a corridor (two long parallel walls), the Metashape "Facade correct" pattern applies to each wall: translate parallel to the wall with oblique/straight views, then also shoot along the corridor axis. Pure rotation at junctions should be replaced by a few steps of translation.
- Phone main camera (about 24-26 mm equivalent) falls within Metashape's 20-80 mm range; the ultra-wide lens (about 13 mm) is outside it and should be avoided unless the camera model handles it.
- In a hospital corridor (painted walls, polished floor), adding temporary texture is usually not allowed; the practical mitigation is framing that always includes door frames, signage, fixtures, and junctions.

### Gaps
- No primary source gives an indoor-specific overlap percentage (Metashape gives only aerial numbers and qualitative close-range rules).
- Coded targets/markers for indoor alignment not researched in this pass.

## Q3. What is realistic indoors from a phone camera without depth

### Takeaway
Primary sources say photo-only reconstruction works on any camera but is fragile on blank, repetitive, or reflective surfaces and lacks metric scale unless depth or another reference is supplied. No vendor publishes accuracy numbers for non-LiDAR indoor capture, so expectations must come from own measurements.

### Cited Findings
- Apple: without depth data the model may need manual scaling ([Apple](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)).
- MultiSet: LiDAR adds depth "for a more accurate map"; no figure given for the difference ([MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).
- Polycam: Space Mode on non-LiDAR iPhones produces a mesh only (snippet) ([Polycam capture modes](https://learn.poly.cam/hc/en-us/articles/48565771018772)). Polycam's blog compares LiDAR vs photogrammetry (marketing/educational, not fetched) ([Polycam blog](https://poly.cam/blog/lidar-vs-photogrammetry-which-3d-scanning-method-is-right-for-you)).
- Metashape: reconstruction of flat, untextured, shiny scenes may be "very difficult or even impossible" (Restrictions, p. 8) ([Metashape 2.0 manual](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- COLMAP explicitly names "a white wall" as a texture-less failure case ([COLMAP Tutorial](https://colmap.github.io/tutorial.html)).

### Inferences
- With ARCore pose per photo (as in the eutopos capture app), scale and gravity come from ARCore VIO, which offsets the main non-LiDAR weakness (scale ambiguity). Remaining risks are blank walls, glossy floors, and repetitive doors; these hurt both SfM matching and later localization.
- Realistic expectation: a sparse/semi-dense point cloud good enough for localization along textured stretches, with holes or drift on blank wall segments; dense meshes of plain walls and floors will be noisy or missing.

### Gaps
- No vendor or tool publishes cm-level accuracy for phone-only indoor reconstruction; this needs project measurements.

## Q4. Evidence that photos beat video frames (blur, rolling shutter, compression)

### Takeaway
Evidence is mixed. Tool manuals favour sharp, uncompressed stills and warn about blur and JPG compression, and rolling-shutter error is well documented. But one peer-reviewed UAV study found video frames gave lower reprojection error than stills. No controlled study on codec compression for indoor phone capture was found.

### Cited Findings
- Metashape: shutter speed not too slow (blur); RAW/TIFF preferred over JPG due to compression noise ([Metashape 2.0 manual](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- Apple: highest resolution, RAW if possible, locked exposure/focus ([Apple](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)).
- Rolling shutter limits accuracy for fast-moving consumer cameras; a rolling-shutter camera model helps (Pix4D, ISPRS Annals 2016) ([ISPRS Annals III-3, 139, 2016](https://isprs-annals.copernicus.org/articles/III-3/139/2016/isprs-annals-III-3-139-2016.pdf)); accuracy gain observed at 8 m/s flights with the RS model ([Vautherin et al., FIG 2017](https://fig.net/resources/proceedings/fig_proceedings/fig2017/papers/ts02c/TS02C_vautherin_rutishauser_et_al_8517.pdf)).
- Counter-evidence: Rezvan, Rezagholi, Varshosaz (ISPRS Archives XLVIII-1-2024, pp. 573-578) report video frames vs frame images for UAV building modelling reduced reprojection error 16%, calibration residuals 36%, distortions up to 51%, processing time 27%. Dataset/camera details not in abstract ([ISPRS 2024](https://isprs-archives.copernicus.org/articles/XLVIII-1-2024/573/2024/)).
- Practitioner sources (not primary research): video frames are individually lower quality than stills and disabling digital stabilization avoids blur ([Pix-Pro blog](https://www.pix-pro.com/blog/video-photogrammetry)); "blurry photos are photogrammetry's worst enemy", video often has motion blur ([Make:](https://makezine.com/article/craft/fine-art/3d-scanning-in-museums)).
- Vendors that use video-like capture (Niantic, MultiSet) mitigate by telling users to move slowly and slow down in dark areas ([Niantic](https://nianticspatial.com/docs/scaniverse/techniques/); [MultiSet](https://docs.multiset.ai/fundamentals/maps/mapping-instruction.md)).

### Inferences
- Indoors, low light forces longer exposures, so walking video frames are more prone to motion blur than deliberate stills taken while pausing; this favours stills (or a blur-filtered keyframe selection) for corridor capture. The UAV result likely reflects denser coverage at constant speed in daylight, which does not transfer directly to dim corridors.

### Gaps
- No controlled study on video codec compression vs JPEG/RAW for reconstruction accuracy was found.
- No indoor phone study comparing stills vs video frames was found in this pass.
