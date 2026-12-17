"""Penghubung lantai dan pengaturan panduan tangga."""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "map_set",
        sa.Column("stair_guidance", sa.String(), nullable=False, server_default="text"),
    )
    op.create_table(
        "map_set_connector",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column(
            "map_set_id",
            sa.Integer(),
            sa.ForeignKey("map_set.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("points", sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table("map_set_connector")
    op.drop_column("map_set", "stair_guidance")
