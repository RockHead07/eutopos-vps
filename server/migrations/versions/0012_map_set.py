"""Kerangka MapSet, pose, registrasi, dan penghubung.

Revision ID: 0012
Revises: 0011
"""

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "map_set",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("building_id", sa.Integer(), sa.ForeignKey("building.id"), nullable=False),
        sa.Column("slug", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("origin_area_id", sa.String(), sa.ForeignKey("area.id"), nullable=False),
        sa.Column("created_by", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("building_id", "slug"),
    )
    op.create_index("ix_map_set_building_id", "map_set", ["building_id"])
    op.create_table(
        "map_set_entry",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "map_set_id",
            sa.Integer(),
            sa.ForeignKey("map_set.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("area_id", sa.String(), sa.ForeignKey("area.id"), nullable=False),
        sa.Column("label", sa.String(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("area_id"),
    )
    op.create_table(
        "map_set_pose",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "entry_id",
            sa.Integer(),
            sa.ForeignKey("map_set_entry.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("tx", sa.Float(), nullable=False),
        sa.Column("ty", sa.Float(), nullable=False),
        sa.Column("tz", sa.Float(), nullable=False),
        sa.Column("yaw_deg", sa.Float(), nullable=False),
        sa.Column(
            "map_version_id",
            sa.Integer(),
            sa.ForeignKey("map_version.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("align_hash", sa.String(), nullable=False),
        sa.Column("source", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("stats", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("applied_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_map_set_pose_entry_id", "map_set_pose", ["entry_id"])
    op.create_index(
        "one_applied_pose_per_entry",
        "map_set_pose",
        ["entry_id"],
        unique=True,
        postgresql_where=sa.text("status = 'applied'"),
        sqlite_where=sa.text("status = 'applied'"),
    )
    op.create_table(
        "map_set_registration",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "entry_id",
            sa.Integer(),
            sa.ForeignKey("map_set_entry.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "map_version_id",
            sa.Integer(),
            sa.ForeignKey("map_version.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("progress", sa.Float(), nullable=False),
        sa.Column("error", sa.String(), nullable=True),
        sa.Column("summary", sa.JSON(), nullable=False),
        sa.Column(
            "result_pose_id",
            sa.Integer(),
            sa.ForeignKey("map_set_pose.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_by", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_map_set_registration_entry_id", "map_set_registration", ["entry_id"])
    op.create_index(
        "one_active_registration_per_entry",
        "map_set_registration",
        ["entry_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        sqlite_where=sa.text("status IN ('queued', 'running')"),
    )
    op.create_table(
        "nav_link",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "map_set_id",
            sa.Integer(),
            sa.ForeignKey("map_set.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("a_area_id", sa.String(), sa.ForeignKey("area.id"), nullable=False),
        sa.Column("ax", sa.Float(), nullable=False),
        sa.Column("ay", sa.Float(), nullable=False),
        sa.Column("az", sa.Float(), nullable=False),
        sa.Column("b_area_id", sa.String(), sa.ForeignKey("area.id"), nullable=False),
        sa.Column("bx", sa.Float(), nullable=False),
        sa.Column("by", sa.Float(), nullable=False),
        sa.Column("bz", sa.Float(), nullable=False),
        sa.Column("bidirectional", sa.Boolean(), nullable=False),
        sa.Column("cost_factor", sa.Float(), nullable=False),
        sa.Column("created_by", sa.String(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_nav_link_map_set_id", "nav_link", ["map_set_id"])


def downgrade():
    for table in ("nav_link", "map_set_registration", "map_set_pose", "map_set_entry", "map_set"):
        op.drop_table(table)
