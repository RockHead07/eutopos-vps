"""Model data peta: area, versi petanya (spesifikasi bagian 4), dan antrean pekerjaan bangun peta.

Setiap area punya versi peta berurutan. Paling banyak satu versi berstatus "published" per area,
dijaga indeks unik parsial di database, sehingga "versi aktif" tidak bisa ganda walau ada dua
proses yang menerbitkan bersamaan.
"""

import os
from datetime import UTC, datetime
from functools import lru_cache
from typing import Annotated, Literal

from fastapi import Depends, HTTPException
from sqlalchemy import JSON, Boolean, Column, DateTime, Index, UniqueConstraint, false, func, text
from sqlmodel import Field, Session, SQLModel, create_engine, select

Status = Literal["candidate", "ready", "published", "rejected", "retired"]


DEFAULT_ORG_SLUG = "default"
DEFAULT_ORG_NAME = "Organisasi bawaan"
DEFAULT_BUILDING_SLUG = "hcm"
DEFAULT_BUILDING_NAME = "HCM"


class Organization(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    slug: str = Field(unique=True, index=True)
    name: str


class Building(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("org_id", "slug"),)

    id: int | None = Field(default=None, primary_key=True)
    org_id: int = Field(foreign_key="organization.id", index=True)
    slug: str = Field(index=True)
    name: str


class Area(SQLModel, table=True):
    id: str = Field(primary_key=True)  # slug, misalnya "floor10"
    building_id: int = Field(default=None, foreign_key="building.id", nullable=False, index=True)
    name: str


class MapVersion(SQLModel, table=True):
    __tablename__ = "map_version"
    __table_args__ = (
        UniqueConstraint("area_id", "version"),
        Index(
            "one_published_per_area",
            "area_id",
            unique=True,
            postgresql_where=text("status = 'published'"),
            sqlite_where=text("status = 'published'"),
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    area_id: str = Field(foreign_key="area.id", index=True)
    version: int  # nomor urut per area, mulai 1
    path: str  # folder --out spike/run.py, dilihat dari dalam container
    status: str = "candidate"
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    published_by: str | None = None  # email dari JWT Access, null untuk versi lewat CLI


class MapJob(SQLModel, table=True):
    """Satu pekerjaan bangun peta (spesifikasi web-upload bagian 5)."""

    __tablename__ = "map_job"

    id: int | None = Field(default=None, primary_key=True)
    area_id: str = Field(foreign_key="area.id", index=True)
    created_by: str
    status: str = "uploading"  # uploading, queued, running, done, failed
    stage: str | None = None  # tahap aktif, atau tahap tempat gagal
    videos: list[dict] = Field(default_factory=list, sa_type=JSON)
    summary: dict | None = Field(default=None, sa_type=JSON)
    error: str | None = None
    map_version_id: int | None = Field(default=None, foreign_key="map_version.id")
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    started_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    finished_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class SplatJob(SQLModel, table=True):
    """Satu pekerjaan splat per versi peta, terpisah dari pekerjaan bangun peta."""

    __tablename__ = "splat_job"

    id: int | None = Field(default=None, primary_key=True)
    # CASCADE: versi dihapus lewat maps_api (versi CLI) dan worker.purge; satu pemilik, di DB.
    map_version_id: int = Field(foreign_key="map_version.id", ondelete="CASCADE", unique=True)
    status: str = "queued"
    stage: str | None = None
    params: dict = Field(
        default_factory=lambda: {"steps": 30000, "min_opacity": 0.02}, sa_type=JSON
    )
    summary: dict | None = Field(default=None, sa_type=JSON)
    error: str | None = None
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    started_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    finished_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class MeshJob(SQLModel, table=True):
    """Satu pekerjaan mesh per versi peta, terpisah dari pekerjaan bangun peta."""

    __tablename__ = "mesh_job"

    id: int | None = Field(default=None, primary_key=True)
    # CASCADE: versi dihapus lewat maps_api (versi CLI) dan worker.purge; satu pemilik, di DB.
    map_version_id: int = Field(foreign_key="map_version.id", ondelete="CASCADE", unique=True)
    status: str = "queued"
    stage: str | None = None
    align_hash: str | None = Field(default=None)
    summary: dict | None = Field(default=None, sa_type=JSON)
    error: str | None = None
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    started_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    finished_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class Room(SQLModel, table=True):
    """Ruangan yang ditaruh staf di dashboard, posisi di kerangka gedung G (spek 2026-10-21 5b)."""

    __table_args__ = (UniqueConstraint("area_id", "name"),)

    id: int | None = Field(default=None, primary_key=True)
    area_id: str = Field(foreign_key="area.id", index=True)
    name: str
    x: float
    y: float
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class RouteEdit(SQLModel, table=True):
    """Koreksi graf rute dengan koordinat G, supaya bertahan saat graf dasar dibuat ulang."""

    __tablename__ = "route_edit"

    id: int | None = Field(default=None, primary_key=True)
    area_id: str = Field(foreign_key="area.id", index=True)
    kind: str  # add_edge, remove_edge, move_node
    ax: float
    ay: float
    bx: float
    by: float
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class WalkableStroke(SQLModel, table=True):
    """Goresan kuas area walkable (paint atau erase), dalam koordinat G; urut `id`."""

    __tablename__ = "walkable_stroke"

    id: int | None = Field(default=None, primary_key=True)
    area_id: str = Field(foreign_key="area.id", index=True)
    mode: str  # paint atau erase
    radius: float
    points: list = Field(sa_type=JSON)
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class LocalizeRequest(SQLModel, table=True):
    """Satu permintaan /localize (roadmap M1-6). Tanpa gambar, tanpa pose, tanpa identitas."""

    __tablename__ = "localize_request"

    id: int | None = Field(default=None, primary_key=True)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True), index=True
    )
    result: str  # ok, failed (200), rejected (4xx/503), error (500)
    http_status: int
    candidate: bool = Field(
        default=False, sa_column=Column(Boolean, nullable=False, server_default=false())
    )
    reason: str | None = None  # alasan penolakan
    area_id: str | None = None
    map_version: int | None = None
    inliers: int | None = None
    correspondences: int | None = None
    intrinsics_source: str | None = None
    t_s: dict | None = Field(default=None, sa_type=JSON)  # waktu per tahap di Localizer
    wall_s: float | None = None  # seluruh permintaan: decode, antre kunci, lokalisasi
    image_w: int | None = None
    image_h: int | None = None


class AppToken(SQLModel, table=True):
    __tablename__ = "app_token"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(unique=True, index=True)
    token_hash: str = Field(unique=True, index=True)
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    last_used_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    revoked_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class CalibrationSet(SQLModel, table=True):
    """Satu sesi kalibrasi: titik acuan dan uji berkoordinat meter, milik satu versi peta."""

    __tablename__ = "calibration_set"

    id: int | None = Field(default=None, primary_key=True)
    area_id: str = Field(foreign_key="area.id", index=True)
    map_version_id: int = Field(foreign_key="map_version.id")
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    note: str | None = None


class CalibrationPoint(SQLModel, table=True):
    """Titik ukur di G (meter). role: reference menaksir Sim3, test hanya menilai."""

    __tablename__ = "calibration_point"
    __table_args__ = (UniqueConstraint("set_id", "point_id"),)

    id: int | None = Field(default=None, primary_key=True)
    set_id: int = Field(foreign_key="calibration_set.id", index=True)
    point_id: str
    x_m: float
    y_m: float
    role: str  # reference atau test


class CalibrationObservation(SQLModel, table=True):
    """Satu hasil lokalisasi di titik ukur: pusat kamera di kerangka model, bukan di G."""

    __tablename__ = "calibration_observation"

    id: int | None = Field(default=None, primary_key=True)
    set_id: int = Field(foreign_key="calibration_set.id", index=True)
    point_id: str
    model_xyz: list = Field(sa_type=JSON)
    inliers: int
    heading_deg: float | None = None
    source: str  # import (results.csv); jalur lain menyusul
    query: str | None = None
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class Alignment(SQLModel, table=True):
    """Riwayat penyelarasan sebuah versi peta; paling baru berstatus applied = isi align.json."""

    # Dua admin yang menerapkan bersamaan: yang kedua ditolak database, bukan dua "applied".
    __table_args__ = (
        Index(
            "one_applied_per_version",
            "map_version_id",
            unique=True,
            postgresql_where=text("status = 'applied'"),
            sqlite_where=text("status = 'applied'"),
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    map_version_id: int = Field(foreign_key="map_version.id", index=True)
    set_id: int | None = Field(default=None, foreign_key="calibration_set.id")
    params: dict = Field(sa_type=JSON)  # isi align.json
    stats: dict = Field(sa_type=JSON)
    status: str  # applied atau superseded
    source: str  # fit atau revert
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    applied_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class PublishedGraph(SQLModel, table=True):
    """navgraph.json terbit per area; /navgraph membacanya lebih dulu daripada berkas di /maps."""

    __tablename__ = "published_graph"

    area_id: str = Field(foreign_key="area.id", primary_key=True)
    graph: dict = Field(sa_type=JSON)
    walkable: dict | None = Field(default=None, sa_type=JSON)  # grid siap pakai + targets
    published_by: str
    published_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class NavObject(SQLModel, table=True):
    """Objek primitif navigasi 3D di kerangka gedung G milik satu area."""

    __tablename__ = "nav_object"

    id: int | None = Field(default=None, primary_key=True)
    area_id: str = Field(foreign_key="area.id", index=True)
    name: str
    shape: str  # plane atau box
    role: str  # walkable, obstacle, no_walk, ignore, atau none
    occluder: bool = False
    cx: float
    cy: float
    cz: float
    sx: float
    sy: float
    sz: float
    yaw_deg: float
    created_by: str
    updated_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class AreaNav(SQLModel, table=True):
    """Pengaturan sumber walkable, revisi optimistik, dan parameter bake Recast per area."""

    __tablename__ = "area_nav"

    area_id: str = Field(foreign_key="area.id", primary_key=True)
    walkable_source: str = "scan"
    nav_revision: int = 0
    floor_z_override: float | None = None
    agent_radius_m: float = 0.2
    agent_height_m: float = 1.8
    step_height_m: float = 0.10
    max_slope_deg: float = 15.0
    cell_height_m: float = 0.05


class NavBake(SQLModel, table=True):
    """Draf hasil bake walkable terbaru beserta metadata untuk satu area."""

    __tablename__ = "nav_bake"

    area_id: str = Field(foreign_key="area.id", primary_key=True)
    grid: dict = Field(sa_type=JSON)
    nav_revision: int
    mesh_sha256: str
    settings: dict = Field(sa_type=JSON)
    recast_version: str
    floor_z: float
    baked_by: str
    baked_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class MapSet(SQLModel, table=True):
    """Sekumpulan area dengan kerangka metrik milik area induk."""

    __tablename__ = "map_set"
    __table_args__ = (UniqueConstraint("building_id", "slug"),)

    id: int | None = Field(default=None, primary_key=True)
    building_id: int = Field(foreign_key="building.id", index=True)
    slug: str
    name: str
    origin_area_id: str = Field(foreign_key="area.id")
    stair_guidance: str = Field(default="text", sa_column_kwargs={"server_default": "text"})
    content_revision: int = Field(default=0, sa_column_kwargs={"server_default": text("0")})
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class MapSetEntry(SQLModel, table=True):
    __tablename__ = "map_set_entry"

    id: int | None = Field(default=None, primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE")
    area_id: str = Field(foreign_key="area.id", unique=True)
    label: str
    floor_id: str | None = Field(default=None, foreign_key="map_set_floor.id")
    revision: int = 0
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class MapSetFloor(SQLModel, table=True):
    __tablename__ = "map_set_floor"

    id: str = Field(primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE")
    name: str
    order_index: int
    floor_z: float | None = None


class MapSetConnector(SQLModel, table=True):
    __tablename__ = "map_set_connector"

    id: str = Field(primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE")
    name: str
    kind: str
    points: list[dict] = Field(sa_type=JSON)


class MapSetPoi(SQLModel, table=True):
    __tablename__ = "map_set_poi"

    id: str = Field(primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE")
    floor_id: str = Field(foreign_key="map_set_floor.id")
    name: str
    category: str
    aliases: list[str] = Field(sa_type=JSON)
    x: float
    y: float
    featured: bool = Field(
        default=False, sa_column=Column(Boolean, nullable=False, server_default=false())
    )


class MapSetObject(SQLModel, table=True):
    __tablename__ = "map_set_object"

    id: str = Field(primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE")
    floor_id: str = Field(foreign_key="map_set_floor.id")
    name: str
    shape: str
    role: str
    occluder: bool = False
    cx: float
    cy: float
    cz: float
    sx: float
    sy: float
    sz: float
    yaw_deg: float


class MapSetPublication(SQLModel, table=True):
    __tablename__ = "map_set_publication"
    __table_args__ = (
        Index(
            "one_active_publication_per_set",
            "map_set_id",
            unique=True,
            postgresql_where=text("active"),
            sqlite_where=text("active"),
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE")
    content_revision: int
    payload: dict = Field(sa_type=JSON)
    active: bool
    published_by: str
    published_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


class MapSetPose(SQLModel, table=True):
    """Riwayat pose 4-DoF dalam kerangka MapSet."""

    __tablename__ = "map_set_pose"
    __table_args__ = (
        Index(
            "one_applied_pose_per_entry",
            "entry_id",
            unique=True,
            postgresql_where=text("status = 'applied'"),
            sqlite_where=text("status = 'applied'"),
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    entry_id: int = Field(foreign_key="map_set_entry.id", ondelete="CASCADE", index=True)
    tx: float
    ty: float
    tz: float
    yaw_deg: float
    map_version_id: int = Field(foreign_key="map_version.id", ondelete="CASCADE")
    align_hash: str
    source: str
    status: str
    stats: dict = Field(default_factory=dict, sa_type=JSON)
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    applied_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class MapSetRegistration(SQLModel, table=True):
    __tablename__ = "map_set_registration"
    __table_args__ = (
        Index(
            "one_active_registration_per_entry",
            "entry_id",
            unique=True,
            postgresql_where=text("status IN ('queued', 'running')"),
            sqlite_where=text("status IN ('queued', 'running')"),
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    entry_id: int = Field(foreign_key="map_set_entry.id", ondelete="CASCADE", index=True)
    map_version_id: int = Field(foreign_key="map_version.id", ondelete="CASCADE")
    status: str = "queued"
    progress: float = 0
    error: str | None = None
    summary: dict = Field(default_factory=dict, sa_type=JSON)
    result_pose_id: int | None = Field(
        default=None, foreign_key="map_set_pose.id", ondelete="SET NULL"
    )
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    started_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    finished_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class StairSurvey(SQLModel, table=True):
    """Pekerjaan latar menghitung pose lantai dan bentuk tangga dari pemindaian."""

    __tablename__ = "stair_survey"
    __table_args__ = (
        Index(
            "one_active_survey_per_set",
            "map_set_id",
            unique=True,
            postgresql_where=text("status IN ('queued', 'running')"),
            sqlite_where=text("status IN ('queued', 'running')"),
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE", index=True)
    # Tanpa foreign key supaya lantai tetap bisa dihapus walau pernah dihitung.
    upper_floor_id: str
    lower_floor_id: str
    job_ids: list[int] = Field(default_factory=list, sa_type=JSON)
    status: str = "queued"
    progress: float = 0
    error: str | None = None
    summary: dict = Field(default_factory=dict, sa_type=JSON)
    result_pose_id: int | None = Field(
        default=None, foreign_key="map_set_pose.id", ondelete="SET NULL"
    )
    created_by: str
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )
    started_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    finished_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class NavLink(SQLModel, table=True):
    """Penghubung dengan ujung di kerangka lokal tiap area."""

    __tablename__ = "nav_link"

    id: int | None = Field(default=None, primary_key=True)
    map_set_id: int = Field(foreign_key="map_set.id", ondelete="CASCADE", index=True)
    name: str
    kind: str
    a_area_id: str = Field(foreign_key="area.id")
    ax: float
    ay: float
    az: float
    b_area_id: str = Field(foreign_key="area.id")
    bx: float
    by: float
    bz: float
    bidirectional: bool = True
    cost_factor: float = 1.0
    created_by: str
    updated_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_type=DateTime(timezone=True)
    )


def iso_utc(at: datetime) -> str:
    """ISO 8601 dengan zona. PostgreSQL mengembalikan waktu dengan zona dan SQLite tidak, jadi
    tanpa ini klien menerima dua bentuk berbeda untuk nilai yang sama."""
    return (at if at.tzinfo else at.replace(tzinfo=UTC)).isoformat()


def engine_from_env():
    return create_engine(os.environ["DATABASE_URL"])


@lru_cache
def _engine(url: str):
    return create_engine(url)


def get_session():
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise HTTPException(503, "service is running without a database (EUTOPOS_MAP_DIR)")
    with Session(_engine(url)) as s:
        yield s


DB = Annotated[Session, Depends(get_session)]


def lock_area(session: Session, area_id: str) -> None:
    """Urutkan perubahan keanggotaan, versi terbit, dan kalibrasi dalam transaksi PostgreSQL."""
    session.exec(select(Area.id).where(Area.id == area_id).with_for_update()).first()


def active_version(session: Session, area_id: str) -> MapVersion | None:
    stmt = select(MapVersion).where(MapVersion.area_id == area_id, MapVersion.status == "published")
    return session.exec(stmt).first()


def ensure_area(session: Session, area_id: str, name: str, building_id: int | None) -> Area:
    """Ambil area yang ada atau buat baru dalam gedung yang ditentukan."""
    existing = session.get(Area, area_id)
    if existing is not None:
        if building_id is not None and existing.building_id != building_id:
            raise ValueError(f"area {area_id} belongs to another building")
        return existing
    if building_id is None:
        raise ValueError("building_id is required for a new area")
    building = session.get(Building, building_id)
    if building is None:
        raise ValueError(f"building {building_id} not found")
    area = Area(id=area_id, name=name, building_id=building_id)
    session.add(area)
    session.flush()
    return area


def register(
    session: Session, area_id: str, name: str, path: str, building_id: int | None = None
) -> MapVersion:
    """Tambah versi kandidat baru untuk area (area dibuat kalau belum ada)."""
    ensure_area(session, area_id, name, building_id)
    last = session.exec(
        select(func.max(MapVersion.version)).where(MapVersion.area_id == area_id)
    ).one()
    v = MapVersion(area_id=area_id, version=(last or 0) + 1, path=path)
    session.add(v)
    session.commit()
    session.refresh(v)
    return v


def set_status(
    session: Session, version_id: int, status: str, *, commit: bool = True
) -> MapVersion:
    if status not in ("ready", "rejected", "retired", "candidate"):
        raise ValueError(f"unsupported map status: {status}")
    version = session.get(MapVersion, version_id)
    if version is None:
        raise LookupError(f"versi {version_id} tidak ada")
    version.status = status
    session.add(version)
    if commit:
        session.commit()
        session.refresh(version)
    return version


def publish(
    session: Session, version_id: int, by: str | None = None, *, commit: bool = True
) -> MapVersion:
    """Jadikan versi ini aktif. Versi aktif sebelumnya menjadi "retired", dalam satu transaksi."""
    v = session.get(MapVersion, version_id)
    if v is None:
        raise LookupError(f"versi {version_id} tidak ada")
    current = active_version(session, v.area_id)
    if current is not None and current.id != v.id:
        current.status = "retired"
        session.add(current)
        session.flush()  # lepas status lama dulu supaya indeks unik tidak bentrok
    v.status = "published"
    v.published_by = by
    session.add(v)
    if commit:
        session.commit()
        session.refresh(v)
    else:
        session.flush()
    return v
