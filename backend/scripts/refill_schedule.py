"""One-off: empty the `schedule` table and refill it from the sheet, atomically.

    python -m scripts.refill_schedule            # dry run: reads the sheet, changes nothing
    python -m scripts.refill_schedule --yes      # do it
    python -m scripts.refill_schedule --yes --force   # even if the sheet looks short

Why: rows written before the import fixes of 2026-12-17 (swapped day/month,
arrival <= departure, AKKON E voyages) are not all corrected by a normal sync,
because the sync only inserts and updates. This replaces the table's contents
with exactly what the current import makes of the sheet.

Safety:
  * The sheet is read and parsed BEFORE the database is touched. If Google, the
    key, or the parse fails, nothing is deleted.
  * The DELETE and the re-insert run in ONE transaction. If anything fails
    part-way, Postgres rolls back and the old rows are all still there. Readers
    keep seeing the old rows until the commit, then see the new ones; the table
    is never visibly empty.
  * The table is locked against other writers (the daily job) for the few
    seconds this takes. Reads are not blocked.
  * Refuses if the sheet yields fewer than half the rows the table has now,
    unless --force: a short read is far more likely a sheet problem than a
    real halving of the schedule.

Rollback: restore the pg_dump taken beforehand (see deploy.sh for the command).
"""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import db  # noqa: E402
from app.services.sheet_sync import UPSERT, SheetSyncError, parse_rows, read_sheet  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [refill] %(message)s")
log = logging.getLogger(__name__)


def refill(*, apply: bool, force: bool) -> int:
    # 1. Sheet first, outside any transaction.
    values = read_sheet()
    if not values:
        raise SheetSyncError("Sheet returned no rows — nothing changed.")
    rows = parse_rows(values)
    if not rows:
        raise SheetSyncError("Sheet had rows but none were usable sailings — nothing changed.")

    with db.connection() as conn, conn.cursor() as cur:
        # 2. Everything below is one transaction: committed when this block
        #    exits normally, rolled back if anything raises.
        cur.execute("LOCK TABLE schedule IN SHARE ROW EXCLUSIVE MODE")
        cur.execute("SELECT count(*) AS n FROM schedule")
        before = cur.fetchone()["n"]
        log.info("table has %s row(s); sheet gives %s usable row(s)", before, len(rows))

        if before and len(rows) < before / 2 and not force:
            raise SheetSyncError(
                f"sheet gives {len(rows)} rows but the table has {before} — "
                "refusing (re-run with --force if that is really right). Nothing changed."
            )

        if not apply:
            conn.rollback()
            log.info("dry run — nothing changed. Re-run with --yes to replace the table.")
            return 0

        cur.execute("DELETE FROM schedule")
        log.info("deleted %s row(s) (not yet committed)", cur.rowcount)
        cur.executemany(UPSERT, rows)

        cur.execute("SELECT count(*) AS n FROM schedule")
        after = cur.fetchone()["n"]
        if after == 0:
            raise SheetSyncError("refill produced an empty table — rolled back.")

    log.info("committed: %s row(s) before, %s after", before, after)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--yes", action="store_true", help="actually replace the table")
    parser.add_argument("--force", action="store_true", help="skip the half-size check")
    args = parser.parse_args()

    db.open_pool()
    try:
        return refill(apply=args.yes, force=args.force)
    except Exception as exc:  # noqa: BLE001
        log.error("FAILED — schedule table left as it was: %s", exc)
        return 1
    finally:
        db.close_pool()


if __name__ == "__main__":
    sys.exit(main())
