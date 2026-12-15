"""Isi navigasi milik MapSet."""

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def _owner():
    return sa.Column(
        "map_set_id", sa.Integer(), sa.ForeignKey("map_set.id", ondelete="CASCADE"), nullable=False
    )


def _floor():
    return sa.Column("floor_id", sa.String(), sa.ForeignKey("map_set_floor.id"), nullable=False)


def upgrade():
    op.add_column(
        "map_set",
        sa.Column("content_revision", sa.Integer(), nullable=False, server_default=sa.text("0")),
    )
    op.create_table(
        "map_set_floor",
        sa.Column("id", sa.String(), primary_key=True),
        _owner(),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("order_index", sa.Integer(), nullable=False),
        sa.Column("floor_z", sa.Float()),
    )
    op.add_column(
        "map_set_entry",
        sa.Column("floor_id", sa.String(), sa.ForeignKey("map_set_floor.id")),
        inline_references=True,
    )
    op.create_table(
        "map_set_poi",
        sa.Column("id", sa.String(), primary_key=True),
        _owner(),
        _floor(),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("category", sa.String(), nullable=False),
        sa.Column("aliases", sa.JSON(), nullable=False),
        sa.Column("x", sa.Float(), nullable=False),
        sa.Column("y", sa.Float(), nullable=False),
    )
    op.create_table(
        "map_set_object",
        sa.Column("id", sa.String(), primary_key=True),
        _owner(),
        _floor(),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("shape", sa.String(), nullable=False),
        sa.Column("role", sa.String(), nullable=False),
        sa.Column("occluder", sa.Boolean(), nullable=False),
        *(
            sa.Column(key, sa.Float(), nullable=False)
            for key in ("cx", "cy", "cz", "sx", "sy", "sz", "yaw_deg")
        ),
    )
    op.create_table(
        "map_set_publication",
        sa.Column("id", sa.Integer(), primary_key=True),
        _owner(),
        sa.Column("content_revision", sa.Integer(), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("published_by", sa.String(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "one_active_publication_per_set",
        "map_set_publication",
        ["map_set_id"],
        unique=True,
        postgresql_where=sa.text("active"),
        sqlite_where=sa.text("active"),
    )


def downgrade():
    op.drop_table("map_set_publication")
    op.drop_table("map_set_object")
    op.drop_table("map_set_poi")
    op.drop_column("map_set_entry", "floor_id")
    op.drop_table("map_set_floor")
    op.drop_column("map_set", "content_revision")
