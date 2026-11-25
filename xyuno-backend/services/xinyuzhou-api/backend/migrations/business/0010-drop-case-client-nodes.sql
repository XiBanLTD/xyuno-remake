-- 0006 recorded which Client node sent each case, for per-database routing. Client servers now
-- share one database and are interchangeable, so the table is unused. 0006 stays unchanged
-- because environments that applied it verify its checksum.
DROP TABLE IF EXISTS business_archive.case_client_nodes;
