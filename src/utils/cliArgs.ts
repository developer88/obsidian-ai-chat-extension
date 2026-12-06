/**
 * Utilities for safe, cross-platform CLI argument tokenization, validation, and Windows cmd.exe escaping.
 */

/**
 * Dangerous shell metacharacters rejected in executable commands (includes quotes, parens, caret, percent, and control chars).
 */
export const DANGEROUS_CLI_COMMAND_REGEX = /[;&|`$<>()^%'"\r\n\0]/;

/**
 * Dangerous shell metacharacters rejected in unquoted CLI flag/argument strings.
 */
export const DANGEROUS_UNQUOTED_ARG_CHARS_REGEX = /[;&|`$<>()^%\r\n\0]/;

/**
 * Dangerous shell metacharacters rejected even inside quoted CLI flag/argument strings.
 * Allows parentheses inside quotes for Windows paths such as "C:\Program Files (x86)\...".
 */
export const DANGEROUS_QUOTED_ARG_CHARS_REGEX = /[;&|`$<>^%\r\n\0]/;

/**
 * Tokenizes a shell-style argument string into individual arguments, respecting single and double quotes.
 * Preserves backslashes (such as Windows drive/UNC paths) unless escaping a double quote (`\"`) inside double quotes.
 * Throws an Error on unclosed quotes.
 */
export function tokenizeCliArgs(input: string): string[] {
	return tokenizeInternal(input, false);
}

/**
 * Tokenizes a shell-style argument string and validates against dangerous shell metacharacters.
 * Throws an Error on unclosed quotes or disallowed metacharacters.
 */
export function parseAndValidateCliArgs(input: string): string[] {
	return tokenizeInternal(input, true);
}

function tokenizeInternal(input: string, validate: boolean): string[] {
	const trimmed = (input || '').trim();
	if (!trimmed) {
		return [];
	}

	if (validate && /[\r\n\0]/.test(trimmed)) {
		throw new Error('Invalid shell metacharacters in CLI arguments.');
	}

	const tokens: string[] = [];
	let current = '';
	let inToken = false;
	let quote: '"' | "'" | null = null;

	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];

		if (quote === "'") {
			if (ch === "'") {
				quote = null;
			} else {
				if (validate && DANGEROUS_QUOTED_ARG_CHARS_REGEX.test(ch)) {
					throw new Error('Invalid shell metacharacters in CLI arguments.');
				}
				current += ch;
			}
			continue;
		}

		if (quote === '"') {
			if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '"') {
				current += '"';
				i++;
			} else if (ch === '"') {
				quote = null;
			} else {
				if (validate && DANGEROUS_QUOTED_ARG_CHARS_REGEX.test(ch)) {
					throw new Error('Invalid shell metacharacters in CLI arguments.');
				}
				current += ch;
			}
			continue;
		}

		if (ch === '"' || ch === "'") {
			quote = ch;
			inToken = true;
			continue;
		}

		if (/\s/.test(ch)) {
			if (inToken) {
				tokens.push(current);
				current = '';
				inToken = false;
			}
			continue;
		}

		if (validate && DANGEROUS_UNQUOTED_ARG_CHARS_REGEX.test(ch)) {
			throw new Error('Invalid shell metacharacters in CLI arguments.');
		}

		current += ch;
		inToken = true;
	}

	if (quote !== null) {
		throw new Error('Unclosed quote in CLI arguments.');
	}

	if (inToken) {
		tokens.push(current);
	}

	return tokens;
}

/**
 * Escapes an argument for safe passing through `cmd.exe /c` when spawned with `shell: false`.
 * Node's libuv wraps arguments containing whitespace or double quotes in `"..."`, which neutralizes
 * cmd.exe operators (& | < > ( ) ^ ; , =). Bare arguments without whitespace/quotes are not wrapped
 * by libuv, so cmd.exe metacharacters must be caret-escaped (`^`).
 */
export function escapeCmdExeArg(arg: string): string {
	const clean = arg.replace(/[\r\n\0]+/g, ' ');
	if (!/[\s"]/.test(clean)) {
		return clean.replace(/([&|<>()^%;,=!])/g, '^$1');
	}
	return clean;
}

/**
 * Sanitizes an optional WSL distribution name.
 * Returns an empty string (meaning "use the user's default WSL distro") when unset or invalid.
 */
export function sanitizeWslDistro(rawDistro: string | undefined): string {
	const trimmed = (rawDistro || '').trim();
	if (!trimmed) {
		return '';
	}
	if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
		console.warn(`[Sidecar AI] Invalid WSL distribution name "${trimmed}". Falling back to default WSL distro.`);
		return '';
	}
	return trimmed;
}
