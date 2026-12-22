package reference_test

import (
	"testing"

	"sean.lane.sh/api/scores/reference"
)

func TestFloorDiv(t *testing.T) {
	cases := []struct {
		a, b, want int64
	}{
		{10, 3, 3},
		{9, 3, 3},
		{1, 3, 0},
		{0, 3, 0},
		{-1, 3, -1},
		{-3, 3, -1},
		{-4, 3, -2},
		{-9, 3, -3},
		{-10, 3, -4},
		{7, 1, 7},
		{-7, 1, -7},
		{5, 60_000, 0},
		{-1, 60_000, -1},
		{3_600_000, 60_000, 60},
		{-3_600_000, 60_000, -60},
		{-3_600_001, 60_000, -61},
	}
	for _, tc := range cases {
		got := reference.FloorDiv(tc.a, tc.b)
		if got != tc.want {
			t.Errorf("FloorDiv(%d, %d)=%d want %d", tc.a, tc.b, got, tc.want)
		}
	}
}
