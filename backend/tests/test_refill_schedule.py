"""scripts/refill_schedule.py — the table must never be left empty or half-filled."""

from __future__ import annotations

from contextlib import contextmanager

import pytest

from app.services import sheet_sync
from scripts import refill_schedule
from tests.test_sheet_sync import HEADER, ROW


class FakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self.rowcount = 0

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=()):
        self.conn.log.append(sql.split()[0].upper())
        if sql.startswith("SELECT count"):
            self._one = {"n": len(self.conn.rows)}
        elif sql.startswith("DELETE"):
            self.rowcount = len(self.conn.rows)
            self.conn.rows = []

    def executemany(self, sql, rows):
        self.conn.log.append("UPSERT")
        if self.conn.fail_insert:
            raise RuntimeError("insert failed")
        self.conn.rows = list(rows)

    def fetchone(self):
        return self._one


class FakeConn:
    def __init__(self, existing):
        self.committed = list(existing)
        self.rows = list(existing)
        self.log: list[str] = []
        self.fail_insert = False

    def cursor(self):
        return FakeCursor(self)

    def rollback(self):
        self.rows = list(self.committed)


@pytest.fixture
def conn(monkeypatch):
    c = FakeConn(existing=[{"row_key": "old"}])

    @contextmanager
    def connection():
        # Same contract as psycopg's pool: commit on success, roll back on error.
        c.rows = list(c.committed)
        try:
            yield c
        except Exception:
            c.rollback()
            raise
        c.committed = list(c.rows)

    monkeypatch.setattr(refill_schedule.db, "connection", connection)
    monkeypatch.setattr(refill_schedule, "read_sheet", lambda: [HEADER, ROW])
    return c


def test_dry_run_changes_nothing(conn):
    refill_schedule.refill(apply=False, force=False)
    assert "DELETE" not in conn.log
    assert conn.committed == [{"row_key": "old"}]


def test_apply_replaces_the_table_in_one_connection(conn):
    refill_schedule.refill(apply=True, force=False)
    assert conn.log.index("LOCK") < conn.log.index("DELETE") < conn.log.index("UPSERT")
    assert [r["row_key"] for r in conn.committed] == ["msc-231w-nlrtm"]


def test_a_failed_insert_leaves_the_old_rows(conn):
    conn.fail_insert = True
    with pytest.raises(RuntimeError):
        refill_schedule.refill(apply=True, force=False)
    assert conn.committed == [{"row_key": "old"}]


def test_a_failed_sheet_read_never_touches_the_database(conn, monkeypatch):
    def boom():
        raise sheet_sync.SheetSyncError("no key")

    monkeypatch.setattr(refill_schedule, "read_sheet", boom)
    with pytest.raises(sheet_sync.SheetSyncError):
        refill_schedule.refill(apply=True, force=True)
    assert conn.log == []


def test_a_short_sheet_is_refused_without_force(conn):
    conn.committed = [{"row_key": str(i)} for i in range(10)]
    with pytest.raises(sheet_sync.SheetSyncError):
        refill_schedule.refill(apply=True, force=False)
    assert len(conn.committed) == 10
    refill_schedule.refill(apply=True, force=True)
    assert len(conn.committed) == 1
