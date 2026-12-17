"""Tabel perhitungan pose lantai dan bentuk tangga dari pemindaian."""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "stair_survey",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "map_set_id",
            sa.Integer(),
            sa.ForeignKey("map_set.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("upper_floor_id", sa.String(), nullable=False),
        sa.Column("lower_floor_id", sa.String(), nullable=False),
        sa.Column("job_ids", sa.JSON(), nullable=False),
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
    op.create_index("ix_stair_survey_map_set_id", "stair_survey", ["map_set_id"])
    op.create_index(
        "one_active_survey_per_set",
        "stair_survey",
        ["map_set_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        sqlite_where=sa.text("status IN ('queued', 'running')"),
    )


def downgrade():
    op.drop_table("stair_survey")
