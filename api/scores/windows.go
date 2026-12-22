package scores

import "math"

// Window / bucket sizes — keep in sync with db.migrateToV3.
const (
	windowHourMs  = 3_600_000
	windowDayMs   = 86_400_000
	windowWeekMs  = 7 * 86_400_000
	windowMonthMs = 30 * 86_400_000

	bucketMinuteS = 60_000
	bucketHourS   = 3_600_000
	bucketDayS    = 86_400_000
)

type windowDef struct {
	name        string // hour|day|week|month
	scoresTable string
	bucketS     int64
	wMs         int64
	tierTable   string // bucket_* scanned for this window's expiry
	deleteTier  bool   // S3: week keeps bucket_day; month deletes
}

// Fixed order MUST be hour → day → week → month (api/AGENTS.md "Sweeper").
var windowDefs = []windowDef{
	{name: "hour", scoresTable: "scores_hour", bucketS: bucketMinuteS, wMs: windowHourMs, tierTable: "bucket_minute", deleteTier: true},
	{name: "day", scoresTable: "scores_day", bucketS: bucketHourS, wMs: windowDayMs, tierTable: "bucket_hour", deleteTier: true},
	{name: "week", scoresTable: "scores_week", bucketS: bucketDayS, wMs: windowWeekMs, tierTable: "bucket_day", deleteTier: false},
	{name: "month", scoresTable: "scores_month", bucketS: bucketDayS, wMs: windowMonthMs, tierTable: "bucket_day", deleteTier: true},
}

type tierDef struct {
	table string
	s     int64
	delWM string // deletion watermark key in sweep_state
}

var tierDefs = []tierDef{
	{table: "bucket_minute", s: bucketMinuteS, delWM: "hour"},
	{table: "bucket_hour", s: bucketHourS, delWM: "day"},
	{table: "bucket_day", s: bucketDayS, delWM: "month"},
}

func bucketOf(timeMs float64, s int64) int64 {
	return int64(math.Floor(timeMs / float64(s)))
}

func boundaryMs(wm, s int64) float64 {
	return float64((wm + 1) * s)
}
