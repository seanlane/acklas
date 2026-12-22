-- Seeded claims for reference package tests.
-- Includes NULL dimensions so reference SQL must exclude them.
CREATE TABLE claims (
    ip TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    asn INTEGER,
    colo TEXT,
    country TEXT,
    region TEXT,
    metro TEXT,
    city TEXT,
    time_ms REAL NOT NULL
);

INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms) VALUES
  ('1.1.1.1', 'alice', 1, 'SJC', 'US', 'US-CA', NULL, 'San Jose', 1000.0),
  ('1.1.1.2', 'alice', 1, 'SJC', 'US', 'US-CA', NULL, 'San Jose', 2000.0),
  ('1.1.1.3', 'bob',   2, 'SLC', 'US', 'US-UT', NULL, 'SLC',      1500.0),
  ('1.1.1.4', 'bob',   2, 'SJC', 'US', NULL,    NULL, NULL,       3000.0),
  ('1.1.1.5', 'carol', 3, NULL,  'CA', 'CA-ON', NULL, 'Toronto',  2500.0),
  ('1.1.1.6', 'carol', 3, NULL,  NULL, NULL,    NULL, NULL,       4000.0);
