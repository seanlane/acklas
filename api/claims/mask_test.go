package claims

import "testing"

func TestMaskIP(t *testing.T) {
	cases := map[string]string{
		"203.0.113.5":      "203.x.x.x",
		"1.2.3.4":          "1.x.x.x",
		"2001:db8::1":      "2001:db8::",
		"2001:db8:abcd::1": "2001:db8::",
		"2001:db8:b784::":  "2001:db8::",
		"2001:DB8:B784::1": "2001:db8::",
		"":                 "",
		"not-an-ip":        "not-an-ip",
	}
	for in, want := range cases {
		if got := MaskIP(in); got != want {
			t.Fatalf("MaskIP(%q)=%q want %q", in, got, want)
		}
	}
}
