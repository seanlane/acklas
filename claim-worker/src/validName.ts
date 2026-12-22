/**
 * Allowed claim-name charset: alnum + `@ : + - _`.
 * No `.` — path `/claim/<name>.<ext>` peels registered format suffixes first; dots in the
 * remaining name would fork factions (`abc.docx2` ≠ `abc`). No `/ ^ ! *` (path + shell).
 */
export const NAME_CHAR_PATTERN = /^[a-zA-Z0-9@:\+\-_]+$/;

/**
 * Validate a claim name against length and charset.
 * @param name decoded name string
 * @param maxLen from env.NAME_MAX_LEN (typically 40)
 */
export function validName(name: string, maxLen: number): boolean {
	if (name.length < 1 || name.length > maxLen) {
		return false;
	}
	return NAME_CHAR_PATTERN.test(name);
}
