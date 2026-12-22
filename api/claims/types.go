package claims

type Claim struct {
	Ip      string  `json:"ip" binding:"required"`
	Name    string  `json:"name" binding:"required"`
	Asn     int     `json:"asn"`
	Colo    string  `json:"colo"`
	Country string  `json:"country"`
	Region  string  `json:"region"`
	Metro   string  `json:"metro"`
	City    string  `json:"city"`
	TimeMs  float64 `json:"time_ms" binding:"required"`
}

type TerritoryLabel string
type TimeLabel string

type Score struct {
	Name        string  `json:"name"`
	Territories string  `json:"territories"`
	IpCount     int64   `json:"ip_count"`
	Latest      float64 `json:"latest"`
	Score       int64   `json:"score"`
}

type ScoreData map[TimeLabel]map[TerritoryLabel][]Score

func (s ScoreData) GetCopy() ScoreData {
	copy := make(ScoreData)
	for timeLabel, territoryLabelScores := range s {
		copy[timeLabel] = make(map[TerritoryLabel][]Score)
		for territoryLabel, scores := range territoryLabelScores {
			copy[timeLabel][territoryLabel] = append(copy[timeLabel][territoryLabel], scores...)
		}
	}
	return copy
}
