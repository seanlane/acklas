// Package config holds small, dependency-light environment helpers shared by
// package main and publish (and future callers). Keep this package free of
// claims/scores/db imports to avoid cycles.
package config

import (
	"log"
	"os"
	"strings"
)

// EnvBool reads key as a boolean. Empty/unset returns defaultVal.
// Accepted true: 1, true, yes, on (case-insensitive).
// Accepted false: 0, false, no, off (case-insensitive).
// Any other non-empty value logs and returns defaultVal.
func EnvBool(key string, defaultVal bool) bool {
	raw := os.Getenv(key)
	if raw == "" {
		return defaultVal
	}
	switch strings.ToLower(raw) {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		log.Printf("invalid %s=%q, using default %v", key, raw, defaultVal)
		return defaultVal
	}
}
