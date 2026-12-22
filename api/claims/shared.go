package claims

const (
	HOUR_LABEL     = "hour"
	DAY_LABEL      = "day"
	WEEK_LABEL     = "week"
	MONTH_LABEL    = "month"
	ALL_TIME_LABEL = "all_time"
)

var (
	// Physical SQLite dimensions are colo|region|country. "atlas" is a derived
	// snapshot grain rolled up in scores.RefreshIncremental from
	// region/country winners — not a scores_* ttype.
	TERRITORY_LABELS = []TerritoryLabel{"colo", "region", "country", "atlas"}
)
