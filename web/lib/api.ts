import type { Building } from "./buildings";
import type { Connector, ConnectorPoint } from "./mapset/connector";
import type { Content, Op } from "./mapset/content";
import type { Pose4, Vec3 } from "./mapset/pose";
import type { GridGeom, NavObjectData, NavParams } from "./navbake/types";
import type { BakeOutput } from "./navbake/bake";
export type { Building };

// size dan uploaded null: pekerjaan dari manage job (CLI), videonya tidak lewat unggahan.
export type Video = {
  name: string;
  role: "peta" | "uji";
  kind: "video" | "frames";
  size: number | null;
  uploaded: boolean | null;
  recorded_at?: string | null;
  received?: number | null;
  activity_at?: string | null;
};
export type AlignmentSummary = {
  status: "applied" | "skipped" | "failed";
  reason?: string;
  method?: "arcore_pose";
  scale?: number;
  matched_frames?: number;
  residual_median_m?: number;
  residual_max_m?: number;
  warnings?: string[];
};

export type FootprintMeta = {
  method: string;
  radius_m: number;
  cell_m: number;
  frame: "aligned_sfm" | "arcore_per_segment";
};

export type ScanReportRecording = {
  error?: string;
  source?: "arcore" | "video" | null;
  map_photos?: number | null;
  query_photos?: number | null;
  segments?: number | null;
  segments_reason?: string;
  duration_s?: number | null;
  duration_s_reason?: string;
  path_length_m?: number | null;
  path_length_m_reason?: string;
  footprint_m2?: number | null;
  footprint_m2_reason?: string;
  footprint?: FootprintMeta | null;
  footprint_upper_bound?: boolean;
  mean_speed_m_s?: number | null;
  mean_speed_m_s_reason?: string;
  tracking_losses?: number | null;
  tracking_losses_reason?: string;
  device_model?: string | null;
  device_model_reason?: string;
  height_range_m?: number | null;
  height_range_m_reason?: string;
  warnings?: string[];
};

export type ScanReportUpload = {
  role: string | null;
  kind: string;
  size_bytes: number;
  seconds: number;
  mbps: number | null;
};

export type ScanReportNetwork = {
  error?: string;
  uploads?: ScanReportUpload[] | null;
  uploads_reason?: string;
  total_bytes?: number | null;
  seconds?: number | null;
  mbps?: number | null;
};

export type ScanReportProcessing = {
  error?: string;
  queue_s?: number | null;
  queue_s_reason?: string;
  gpu_wait_s?: number | null;
  gpu_wait_s_reason?: string;
  total_s?: number | null;
  total_s_reason?: string;
  stage_seconds?: Record<string, number> | null;
  stage_seconds_reason?: string;
  map_stage_seconds?: Record<string, number> | null;
  env?: Record<string, unknown> | null;
};

export type ScanReportQuality = {
  error?: string;
  registered?: number | null;
  images?: number | null;
  points3d?: number | null;
  mean_reprojection_error_px?: number | null;
  mean_track_length?: number | null;
  mean_observations_per_image?: number | null;
  parts?: number | null;
  align?: {
    status: string | null;
    residual_median_m: number | null;
    residual_max_m: number | null;
    scale: number | null;
  } | null;
  gate?: {
    decision: string;
    reasons: { code: string; message: string }[];
    warnings?: GateReason[];
    queries: number;
    accepted: number;
  } | null;
  params?: Record<string, unknown> | null;
};

export type ScanReport = {
  version: number;
  computed_at?: string | null;
  error?: string;
  recording?: ScanReportRecording;
  network?: ScanReportNetwork;
  processing?: ScanReportProcessing;
  quality?: ScanReportQuality;
};

export type UsageGroup = {
  requests: number;
  ok_ratio: number | null;
  wall_s_p50: number | null;
  wall_s_p95: number | null;
  inliers_median: number | null;
  first_at: string | null;
  last_at: string | null;
};

export type Usage = {
  map_version: number | null;
  served: UsageGroup;
  candidate: UsageGroup;
};

export type GateReason = {
  code: string;
  message: string;
};

export type GateSummary = {
  decision: "publish" | "hold" | "reject";
  reasons: GateReason[];
  warnings?: GateReason[];
  queries: number;
  accepted: number;
};

export type Summary = {
  align?: AlignmentSummary;
  gate?: GateSummary;
  report?: ScanReport;
  run?: {
    map_images?: number;
    map_registered?: number;
    queries?: number;
    queries_localized?: number;
    t_map_s?: Record<string, number>; // detik per tahap peta (local_extract, pairs, match, reconstruction)
  };
  inspect?: {
    parts?: { label: string; frames: number; ranges: string[] }[];
    queries?: number;
    accepted?: number;
    min_inliers?: number;
  };
};
export type Job = {
  id: number;
  area_id: string;
  status: string;
  stage: string | null;
  created_by: string;
  videos: Video[];
  summary: Summary | null;
  error: string | null;
  map_version_id: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  has_preview?: boolean;
  stalled?: boolean;
};
export type Version = {
  id: number;
  area_id: string;
  building_id: number;
  building_name: string;
  navigation_ready: boolean;
  version: number;
  status: string;
  created_at: string;
  published_by: string | null;
  job_id: number | null;
  has_report: boolean;
  has_splat: boolean;
  splat_status: "queued" | "running" | "done" | "failed" | null;
  splat_stage: string | null;
  splat_error: string | null;
  splat_summary: {
    gaussians: number | null;
    psnr: number | null;
    ssim: number | null;
    lpips: number | null;
    train_seconds: number | null;
    built_at: string | null;
  } | null;
  mesh_status: "queued" | "running" | "done" | "failed" | null;
  mesh_stage: string | null;
  mesh_error: string | null;
  mesh_finished_at: string | null;
  mesh_stale: boolean;
  mesh_waiting_alignment: boolean;
  mesh_reason: "mesh_no_frames" | "mesh_waiting_alignment" | null;
};

export type SplatView = {
  name: string;
  center: [number, number, number];
  forward: [number, number, number];
};
export type SplatViews = {
  start: number;
  level_rotation_xyzw: [number, number, number, number];
  views: SplatView[];
};
export type SplatPlacement = {
  position: [number, number, number];
  rotation_xyzw: [number, number, number, number];
  scale: number;
};
export type ServiceStatus = {
  area_id: string | null;
  map_version: number | null;
  reloading: boolean;
  reload_error: string | null;
};
export type NewJob = {
  area_id: string;
  area_name: string;
  building_id?: number;
  videos: { name: string; role: "peta" | "uji"; size: number; kind?: Video["kind"] }[];
};
export type Me = {
  email: string;
  is_admin: boolean;
};
export type AppToken = {
  name: string;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export type StorageLocation = {
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  total_gb: number;
  used_gb: number;
  free_gb: number;
  percent: number;
};

/** Drive fisik yang memuat disk virtual WSL, dari umpan yang ditulis autodeploy.sh. Tidak ada kalau umpan belum ada. */
export type HostDisk = {
  mount: string;
  total_gb: number;
  used_gb: number;
  free_gb: number;
  percent: number;
  age_s: number;
  stale: boolean;
};

export type StorageDiagnostics = {
  maps: StorageLocation | null;
  data: StorageLocation | null;
  host?: HostDisk | null;
};

export type GpuTelemetry = {
  name: string | null;
  temperature_c: number | null;
  vram_used_mb: number | null;
  vram_total_mb: number | null;
};

export type SystemDiagnostics = {
  storage: StorageDiagnostics;
  gpu: GpuTelemetry | null;
  device: "cuda" | "cpu";
  uptime_s: number;
  area_id: string | null;
  map_version: number | null;
  reloading: boolean;
  reload_error: string | null;
};

// Sesuai validasi server di server/uploads.py (JobIn.area_id)
export const AREA_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export type ApiField = "area_id" | "area_name" | "videos";

const FIELD_LABELS: Record<string, string> = {
  area_id: "Area ID",
  area_name: "Area name",
  videos: "Videos",
};

type ApiIssue = {
  field: string;
  label: string;
  message: string;
  type: string;
};

/** Satu item 422 FastAPI menjadi pesan dan field asalnya. */
function parseIssue(item: unknown): ApiIssue | null {
  if (!item || typeof item !== "object") return null;
  const loc = Array.isArray((item as { loc?: unknown[] }).loc)
    ? (item as { loc: unknown[] }).loc
    : [];
  const field = loc.length > 0 ? String(loc[loc.length - 1]) : "";
  const label = FIELD_LABELS[field] ?? field;

  const type =
    typeof (item as { type?: unknown }).type === "string"
      ? (item as { type: string }).type
      : "";
  let message = "";
  if (type === "string_pattern_mismatch") {
    message = "has invalid characters or the wrong format";
  } else if (type === "string_too_long") {
    message = "is too long";
  } else if (type === "string_too_short") {
    message = "is too short";
  } else if (type === "missing") {
    message = "is required";
  } else if (
    typeof (item as { msg?: unknown }).msg === "string" &&
    (item as { msg: string }).msg
  ) {
    message = (item as { msg: string }).msg;
  }

  if (!message) return null;
  return { field, label, message, type };
}

export function formatApiError(detail: unknown, status: number): string {
  if (typeof detail === "string" && detail.trim().length > 0) {
    return detail;
  }
  // galat kalibrasi: {code, message}
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === "string" && message.trim().length > 0) return message;
  }
  if (Array.isArray(detail) && detail.length > 0) {
    const formatted = detail
      .map(parseIssue)
      .filter((issue): issue is ApiIssue => issue !== null)
      .map((issue) => (issue.label ? `${issue.label}: ${issue.message}` : issue.message));

    if (formatted.length > 0) {
      return formatted.join("; ");
    }
  }
  return `error ${status}`;
}

/** Pesan per field dari 422 FastAPI, tanpa label berkolon, siap dipasang di dekat kolom. */
export function fieldErrorsFromApi(detail: unknown): Partial<Record<ApiField, string>> {
  const fields: Partial<Record<ApiField, string>> = {};
  if (!Array.isArray(detail)) return fields;
  for (const item of detail) {
    const issue = parseIssue(item);
    if (!issue) continue;
    const field = issue.field;
    if (field === "area_id" || field === "area_name" || field === "videos") {
      fields[field] = fieldSentence(issue);
    }
  }
  return fields;
}

function fieldSentence(issue: ApiIssue): string {
  if (issue.type === "string_too_long") {
    if (issue.field === "area_id") return "Area ID is too long (maximum 40 characters).";
    if (issue.field === "area_name") return "Area name is too long (maximum 100 characters).";
  }
  if (issue.type === "string_too_short" || issue.type === "missing") {
    return `${issue.label} is required.`;
  }
  const sentence = issue.label ? `${issue.label} ${issue.message}` : issue.message;
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/** Galat HTTP dengan pesan yang sama seperti sebelumnya, plus pesan per field bila ada. */
export class ApiError extends Error {
  status: number;
  fields: Partial<Record<ApiField, string>>;
  code?: string; // kode galat mesin dari server (kalibrasi: too_few_reference, collinear, ...)

  constructor(
    message: string,
    status: number,
    fields: Partial<Record<ApiField, string>> = {},
    code?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.fields = fields;
    this.code = code;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, { ...init, headers: { "Content-Type": "application/json" } });
  } catch {
    // Sesi Cloudflare Access habis: permintaan diarahkan ke halaman login lain asal dan gagal.
    throw new ApiError("Cannot reach the server. If your login session expired, reload the page.", 0);
  }
  if (!r.ok) {
    let detail = `error ${r.status}`;
    let fields: Partial<Record<ApiField, string>> = {};
    let code: string | undefined;
    try {
      const body = await r.json();
      detail = formatApiError(body?.detail, r.status);
      fields = fieldErrorsFromApi(body?.detail);
      if (typeof body?.detail?.code === "string") code = body.detail.code;
    } catch {}
    throw new ApiError(detail, r.status, fields, code);
  }
  if (r.status === 204) return undefined as T; // DELETE tanpa isi
  return (await r.json()) as T;
}

export type HealthStatus = {
  status: "ok" | "no_map";
  area_id: string | null;
  map_version: number | null;
  map_images: number;
  device: string | null;
  aligned: boolean;
};

export type XY = [number, number];
export type NavNode = { id: string; x: number; y: number };
export type NavGraph = {
  frame: string;
  units: string;
  nodes: NavNode[];
  edges: [string, string][];
  targets: { node: string; name: string }[];
};
export type Room = { id: number; name: string; x: number; y: number };
export type EditKind = "add_edge" | "remove_edge" | "move_node";
export type RouteEdit = { id: number; kind: EditKind; a: XY; b: XY };
export type AreaGraph = {
  base: NavGraph;
  edits: RouteEdit[];
  rooms: Room[];
  draft: NavGraph;
  warnings: string[];
  unmatched_edits: number[];
  published_at: string | null;
};
export type StrokeMode = "paint" | "erase";
export type WalkableData = {
  cell_m: number;
  origin: XY;
  width: number;
  height: number;
  bits: string; // base64, row-major, LSB first, row 0 = lowest y
  walkable_cells: number;
  strokes: { id: number; mode: StrokeMode; radius: number; points_count: number }[];
  warnings: string[];
  source: "scan" | "mesh";
  revision: number;
  bake_state: "fresh" | "stale" | "missing" | null;
};
export type RouteResult =
  | { status: "ok"; points: XY[]; length_m: number }
  | { status: "unreachable" };

const area = (id: string) => `/api/areas/${encodeURIComponent(id)}`;
export const photoUrl = (id: string, [x, y]: XY) => `${area(id)}/photo?x=${x}&y=${y}`;

export const areaApi = {
  graph: (id: string) => call<AreaGraph>(`${area(id)}/graph`),
  addRoom: (id: string, room: Omit<Room, "id">) =>
    call<Room>(`${area(id)}/rooms`, { method: "POST", body: JSON.stringify(room) }),
  editRoom: (id: string, roomId: number, patch: Partial<Omit<Room, "id">>) =>
    call<Room>(`${area(id)}/rooms/${roomId}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteRoom: (id: string, roomId: number) => call<void>(`${area(id)}/rooms/${roomId}`, { method: "DELETE" }),
  walkable: (id: string) => call<WalkableData>(`${area(id)}/walkable`),
  route: (id: string, from: XY, roomId: number) =>
    call<RouteResult>(`${area(id)}/route`, { method: "POST", body: JSON.stringify({ from, room_id: roomId }) }),
  publish: (id: string) =>
    call<{ published_at: string; warnings: string[] }>(`${area(id)}/publish-graph`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
};

export type NavIsland = { cells: number; area_m2: number; center: XY };
export type RoomIssue = {
  room_id: number | null;
  name: string;
  kind: "far" | "disconnected";
  distance_m: number;
};
export type NavCheck = { warnings: string[]; islands: NavIsland[]; room_issues: RoomIssue[] };
export type NavSettings = {
  source: "scan" | "mesh";
  revision: number;
  floor_z_override: number | null;
  camera_z_median: number | null;
  params: NavParams;
  grid: GridGeom;
  mesh: { available: boolean; sha256: string | null };
};
export type NavObjectInput = Omit<NavObjectData, "id">;
export type NavGrid = BakeOutput["grid"];

export const navApi = {
  objects: (id: string) =>
    call<{ objects: NavObjectData[]; revision: number }>(`${area(id)}/nav-objects`),
  addObject: (id: string, o: NavObjectInput, revision: number) =>
    call<{ object: NavObjectData; revision: number }>(`${area(id)}/nav-objects`, {
      method: "POST",
      body: JSON.stringify({ ...o, revision }),
    }),
  editObject: (id: string, oid: number, patch: Partial<NavObjectInput>, revision: number) =>
    call<{ object: NavObjectData; revision: number }>(`${area(id)}/nav-objects/${oid}`, {
      method: "PATCH",
      body: JSON.stringify({ ...patch, revision }),
    }),
  deleteObject: (id: string, oid: number, revision: number) =>
    call<{ revision: number }>(`${area(id)}/nav-objects/${oid}?revision=${revision}`, {
      method: "DELETE",
    }),
  settings: (id: string) => call<NavSettings>(`${area(id)}/nav-settings`),
  editSettings: (
    id: string,
    patch: {
      revision: number;
      source?: "scan" | "mesh";
      floor_z_override?: number | null;
      params?: Partial<NavParams>;
    },
  ) =>
    call<NavSettings>(`${area(id)}/nav-settings`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  meshUrl: (id: string, sha: string | null = null) =>
    sha ? `${area(id)}/mesh.glb?sha=${encodeURIComponent(sha)}` : `${area(id)}/mesh.glb`,
  check: (id: string, grid: NavGrid) =>
    call<NavCheck>(`${area(id)}/walkable/check`, {
      method: "POST",
      body: JSON.stringify({ grid }),
    }),
  saveBake: (
    id: string,
    body: {
      grid: NavGrid;
      revision: number;
      mesh_sha256: string;
      settings: NavParams;
      recast_version: string;
      floor_z: number;
    },
  ) =>
    call<{ baked_at: string; warnings: string[]; islands: NavIsland[] }>(`${area(id)}/bake`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  published: (id: string) =>
    call<{ walkable: NavGrid | null; published_at: string | null }>(`${area(id)}/nav-published`),
};

export type CalRole = "reference" | "test";
export type CalPointIn = { point_id: string; x_m: number; y_m: number; role: CalRole };
export type CalRow = {
  point_id: string;
  role: CalRole;
  x_m: number;
  y_m: number;
  observed_x: number | null;
  observed_y: number | null;
  error_m: number | null;
};
export type CalStats = {
  reference_points: number;
  test_points: number;
  point_spread: number;
  scale: number;
  residual_median_m: number;
  residual_max_m: number;
  test_median_m: number | null;
  test_p90_m: number | null;
  test_max_m: number | null;
};
export type CalFit = { align: Record<string, unknown>; stats: CalStats; rows: CalRow[] };
export type CalImport = {
  accepted: number;
  rejected_low_inliers: string[];
  unknown_points: string[];
};
export type AlignmentRow = {
  id: number;
  status: "applied" | "superseded";
  source: "fit" | "revert";
  created_by: string;
  created_at: string;
  stats: Partial<CalStats>;
  scale: number;
};
export type ApplyResult = {
  alignment_id: number;
  republish_required: boolean;
  moved: { rooms: number; strokes: number; edits: number };
};

const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

export const calibrationApi = {
  createSet: (versionId: number, points: CalPointIn[], note?: string) =>
    call<{ id: number }>(`/api/versions/${versionId}/calibration`, post({ points, note })),
  importObservations: (setId: number, csv: string) =>
    call<CalImport>(`/api/calibration/${setId}/observations/import`, post({ csv })),
  fit: (setId: number) => call<CalFit>(`/api/calibration/${setId}/fit`, post({})),
  apply: (setId: number, base: number | null) =>
    call<ApplyResult>(`/api/calibration/${setId}/apply`, post({ base_alignment_id: base })),
  alignments: (versionId: number) =>
    call<AlignmentRow[]>(`/api/versions/${versionId}/alignments`),
  revert: (alignmentId: number, base: number | null) =>
    call<ApplyResult>(`/api/alignments/${alignmentId}/revert`, post({ base_alignment_id: base })),
};

export type Freshness = "ok" | "no_published_version" | "no_alignment" | "version_changed"
  | "alignment_changed" | "no_pose" | "reference_changed";
export type MapSetPose = Pose4 & {
  id: number;
  source: "origin" | "registration" | "manual" | "revert" | "stairs";
  status: "proposed" | "applied" | "superseded";
  map_version_id: number;
  stats: Record<string, unknown>;
  created_by: string;
  created_at: string;
  applied_at: string | null;
};
export type RegistrationFrame = { name: string; position_m: Vec3; residual_m: number | null; inlier: boolean };
export type Registration = {
  id: number;
  entry_id: number;
  map_version_id: number;
  status: "queued" | "running" | "done" | "failed";
  progress: number;
  error: string | null;
  summary: {
    target_area_id?: string | null;
    pairs?: number;
    inliers?: number;
    median_residual_m?: number | null;
    spread_m?: number;
    tilt_deg_median?: number | null;
    reasons?: string[];
    warnings?: string[];
    per_target?: unknown[];
    frames?: RegistrationFrame[];
    skipped?: { area_id: string; freshness: Freshness }[];
  };
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  result_pose_id: number | null;
};
export type MapSetEntry = {
  floor_id?: string | null;
  id: number;
  area_id: string;
  label: string;
  is_origin: boolean;
  revision: number;
  published_version: { id: number; version: number } | null;
  freshness: Freshness;
  applied: MapSetPose | null;
  proposed: MapSetPose | null;
  registration: Pick<Registration, "id" | "status" | "progress" | "error"> | null;
};
export type MapSetDetail = {
  managed?: boolean;
  id: number; slug: string; name: string; building_id: number; origin_area_id: string; entries: MapSetEntry[];
};
export type MapSetSummary = { id: number; slug: string; name: string; origin_area_id: string; entry_count: number };
export type MapSetGrid = Pick<WalkableData, "cell_m" | "origin" | "width" | "height" | "bits">;
export type MapSetNav = { connectors?: Connector[]; stair_guidance?: "text" | "arrows"; skipped: { area_id: string; label: string; reason: string }[] } & Record<string, unknown>;
export type MapSetAssets = {
  map_version_id: number | null;
  mesh: { available: boolean; sha256: string | null };
  floor_z: number | null;
  rooms: Room[];
  objects: NavObjectData[];
  walkable: (MapSetGrid & { targets?: { id: string; name: string; x: number; y: number }[] }) | null;
};
export type AreaMapSet = { managed?: boolean; floor_id?: string | null; id: number; slug: string; name: string; entry_id: number; is_origin: boolean };
export type StairScan = {
  job_id: number;
  area_id: string;
  status: "done" | "failed";
  created_at: string;
  frames: number;
  rise_m: number;
};
export type StairScanSide = { entry_id: number; matched: number; agreed: number };
export type StairScanResult = {
  job_id: number;
  status: "ok" | "no_level_change" | "floor_not_recognized" | "tracking_lost" | "no_crossing";
  rise_m: number | null;
  floor_id?: string;
  upper: StairScanSide | null;
  lower: StairScanSide | null;
  offset: [number, number, number] | null;
};
export type StairSummary = {
  reference_floor_id?: string;
  rise_m?: number | null;
  scans?: StairScanResult[];
  entry_id?: number | null;
  pose?: Pose4 | null;
  current_offset?: [number, number, number] | null;
  connector?: ConnectorPoint[] | null;
  trace?: Vec3[];
  warnings?: string[];
  message?: string;
};
export type StairSurvey = {
  id: number;
  status: "queued" | "running" | "done" | "failed";
  progress: number;
  error: string | null;
  upper_floor_id: string;
  lower_floor_id: string;
  job_ids: number[];
  result_pose_id: number | null;
  summary: StairSummary;
  map_set_id?: number;
  created_by?: string;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
};

const mapset = (id: number) => `/api/map-sets/${id}`;
const mapsetBuilding = (id: number) => `/api/buildings/${id}/map-sets`;
const mapsetEntry = (id: number) => `/api/map-set-entries/${id}`;
const mapsetPose = (id: number) => `/api/map-set-poses/${id}`;
export const mapsetApi = {
  nav: (id: number) => call<MapSetNav>(`${mapset(id)}/nav`),
  list: (buildingId: number) => call<MapSetSummary[]>(mapsetBuilding(buildingId)),
  create: (buildingId: number, body: { slug: string; name: string; origin_area_id: string; origin_label: string }) =>
    call<MapSetDetail>(mapsetBuilding(buildingId), post(body)),
  get: (id: number) => call<MapSetDetail>(mapset(id)),
  remove: (id: number) => call<void>(mapset(id), { method: "DELETE" }),
  addEntry: (id: number, body: { area_id: string; label: string; floor_id?: string }) =>
    call<MapSetEntry>(`${mapset(id)}/entries`, post(body)),
  renameEntry: (entryId: number, label: string) =>
    call<MapSetEntry>(mapsetEntry(entryId), { method: "PATCH", body: JSON.stringify({ label }) }),
  removeEntry: (entryId: number) => call<void>(mapsetEntry(entryId), { method: "DELETE" }),
  savePose: (entryId: number, pose: Pose4, revision: number) => call<MapSetEntry>(`${mapsetEntry(entryId)}/pose`, {
    method: "PUT", body: JSON.stringify({ ...pose, revision }),
  }),
  poses: (entryId: number) => call<MapSetPose[]>(`${mapsetEntry(entryId)}/poses`),
  assets: (entryId: number, signal?: AbortSignal) =>
    call<MapSetAssets>(`${mapsetEntry(entryId)}/assets`, signal ? { signal } : undefined),
  meshUrl: (entryId: number, versionId: number, sha: string) =>
    `${mapsetEntry(entryId)}/mesh.glb?version_id=${versionId}&sha=${encodeURIComponent(sha)}`,
  applyPose: (poseId: number, revision: number) => call<MapSetEntry>(`${mapsetPose(poseId)}/apply`, post({ revision })),
  revertPose: (poseId: number, revision: number) => call<MapSetEntry>(`${mapsetPose(poseId)}/revert`, post({ revision })),
  register: (entryId: number, mapVersionId?: number) =>
    call<Registration>(`${mapsetEntry(entryId)}/register`, post({ map_version_id: mapVersionId })),
  registration: (entryId: number) => call<Registration | null>(`${mapsetEntry(entryId)}/registration`),
  switchOrigin: (entryId: number, mapVersionId: number, revision: number) =>
    call<{ entry: MapSetEntry; reload: "not_needed" | "started"; warning: string | null }>(
      `${mapsetEntry(entryId)}/origin-version`, post({ map_version_id: mapVersionId, revision }),
    ),
  areaMapSet: (areaId: string) => call<AreaMapSet | null>(`${area(areaId)}/map-set`),
  stairScans: (id: number) => call<StairScan[]>(`${mapset(id)}/stair-scans`),
  createStairSurvey: (id: number, body: { upper_floor_id: string; lower_floor_id: string; job_ids: number[] }) =>
    call<StairSurvey>(`${mapset(id)}/stair-surveys`, post(body)),
  latestStairSurvey: (id: number) => call<StairSurvey | null>(`${mapset(id)}/stair-surveys/latest`),
};

export const api = {
  me: () => call<Me>("/api/me"),
  appTokens: () => call<AppToken[]>("/api/app-tokens"),
  createAppToken: (name: string) => call<{ name: string; token: string }>("/api/app-tokens", post({ name })),
  revokeAppToken: (name: string) =>
    call<{ name: string; revoked: true }>(`/api/app-tokens/${encodeURIComponent(name)}`, { method: "DELETE" }),
  buildings: () => call<Building[]>("/api/buildings"),
  createBuilding: (body: { slug: string; name: string }) =>
    call<Building>("/api/buildings", post(body)),
  jobs: () => call<Job[]>("/api/jobs"),
  job: (id: number) => call<Job>(`/api/jobs/${id}`),
  jobUsage: (id: number) => call<Usage>(`/api/jobs/${id}/usage`),
  createJob: (body: NewJob) => call<Job>("/api/jobs", { method: "POST", body: JSON.stringify(body) }),
  deleteJob: (id: number) => call<{ status: string }>(`/api/jobs/${id}`, { method: "DELETE" }),
  deleteVersion: (id: number) =>
    call<{ status: string; job_id?: number }>(`/api/versions/${id}`, { method: "DELETE" }),
  versions: () => call<Version[]>("/api/versions"),
  splatPlacement: (versionId: number) =>
    call<SplatPlacement>(`/api/versions/${versionId}/splat/placement`),
  splatViews: (versionId: number) =>
    call<SplatViews>(`/api/versions/${versionId}/splat/views`),
  rebuildSplat: (id: number) =>
    call<{ status: string }>(`/api/versions/${id}/splat/rebuild`, post({})),
  rebuildMesh: (id: number) =>
    call<{ status: string }>(`/api/versions/${id}/mesh/rebuild`, post({})),
  publish: (id: number) =>
    call<{ version: Version; reload: "started" | "other_area" }>(`/api/versions/${id}/publish`, {
      method: "POST",
    }),
  service: () => call<ServiceStatus>("/api/service"),
  system: () => call<SystemDiagnostics>("/api/system"),
  health: () => call<HealthStatus>("/health"),
};

// Peran video di API tetap peta/uji (kontrak data); yang ditampilkan bahasa Inggris.
export const ROLE: Record<string, string> = { peta: "map", uji: "test" };

export const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

const dtfMap = new Map<string, Intl.DateTimeFormat>();

function getDtf(locale?: string): Intl.DateTimeFormat {
  const loc = locale === "id" ? "id-ID" : locale === "en" ? "en-US" : locale ?? "id-ID";
  let formatter = dtfMap.get(loc);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(loc, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfMap.set(loc, formatter);
  }
  return formatter;
}

export function formatDate(iso: string | null | undefined, locale?: string): string {
  if (!iso) return "-";
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "-";
    return getDtf(locale).format(d);
  } catch {
    return "-";
  }
}

export function formatDuration(
  started: string | null | undefined,
  finished: string | null | undefined,
  options?: { isRunning?: boolean; nowMs?: number }
): string {
  if (!started) return "-";
  if (!finished && !options?.isRunning) return "-";
  try {
    const s = new Date(started).getTime();
    if (isNaN(s)) return "-";
    const f = finished ? new Date(finished).getTime() : (options?.nowMs ?? Date.now());
    if (isNaN(f) || f < s) return "-";
    const totalSec = Math.floor((f - s) / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;
    if (h > 0) return `${h}h ${m}m ${sec}s`;
    if (m > 0) return `${m}m ${sec}s`;
    return `${sec}s`;
  } catch {
    return "-";
  }
}

export function formatRelativeTime(
  iso: string | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!iso) return "-";
  try {
    const t = new Date(iso).getTime();
    if (isNaN(t)) return "-";
    const diffSec = Math.max(0, Math.floor((nowMs - t) / 1000));
    if (diffSec < 60) return `${diffSec}s`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `${diffHours}h`;
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}d`;
  } catch {
    return "-";
  }
}

export type ContentMember = {
  entry_id: number; area_id: string; label: string; floor_id: string | null;
  pose: Pose4 | null; pose_id: number | null; version_id: number | null;
  mesh_sha256: string | null; floor_z: number | null; usable: boolean; reason: string | null;
};
export type Publication = {
  id: number; content_revision: number; active: boolean; published_by: string; published_at: string;
};
export type ImportReport = {
  pois: number; objects: number; merged: string[]; renamed: { from: string; to: string }[];
  skipped: { name: string; reason: string }[];
};
export type ContentData = Content & {
  stair_guidance: "text" | "arrows";
  managed: boolean; params: NavParams; members: ContentMember[]; publications: Publication[];
  setup: null | {
    floors: { name: string; entry_ids: number[]; floor_z: number }[]; unplaced: number[];
    counts: { pois: number; objects: number }; published: { floors: number; pois: number; objects: number };
  };
};
export type SetupFloor = { id: string; name: string; order_index: number; entry_ids: number[] };
export type Assignment = { op: "assign"; entry_id: number; floor_id: string | null; import_content: boolean };
export type ContentIssue = {
  connector_id?: string; slope_deg?: number;
  kind: string; floor_id: string | null; other_floor_id?: string; area_id?: string; reason?: string; target_id?: string;
  name?: string; distance_m?: number; x?: number; y?: number; area_m2?: number;
};
export type ContentCheck = { blocking: ContentIssue[]; warnings: ContentIssue[] };
export type FloorInput = {
  floor_id: string; floor_z: number | null; grid: NavGrid | null;
  members: Pick<ContentMember, "entry_id" | "version_id" | "pose_id" | "mesh_sha256" | "floor_z">[];
};

const contentPath = (id: number) => `${mapset(id)}/content`;
export const mapsetContentApi = {
  get: (id: number) => call<ContentData>(contentPath(id)),
  setup: (id: number, revision: number, floors: SetupFloor[]) =>
    call<ContentData & { import: Record<string, ImportReport> }>(`${contentPath(id)}/setup`, post({ revision, floors })),
  ops: (id: number, revision: number, ops: (Op | Assignment)[]) =>
    call<{ revision: number }>(`${contentPath(id)}/ops`, post({ revision, ops })),
  check: (id: number, revision: number, floors: FloorInput[]) =>
    call<ContentCheck>(`${contentPath(id)}/check`, post({ revision, floors })),
  publish: (id: number, revision: number, floors: FloorInput[]) =>
    call<{ publication: Publication; warnings: ContentIssue[] }>(`${contentPath(id)}/publish`, post({ revision, floors })),
  revert: (id: number, revision: number, publication_id: number) =>
    call<{ publication: Publication }>(`${contentPath(id)}/revert`, post({ revision, publication_id })),
  clear: (id: number, revision: number) => call<void>(contentPath(id), {
    method: "DELETE", body: JSON.stringify({ revision }),
  }),
  setStairGuidance: (id: number, mode: "text" | "arrows") =>
    call<{ stair_guidance: "text" | "arrows" }>(`${mapset(id)}/stair-guidance`, {
      method: "PUT", body: JSON.stringify({ mode }),
    }),
};
