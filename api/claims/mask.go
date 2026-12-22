package claims

import (
	"fmt"
	"net"
	"strconv"
)

// MaskIP masks public IP forms (api/AGENTS.md "Snapshot / public reads").
// IPv4 → first-octet.x.x.x. IPv6 → first 32 bits (two hextets) + "::".
// The engine still scores on the claim-worker /48; this only affects published
// surfaces (snapshot, events, claims.GetRecentClaims). Malformed input is returned as-is.
func MaskIP(ip string) string {
	if ip == "" {
		return ip
	}
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return ip
	}
	if v4 := parsed.To4(); v4 != nil {
		return strconv.Itoa(int(v4[0])) + ".x.x.x"
	}
	v6 := parsed.To16()
	if v6 == nil {
		return ip
	}
	h0 := uint16(v6[0])<<8 | uint16(v6[1])
	h1 := uint16(v6[2])<<8 | uint16(v6[3])
	return fmt.Sprintf("%x:%x::", h0, h1)
}
