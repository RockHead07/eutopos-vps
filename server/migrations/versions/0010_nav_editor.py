"""Tabel nav_object, area_nav, dan nav_bake (editor navigasi 3D)

Revision ID: 0010
Revises: 0009
Create Date: 2026-11-29
"""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "nav_object",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("area_id", sa.String(), sa.ForeignKey("area.id"), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("shape", sa.String(), nullable=False),
        sa.Column("role", sa.String(), nullable=False),
        sa.Column("occluder", sa.Boolean(), nullable=False),
        sa.Column("cx", sa.Float(), nullable=False),
        sa.Column("cy", sa.Float(), nullable=False),
        sa.Column("cz", sa.Float(), nullable=False),
        sa.Column("sx", sa.Float(), nullable=False),
        sa.Column("sy", sa.Float(), nullable=False),
        sa.Column("sz", sa.Float(), nullable=False),
        sa.Column("yaw_deg", sa.Float(), nullable=False),
        sa.Column("created_by", sa.String(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_nav_object_area_id", "nav_object", ["area_id"])
    op.create_table(
        "area_nav",
        sa.Column("area_id", sa.String(), sa.ForeignKey("area.id"), primary_key=True),
        sa.Column("walkable_source", sa.String(), nullable=False),
        sa.Column("nav_revision", sa.Integer(), nullable=False),
        sa.Column("floor_z_override", sa.Float(), nullable=True),
        sa.Column("agent_radius_m", sa.Float(), nullable=False),
        sa.Column("agent_height_m", sa.Float(), nullable=False),
        sa.Column("step_height_m", sa.Float(), nullable=False),
        sa.Column("max_slope_deg", sa.Float(), nullable=False),
        sa.Column("cell_height_m", sa.Float(), nullable=False),
    )
    op.create_table(
        "nav_bake",
        sa.Column("area_id", sa.String(), sa.ForeignKey("area.id"), primary_key=True),
        sa.Column("grid", sa.JSON(), nullable=False),
        sa.Column("nav_revision", sa.Integer(), nullable=False),
        sa.Column("mesh_sha256", sa.String(), nullable=False),
        sa.Column("settings", sa.JSON(), nullable=False),
        sa.Column("recast_version", sa.String(), nullable=False),
        sa.Column("floor_z", sa.Float(), nullable=False),
        sa.Column("baked_by", sa.String(), nullable=False),
        sa.Column("baked_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("nav_bake")
    op.drop_table("area_nav")
    op.drop_table("nav_object")
