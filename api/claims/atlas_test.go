package claims

import (
	"encoding/json"
	"testing"
)

func TestAtlasCountriesJSONMatchesSet(t *testing.T) {
	var codes []string
	if err := json.Unmarshal(atlasCountriesJSON, &codes); err != nil {
		t.Fatal(err)
	}
	if len(codes) != 12 {
		t.Fatalf("want 12 countries, got %d: %v", len(codes), codes)
	}
	want := []string{"AR", "AU", "BR", "CA", "CN", "ID", "IN", "MX", "PK", "RU", "US", "ZA"}
	for i, cc := range want {
		if codes[i] != cc {
			t.Fatalf("codes[%d]=%q want %q (must stay sorted)", i, codes[i], cc)
		}
		if !IsAtlasRegionCountry(cc) {
			t.Fatalf("IsAtlasRegionCountry(%q)=false", cc)
		}
	}
	if IsAtlasRegionCountry("GT") || IsAtlasRegionCountry("") {
		t.Fatal("non-allowlisted / empty should be false")
	}
}

func TestAtlasIncludes(t *testing.T) {
	cases := []struct {
		ttype, territory string
		want             bool
	}{
		{"region", "US-CA", true},
		{"region", "CA-ON", true},
		{"region", "GT-01", false},
		{"region", "US", false}, // no hyphen → not a region code
		{"country", "US", false},
		{"country", "GT", true},
		{"country", "DE", true},
		{"colo", "SJC", false},
		{"colo", "US", false},
		{"", "US", false},
	}
	for _, tc := range cases {
		got := AtlasIncludes(tc.ttype, tc.territory)
		if got != tc.want {
			t.Errorf("AtlasIncludes(%q, %q)=%v want %v", tc.ttype, tc.territory, got, tc.want)
		}
	}
}
