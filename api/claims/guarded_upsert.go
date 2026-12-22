package claims

// GuardedUpsertSQL is the claim upsert. SQL is the sole arbiter (W3);
// callers MUST use conn.Changes() after Step — 0 means no-op (no deltas).
const GuardedUpsertSQL = `
INSERT INTO claims (ip, name, asn, colo, country, region, metro, city, time_ms)
VALUES ($ip, $name, $asn, $colo, $country, $region, $metro, $city, $time_ms)
ON CONFLICT(ip) DO UPDATE SET
  name=excluded.name,
  asn=excluded.asn,
  colo=excluded.colo,
  country=excluded.country,
  region=excluded.region,
  metro=excluded.metro,
  city=excluded.city,
  time_ms=excluded.time_ms
WHERE (excluded.name != claims.name AND excluded.time_ms > claims.time_ms)
   OR (excluded.name = claims.name AND excluded.time_ms - 900000 > claims.time_ms);`
