import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import { DEFAULT_BRANDS } from "eslint-plugin-obsidianmd/dist/lib/rules/ui/brands.js";
import { DEFAULT_ACRONYMS } from "eslint-plugin-obsidianmd/dist/lib/rules/ui/acronyms.js";

export default defineConfig([
	{
		ignores: ["main.js", "tests/**", "*.config.*", ".github/**"],
	},
	...obsidianmd.configs.recommended,
	{
		languageOptions: {
			parserOptions: {
				project: "./tsconfig.json",
				tsconfigRootDir: import.meta.dirname,
			},
		},
		rules: {
			"obsidianmd/ui/sentence-case": [
				"warn",
				{
					brands: [
						...DEFAULT_BRANDS,
						"Sidecar AI",
						"Google Antigravity",
						"GitHub Copilot",
						"Pi Coding Agent",
						"Claude Code",
						"OpenAI Codex",
						"Ubuntu",
						"whisper-cli",
						"claude",
					],
					acronyms: [...DEFAULT_ACRONYMS, "WSL", "STT", "OS"],
				},
			],
		},
	},
	{
		files: ["src/services/**/*.ts"],
		rules: {
			"obsidianmd/prefer-window-timers": "off",
		},
	},
]);
