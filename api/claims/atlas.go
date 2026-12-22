package claims

import (
	_ "embed"
	"encoding/json"
	"strings"
)

//go:embed atlas_countries.json
var atlasCountriesJSON []byte

// AtlasRegionCountries is the ISO-3166-1 alpha-2 allowlist of countries whose
// admin-1 regions appear on the Atlas chart grain (geo=atlas). Everywhere else
// paints as a country polygon. Shared with data/build_atlas_geojson.py and
// frontend/src/atlasCountries.js (parity-tested).
var AtlasRegionCountries map[string]struct{}

func init() {
	var codes []string
	if err := json.Unmarshal(atlasCountriesJSON, &codes); err != nil {
		panic("claims: atlas_countries.json: " + err.Error())
	}
	AtlasRegionCountries = make(map[string]struct{}, len(codes))
	for _, cc := range codes {
		AtlasRegionCountries[cc] = struct{}{}
	}
}

// IsAtlasRegionCountry reports whether cc is one of the 12 countries that
// contribute their admin-1 regions to the Atlas grain.
func IsAtlasRegionCountry(cc string) bool {
	_, ok := AtlasRegionCountries[cc]
	return ok
}

// AtlasIncludes reports whether a physical (ttype, territory) winner belongs
// on the derived Atlas board:
//   - region → country prefix before '-' is in the allowlist
//   - country → territory is NOT in the allowlist
//   - colo → never
func AtlasIncludes(ttype, territory string) bool {
	switch ttype {
	case "region":
		cc, _, ok := strings.Cut(territory, "-")
		if !ok || cc == "" {
			return false
		}
		return IsAtlasRegionCountry(cc)
	case "country":
		return territory != "" && !IsAtlasRegionCountry(territory)
	default:
		return false
	}
}
