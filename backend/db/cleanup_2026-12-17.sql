-- One-off cleanup, 2026-12-17. NOT part of db/migrate.py — run it by hand, once.
--
-- Deletes rows from `schedule` that the sheet import now skips
-- (see parse_rows / is_bad_akkon_voyage in app/services/sheet_sync.py):
--
--   1. arrival on or before departure (eta <= etd). A NULL eta is kept.
--   2. AKKON sailings from INNSA to Turkey/Europe whose voyage number ends
--      in "E". The country list is TURKEY_EUROPE_ISO, matched on the first two
--      letters of pod_code (the UN/LOCODE country prefix).
--
-- Comparisons are trimmed and case-insensitive, the same as the import.
-- Runs in one transaction: if anything fails, nothing is deleted.
--
-- Take a backup first:
--   docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
--     | gzip > backups/before_cleanup_2026-12-17.sql.gz

\set ON_ERROR_STOP on

BEGIN;

CREATE TEMP TABLE cleanup_2026_12_17 ON COMMIT DROP AS
SELECT id, carrier, pol_code, pod_code, vessel_name, voyage_no, etd, eta,
       CASE WHEN eta IS NOT NULL AND eta <= etd THEN 'arrival <= departure'
            ELSE 'AKKON INNSA->Turkey/Europe E voyage' END AS reason
FROM schedule
WHERE (eta IS NOT NULL AND eta <= etd)
   OR (    upper(btrim(coalesce(carrier, ''))) LIKE '%AKKON%'
       AND upper(btrim(coalesce(pol_code, ''))) = 'INNSA'
       AND upper(left(btrim(coalesce(pod_code, '')), 2)) IN (
             'TR',
             'AD', 'AL', 'AT', 'BA', 'BE', 'BG', 'BY', 'CH', 'CY', 'CZ', 'DE', 'DK',
             'EE', 'ES', 'FI', 'FO', 'FR', 'GB', 'GI', 'GR', 'HR', 'HU', 'IE', 'IS',
             'IT', 'LI', 'LT', 'LU', 'LV', 'MC', 'MD', 'ME', 'MK', 'MT', 'NL', 'NO',
             'PL', 'PT', 'RO', 'RS', 'SE', 'SI', 'SK', 'SM', 'UA', 'VA', 'XK')
       AND upper(btrim(coalesce(voyage_no, ''))) LIKE '%E');

-- What is about to go, for the record.
SELECT reason, count(*) AS rows FROM cleanup_2026_12_17 GROUP BY reason ORDER BY reason;
SELECT * FROM cleanup_2026_12_17 ORDER BY reason, etd, carrier;

DELETE FROM schedule WHERE id IN (SELECT id FROM cleanup_2026_12_17);

COMMIT;
