package config

import (
	"bytes"
	"log"
	"strings"
	"testing"
)

func TestEnvBool(t *testing.T) {
	const key = "APP_TEST_ENV_BOOL"

	cases := []struct {
		name       string
		set        bool
		raw        string
		defaultVal bool
		want       bool
		wantLog    bool
	}{
		{name: "unset uses default false", set: false, defaultVal: false, want: false},
		{name: "unset uses default true", set: false, defaultVal: true, want: true},
		{name: "empty string uses default", set: true, raw: "", defaultVal: true, want: true},
		{name: "true", set: true, raw: "true", defaultVal: false, want: true},
		{name: "TRUE", set: true, raw: "TRUE", defaultVal: false, want: true},
		{name: "yes", set: true, raw: "yes", defaultVal: false, want: true},
		{name: "YES", set: true, raw: "YES", defaultVal: false, want: true},
		{name: "on", set: true, raw: "on", defaultVal: false, want: true},
		{name: "ON", set: true, raw: "ON", defaultVal: false, want: true},
		{name: "1", set: true, raw: "1", defaultVal: false, want: true},
		{name: "false", set: true, raw: "false", defaultVal: true, want: false},
		{name: "FALSE", set: true, raw: "FALSE", defaultVal: true, want: false},
		{name: "no", set: true, raw: "no", defaultVal: true, want: false},
		{name: "NO", set: true, raw: "NO", defaultVal: true, want: false},
		{name: "off", set: true, raw: "off", defaultVal: true, want: false},
		{name: "OFF", set: true, raw: "OFF", defaultVal: true, want: false},
		{name: "0", set: true, raw: "0", defaultVal: true, want: false},
		{name: "malformed uses default false", set: true, raw: "maybe", defaultVal: false, want: false, wantLog: true},
		{name: "malformed uses default true", set: true, raw: "2", defaultVal: true, want: true, wantLog: true},
		{name: "whitespace not trimmed treated malformed", set: true, raw: " true ", defaultVal: false, want: false, wantLog: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.set {
				t.Setenv(key, tc.raw)
			} else {
				t.Setenv(key, "")
			}

			var buf bytes.Buffer
			prev := log.Writer()
			log.SetOutput(&buf)
			t.Cleanup(func() { log.SetOutput(prev) })

			got := EnvBool(key, tc.defaultVal)
			if got != tc.want {
				t.Fatalf("EnvBool(%q,%v)=%v want %v (raw=%q set=%v)", key, tc.defaultVal, got, tc.want, tc.raw, tc.set)
			}
			logged := strings.Contains(buf.String(), "invalid "+key)
			if logged != tc.wantLog {
				t.Fatalf("log present=%v want %v; log=%q", logged, tc.wantLog, buf.String())
			}
		})
	}
}
