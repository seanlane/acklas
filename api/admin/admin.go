package admin

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"

	"github.com/cockroachdb/errors"
	"sean.lane.sh/api/scores"
)

const reinsertWarning = "queued or redelivered claims for a deleted IP may re-insert via the new-IP path; re-run delete after the backlog drains"

// ValidateListenAddr ensures addr resolves/binds only to loopback (api/AGENTS.md).
func ValidateListenAddr(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return errors.Wrap(err, "parse APP_ADMIN_ADDR")
	}
	if port == "" {
		return errors.New("APP_ADMIN_ADDR missing port")
	}
	if host == "" {
		return errors.New("APP_ADMIN_ADDR refuses wildcard/empty host (must be loopback)")
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil {
		ips, err := net.LookupIP(host)
		if err != nil {
			return errors.Wrapf(err, "resolve APP_ADMIN_ADDR host %q", host)
		}
		if len(ips) == 0 {
			return errors.Newf("APP_ADMIN_ADDR host %q resolved to no addresses", host)
		}
		for _, resolved := range ips {
			if !resolved.IsLoopback() {
				return errors.Newf("APP_ADMIN_ADDR host %q resolves to non-loopback %s", host, resolved)
			}
		}
		return nil
	}
	if !ip.IsLoopback() {
		return errors.Newf("APP_ADMIN_ADDR %q is not loopback (refusing public/wildcard bind)", addr)
	}
	return nil
}

// Handler serves POST /admin/delete-name and /admin/delete-ip.
type Handler struct {
	Engine *scores.Engine
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/admin/delete-name":
		h.deleteName(w, r)
	case r.URL.Path == "/admin/delete-ip":
		h.deleteIP(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (h *Handler) deleteName(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if err := decodeStrict(r.Body, &body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(body.Name) == "" {
		http.Error(w, "name required", http.StatusBadRequest)
		return
	}
	n, err := h.Engine.DeleteName(r.Context(), body.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{
		"removed": n,
		"warning": reinsertWarning,
	})
}

func (h *Handler) deleteIP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		IP string `json:"ip"`
	}
	if err := decodeStrict(r.Body, &body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(body.IP) == "" {
		http.Error(w, "ip required", http.StatusBadRequest)
		return
	}
	ok, err := h.Engine.DeleteIP(r.Context(), body.IP)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{
		"removed": ok,
		"warning": reinsertWarning,
	})
}

func decodeStrict(r io.Reader, v any) error {
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return errors.Wrap(err, "invalid JSON")
	}
	return nil
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
