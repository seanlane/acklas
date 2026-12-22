package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"sean.lane.sh/api/health"
)

func TestRegisterPublicRoutes_DropsUnusedReadsKeepsLive(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	registerPublicRoutes(router, health.NewTracker(), 10*time.Second, false, nil)

	for _, path := range []string{"/allData", "/recentClaims", "/stream"} {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("GET %s: got %d, want 404", path, w.Code)
		}
	}

	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/ping", nil))
	if w.Code != http.StatusOK {
		t.Errorf("GET /ping: got %d, want 200", w.Code)
	}

	kept := []string{
		"/healthz",
		"/territory/country/US/scores",
		"/faction/ranks?name=alice",
		"/user/ranks?name=alice",
	}
	for _, path := range kept {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code == http.StatusNotFound {
			t.Errorf("GET %s: got 404, want the route registered", path)
		}
	}
}
