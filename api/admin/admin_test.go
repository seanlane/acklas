package admin_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"sean.lane.sh/api/admin"
	"sean.lane.sh/api/db"
	"sean.lane.sh/api/scores"
)

func TestValidateListenAddr(t *testing.T) {
	if err := admin.ValidateListenAddr("127.0.0.1:8124"); err != nil {
		t.Fatal(err)
	}
	if err := admin.ValidateListenAddr("localhost:8124"); err != nil {
		t.Fatal(err)
	}
	if err := admin.ValidateListenAddr("0.0.0.0:8124"); err == nil {
		t.Fatal("expected reject wildcard")
	}
	if err := admin.ValidateListenAddr(":8124"); err == nil {
		t.Fatal("expected reject empty host")
	}
	if err := admin.ValidateListenAddr("8.8.8.8:8124"); err == nil {
		t.Fatal("expected reject public")
	}
}

func TestAdminHandlers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "admin.db")
	if err := db.InitSqlite(path); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.CloseSqlite() })
	conn, err := db.OpenWriteConn(path)
	if err != nil {
		t.Fatal(err)
	}
	e := scores.NewEngine(conn, scores.Config{})
	defer e.Close()

	h := &admin.Handler{Engine: e}
	mux := http.NewServeMux()
	mux.Handle("/admin/", h)

	req := httptest.NewRequest(http.MethodPost, "/admin/delete-ip", bytes.NewBufferString(`{"ip":"1.1.1.1","extra":1}`))
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("unknown field status=%d", rr.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/admin/delete-ip", nil)
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusMethodNotAllowed {
		t.Fatalf("method status=%d", rr.Code)
	}

	req = httptest.NewRequest(http.MethodPost, "/admin/delete-ip", bytes.NewBufferString(`{"ip":""}`))
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("empty ip status=%d", rr.Code)
	}

	req = httptest.NewRequest(http.MethodPost, "/admin/delete-ip", bytes.NewBufferString(`{"ip":"1.2.3.4"}`))
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("noop delete status=%d body=%s", rr.Code, rr.Body.String())
	}
	var body map[string]any
	_ = json.Unmarshal(rr.Body.Bytes(), &body)
	if body["removed"] != false {
		t.Fatalf("removed=%v", body["removed"])
	}
	if body["warning"] == nil || body["warning"] == "" {
		t.Fatal("expected warning")
	}
}
