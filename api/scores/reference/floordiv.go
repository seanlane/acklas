package reference

// FloorDiv returns a/b rounded toward −∞ for positive b.
// Go's a/b truncates toward zero; negative a with a remainder must step down.
// Production watermark numerators are positive — this is defensive for tests/fake clocks.
func FloorDiv(a, b int64) int64 {
	q := a / b
	if a < 0 && a%b != 0 {
		q--
	}
	return q
}
