import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { AgyCliService, formatPromptWithHistory, HistoryTurn, getUserHomeDir } from '../src/services/AgyCliService';
import {
	AiChatPluginSettings,
	DEFAULT_SETTINGS,
	ANTIGRAVITY_MODELS,
	PI_DEFAULT_MODELS,
	COPILOT_DEFAULT_MODELS,
	CODEX_DEFAULT_MODELS
} from '../src/types';

function createMockService(
	initialSettings: Partial<AiChatPluginSettings> = {},
	spawner?: ConstructorParameters<typeof AgyCliService>[3]
) {
	const currentSettings: AiChatPluginSettings = {
		...DEFAULT_SETTINGS,
		...initialSettings,
		providers: {
			antigravity: { ...DEFAULT_SETTINGS.providers.antigravity },
			copilot: { ...DEFAULT_SETTINGS.providers.copilot },
			pi: { ...DEFAULT_SETTINGS.providers.pi },
			claude: { ...DEFAULT_SETTINGS.providers.claude },
			codex: { ...DEFAULT_SETTINGS.providers.codex },
			...(initialSettings.providers || {})
		}
	};

	const mockApp = {
		vault: {
			adapter: {
				getBasePath: () => 'C:\\Users\\test\\vault'
			}
		}
	} as any;

	const service = new AgyCliService(
		mockApp,
		() => currentSettings,
		async (newSettings) => {
			Object.assign(currentSettings, newSettings);
		},
		spawner
	);

	return { service, currentSettings };
}

describe('AgyCliService - Path & Command Sanitization', () => {
	test('toWslPath converts Windows drive paths to WSL paths', () => {
		const { service } = createMockService();
		assert.equal(
			service.toWslPath('C:\\Users\\test\\vault'),
			'/mnt/c/Users/test/vault'
		);
		assert.equal(
			service.toWslPath('D:/documents/notes'),
			'/mnt/d/documents/notes'
		);
		assert.equal(
			service.toWslPath('/unix/path/already'),
			'/unix/path/already'
		);
	});

	test('sanitizeCliCommand removes or rejects dangerous shell metacharacters', () => {
		assert.equal(AgyCliService.sanitizeCliCommand('agy', 'agy'), 'agy');
		assert.equal(AgyCliService.sanitizeCliCommand('   pi   ', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('/usr/local/bin/pi', 'pi'), '/usr/local/bin/pi');

		// Disallowed characters fall back to default
		assert.equal(AgyCliService.sanitizeCliCommand('agy; rm -rf /', 'agy'), 'agy');
		assert.equal(AgyCliService.sanitizeCliCommand('pi && cat /etc/passwd', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('pi | grep secret', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('`reboot`', 'agy'), 'agy');
		assert.equal(AgyCliService.sanitizeCliCommand('$(whoami)', 'copilot'), 'copilot');
		assert.equal(AgyCliService.sanitizeCliCommand('pi > outfile', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('pi < input', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('pi\nwhoami', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('pi\r\ncalc', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('pi ^& calc', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('pi %COMSPEC%', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('(pi)', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand('"pi"', 'pi'), 'pi');
		assert.equal(AgyCliService.sanitizeCliCommand("'pi'", 'pi'), 'pi');
	});

	test('getSpawnEnvironment includes standard binaries and custom flags', () => {
		const env = AgyCliService.getSpawnEnvironment();
		assert.equal(env.PAGER, 'cat');
		assert.equal(env.CI, '1');
		if (process.platform === 'darwin' || process.platform === 'linux') {
			assert.ok(env.PATH?.includes('/usr/bin'));
			assert.ok(env.PATH?.includes('/opt/homebrew/bin'));
		}
	});

	test('getSpawnEnvironment prepends standard and Homebrew paths on macOS and Linux', () => {
		const originalPlatform = process.platform;
		const originalPath = process.env.PATH;
		try {
			Object.defineProperty(process, 'platform', { value: 'darwin' });
			process.env.PATH = '/custom/bin:/usr/bin';
			const darwinEnv = AgyCliService.getSpawnEnvironment();
			assert.equal(darwinEnv.PAGER, 'cat');
			assert.equal(darwinEnv.CI, '1');
			assert.ok(darwinEnv.PATH?.includes('/opt/homebrew/bin'));
			assert.ok(darwinEnv.PATH?.includes('/usr/local/bin'));
			assert.ok(darwinEnv.PATH?.includes('/custom/bin'));
			const darwinSegments = darwinEnv.PATH?.split(':') || [];
			assert.equal(darwinSegments.filter(s => s === '/usr/bin').length, 1);

			Object.defineProperty(process, 'platform', { value: 'linux' });
			process.env.PATH = '/home/user/bin:/usr/bin';
			const linuxEnv = AgyCliService.getSpawnEnvironment();
			assert.ok(linuxEnv.PATH?.includes('/usr/bin'));
			assert.ok(linuxEnv.PATH?.includes('/usr/local/bin'));
			assert.ok(linuxEnv.PATH?.includes('/home/user/bin'));

			Object.defineProperty(process, 'platform', { value: 'win32' });
			delete process.env.PATH;
			process.env.Path = 'C:\\Windows\\system32;C:\\Windows';
			const winEnv = AgyCliService.getSpawnEnvironment();
			const expectedPiWinPath = path.win32.join(getUserHomeDir(), '.pi', 'agent', 'bin');
			assert.equal('Path' in winEnv, false, 'Windows Path key should be normalized to PATH');
			assert.ok(winEnv.PATH?.includes(expectedPiWinPath));
			assert.ok(winEnv.PATH?.includes('C:\\Windows\\system32'));
		} finally {
			Object.defineProperty(process, 'platform', { value: originalPlatform });
			delete process.env.Path;
			process.env.PATH = originalPath;
		}
	});
});

describe('AgyCliService - Model Parsing', () => {
	const { service } = createMockService();
	const parserService = service as any;

	test('parsePiModels preserves <provider>/<model> identifier and thinking efforts', () => {
		const piTable = `
Provider         Model                  Context   Max Out   Thinking
github-copilot   claude-sonnet-4.5      200k      8192      yes
github-copilot   gpt-4o                 128k      4096      no
anthropic        claude-3-5-haiku       200k      8192      yes
`;
		const parsed = parserService.parsePiModels(piTable);
		assert.equal(parsed.length, 3);

		// Model 1 (Thinking)
		assert.equal(parsed[0].id, 'github-copilot/claude-sonnet-4.5');
		assert.equal(parsed[0].label, 'Claude Sonnet 4.5 (Github Copilot)');
		assert.deepEqual(parsed[0].efforts, ['Off', 'Low', 'Medium', 'High']);
		assert.equal(parsed[0].defaultEffort, 'High');

		// Model 2 (No thinking)
		assert.equal(parsed[1].id, 'github-copilot/gpt-4o');
		assert.equal(parsed[1].label, 'Gpt 4o (Github Copilot)');
		assert.deepEqual(parsed[1].efforts, []);
		assert.equal(parsed[1].defaultEffort, undefined);

		// Model 3 (Anthropic provider)
		assert.equal(parsed[2].id, 'anthropic/claude-3-5-haiku');
		assert.equal(parsed[2].label, 'Claude 3 5 Haiku (Anthropic)');
		assert.deepEqual(parsed[2].efforts, ['Off', 'Low', 'Medium', 'High']);
	});

	test('parsePiModels falls back to PI_DEFAULT_MODELS if output is empty or invalid', () => {
		const emptyParsed = parserService.parsePiModels('');
		assert.deepEqual(emptyParsed, PI_DEFAULT_MODELS);

		const headersOnly = parserService.parsePiModels('Provider Model Context Max Thinking\n---');
		assert.deepEqual(headersOnly, PI_DEFAULT_MODELS);
	});

	test('parsePiModels handles both Unix LF and Windows CRLF line endings', () => {
		const tableLf = "Provider         Model                  Context   Max Out   Thinking\ngithub-copilot   claude-sonnet-4.5      200k      8192      yes\nanthropic        claude-3-5-haiku       200k      8192      no\n";
		const parsedLf = parserService.parsePiModels(tableLf);
		assert.equal(parsedLf.length, 2);
		assert.equal(parsedLf[0].id, 'github-copilot/claude-sonnet-4.5');
		assert.deepEqual(parsedLf[0].efforts, ['Off', 'Low', 'Medium', 'High']);
		assert.equal(parsedLf[1].id, 'anthropic/claude-3-5-haiku');
		assert.deepEqual(parsedLf[1].efforts, []);

		const tableCrlf = "Provider         Model                  Context   Max Out   Thinking\r\ngithub-copilot   claude-sonnet-4.5      200k      8192      yes\r\nanthropic        claude-3-5-haiku       200k      8192      no\r\n";
		const parsedCrlf = parserService.parsePiModels(tableCrlf);
		assert.equal(parsedCrlf.length, 2);
		assert.equal(parsedCrlf[0].id, 'github-copilot/claude-sonnet-4.5');
		assert.deepEqual(parsedCrlf[0].efforts, ['Off', 'Low', 'Medium', 'High']);
		assert.equal(parsedCrlf[1].id, 'anthropic/claude-3-5-haiku');
		assert.deepEqual(parsedCrlf[1].efforts, []);
	});

	test('parseAntigravityModels groups effort levels into effortModelMap', () => {
		const agyList = `
gemini-3.8-flash-low      Gemini 3.8 Flash (Low)
gemini-3.8-flash-medium   Gemini 3.8 Flash (Medium)
gemini-3.8-flash-high     Gemini 3.8 Flash (High)
claude-sonnet-4-6         Claude Sonnet 4.6
`;
		const parsed = parserService.parseAntigravityModels(agyList);
		assert.equal(parsed.length, 2);

		const flash = parsed.find((m: any) => m.id === 'gemini-3.8-flash');
		assert.ok(flash);
		assert.deepEqual(flash.efforts, ['Low', 'Medium', 'High']);
		assert.equal(flash.defaultEffort, 'Medium');
		assert.equal(flash.effortModelMap['low'], 'gemini-3.8-flash-low');
		assert.equal(flash.effortModelMap['medium'], 'gemini-3.8-flash-medium');
		assert.equal(flash.effortModelMap['high'], 'gemini-3.8-flash-high');

		const sonnet = parsed.find((m: any) => m.id === 'claude-sonnet-4-6');
		assert.ok(sonnet);
		assert.deepEqual(sonnet.efforts, []);
	});

	test('parseAntigravityModels handles both Unix LF and Windows CRLF line endings', () => {
		const agyTableLf = "Available Models:\n  gemini-2.5-pro\n  gemini-2.5-flash-low\n  gemini-2.5-flash-medium\n  gemini-2.5-flash-high\n";
		const parsedLf = parserService.parseAntigravityModels(agyTableLf);
		const flashLf = parsedLf.find((m: any) => m.id === 'gemini-2.5-flash');
		assert.ok(flashLf);
		assert.deepEqual(flashLf.efforts, ['Low', 'Medium', 'High']);

		const agyTableCrlf = "Available Models:\r\n  gemini-2.5-pro\r\n  gemini-2.5-flash-low\r\n  gemini-2.5-flash-medium\r\n  gemini-2.5-flash-high\r\n";
		const parsedCrlf = parserService.parseAntigravityModels(agyTableCrlf);
		const flashCrlf = parsedCrlf.find((m: any) => m.id === 'gemini-2.5-flash');
		assert.ok(flashCrlf);
		assert.deepEqual(flashCrlf.efforts, ['Low', 'Medium', 'High']);
	});

	test('parseCopilotModels extracts choices from help text and prepends auto', () => {
		const helpText = `
Options:
  --model <model>  Model to use (choices: "claude-sonnet-4.5", "gpt-4o", "o1-mini")
`;
		const parsed = parserService.parseCopilotModels(helpText);
		assert.equal(parsed.length, 4);
		assert.equal(parsed[0].id, 'auto');
		assert.equal(parsed[1].id, 'claude-sonnet-4.5');
		assert.equal(parsed[2].id, 'gpt-4o');
		assert.equal(parsed[3].id, 'o1-mini');
	});

	test('parseCopilotModels extracts models from `copilot help config` output and prepends auto', () => {
		const configText = `
Configuration Settings:

  \`includeCoAuthoredBy\`: whether to add a Co-authored-by trailer; defaults to \`true\`.

  \`model\`: AI model to use for Copilot CLI; can be changed with /model command or --model flag option.
    - "claude-sonnet-4.6"
    - "gpt-5.4-mini"
    - "gemini-3.5-flash"

  \`contextTier\`: context window tier for tiered-pricing models (e.g., "default" or "long_context").
    - Can also be set with --context flag (overrides persisted setting)
`;
		const parsed = parserService.parseCopilotModels(configText);
		assert.deepEqual(parsed.map((m: any) => m.id), ['auto', 'claude-sonnet-4.6', 'gpt-5.4-mini', 'gemini-3.5-flash']);
		assert.equal(parsed[0].label, 'Copilot Fusion (Auto - Recommended)');
		assert.equal(parsed[1].label, 'claude-sonnet-4.6 (Paid plan)');
	});

	test('parseCopilotModels handles Windows CRLF line endings in `copilot help config` output', () => {
		const crlfConfigText = "Configuration Settings:\r\n\r\n  `model`: AI model to use for Copilot CLI;\r\n    - \"claude-sonnet-4.6\"\r\n    - \"gpt-5.4-mini\"\r\n\r\n  `contextTier`: context tier\r\n";
		const parsed = parserService.parseCopilotModels(crlfConfigText);
		assert.deepEqual(parsed.map((m: any) => m.id), ['auto', 'claude-sonnet-4.6', 'gpt-5.4-mini']);
	});

	test('parseCopilotModels deduplicates repeated model IDs in config output', () => {
		const duplicateText = `
  \`model\`: AI model to use
    - "claude-sonnet-4.6"
    - "claude-sonnet-4.6"
    - "gpt-5.4-mini"
`;
		const parsed = parserService.parseCopilotModels(duplicateText);
		assert.deepEqual(parsed.map((m: any) => m.id), ['auto', 'claude-sonnet-4.6', 'gpt-5.4-mini']);
	});

	test('parseCopilotModels extracts models from legacy `allowed values` help text', () => {
		const allowedText = `
Options:
  --model <model>  Model to use (allowed values: 'claude-3.5-sonnet', 'gpt-4o')
`;
		const parsed = parserService.parseCopilotModels(allowedText);
		assert.deepEqual(parsed.map((m: any) => m.id), ['auto', 'claude-3.5-sonnet', 'gpt-4o']);
	});

	test('parseCopilotModels falls back to COPILOT_DEFAULT_MODELS when no models match in CLI output', () => {
		assert.deepEqual(parserService.parseCopilotModels(''), COPILOT_DEFAULT_MODELS);
		assert.deepEqual(parserService.parseCopilotModels('Usage: copilot <command> [flags]'), COPILOT_DEFAULT_MODELS);
		assert.equal(COPILOT_DEFAULT_MODELS[0].label, 'Copilot Fusion (Auto - Recommended)');
	});

	test('parseCopilotModels strips `Unavailable models` section and ignores unaccessible plan models', () => {
		const screenWithUnavailable = `
Configuration Settings:
  \`model\`: AI model to use
    - "gpt-4o"

Unavailable models
  - "claude-haiku-5.5"
  - "kimi-k3"
`;
		const parsed = parserService.parseCopilotModels(screenWithUnavailable);
		assert.deepEqual(parsed.map((m: any) => m.id), ['auto', 'gpt-4o']);
		assert.equal(parsed.some((m: any) => m.id === 'claude-haiku-5.5'), false);
		assert.equal(parsed[0].label, 'Copilot Fusion (Auto - Recommended)');
	});

	test('parseCopilotModels restricts choices to Copilot Fusion on free plan', () => {
		const configText = `
  \`model\`: AI model to use
    - "claude-sonnet-4.6"
    - "gpt-5.4-mini"
`;
		const parsed = parserService.parseCopilotModels(configText, true);
		assert.deepEqual(parsed.map((m: any) => m.id), ['auto']);
		assert.equal(parsed[0].label, 'Copilot Fusion (Auto - Recommended)');
	});

	test('getModelDiscoveryArgs returns appropriate CLI arguments per provider', () => {
		assert.deepEqual(parserService.getModelDiscoveryArgs('copilot'), ['help', 'config']);
		assert.deepEqual(parserService.getModelDiscoveryArgs('pi'), ['--list-models']);
		assert.deepEqual(parserService.getModelDiscoveryArgs('antigravity'), ['models']);
		assert.deepEqual(parserService.getModelDiscoveryArgs('claude'), []);
		assert.deepEqual(parserService.getModelDiscoveryArgs('codex'), []);
	});
});

describe('AgyCliService - Session & Provider State', () => {
	test('getConversationId and setConversationId persist per active provider', async () => {
		const { service, currentSettings } = createMockService();

		// Default provider: antigravity
		assert.equal(service.getConversationId(), null);
		service.setConversationId('conv-12345');
		assert.equal(service.getConversationId(), 'conv-12345');
		assert.equal(currentSettings.providers.antigravity.conversationId, 'conv-12345');

		// Switch provider to pi
		currentSettings.activeProvider = 'pi';
		assert.equal(service.getConversationId(), null);
		service.setConversationId('pi-session-abc');
		assert.equal(service.getConversationId(), 'pi-session-abc');
		assert.equal(currentSettings.providers.pi.conversationId, 'pi-session-abc');
		// Ensure antigravity was unchanged
		assert.equal(currentSettings.providers.antigravity.conversationId, 'conv-12345');

		// Reset session
		service.resetSession();
		assert.equal(service.getConversationId(), null);
		assert.equal(currentSettings.providers.pi.conversationId, null);
	});
});

describe('AgyCliService - resolveExecution', () => {
	const { service } = createMockService();
	const resolverService = service as any;

	test('resolves command for WSL with default or configured distro and vault cd prefix', () => {
		const defaultDistroConfig = {
			...DEFAULT_SETTINGS.providers.antigravity,
			useWsl: true,
			cliCommand: 'agy'
		};
		const defaultResolved = resolverService.resolveExecution(defaultDistroConfig, 'antigravity', 'C:\\Users\\test\\vault');
		assert.equal(defaultResolved.command, 'wsl');
		assert.deepEqual(defaultResolved.prefixArgs, ['--cd', '/mnt/c/Users/test/vault', '--', 'agy']);

		const customDistroConfig = {
			...defaultDistroConfig,
			wslDistro: 'Ubuntu-24.04'
		};
		const customResolved = resolverService.resolveExecution(customDistroConfig, 'antigravity', 'C:\\Users\\test\\vault');
		assert.equal(customResolved.command, 'wsl');
		assert.deepEqual(customResolved.prefixArgs, ['-d', 'Ubuntu-24.04', '--cd', '/mnt/c/Users/test/vault', '--', 'agy']);
	});

	test('resolves command for Windows cmd wrappers or standard executables', () => {
		const originalPlatform = process.platform;
		try {
			Object.defineProperty(process, 'platform', { value: 'win32' });

			// Pi on win32 defaults to cmd.exe /c pi (or ~/.pi/agent/bin/pi.cmd if standalone is installed)
			const piConfig = { ...DEFAULT_SETTINGS.providers.pi, cliCommand: 'pi' };
			const piResolved = resolverService.resolveExecution(piConfig, 'pi');
			assert.equal(piResolved.command, 'cmd.exe');
			assert.equal(piResolved.prefixArgs[0], '/c');
			assert.ok(piResolved.prefixArgs[1].endsWith('pi') || piResolved.prefixArgs[1].endsWith('pi.cmd'));

			// .cmd/.bat script
			const batConfig = { ...DEFAULT_SETTINGS.providers.copilot, cliCommand: 'my-copilot.bat' };
			const batResolved = resolverService.resolveExecution(batConfig, 'copilot');
			assert.equal(batResolved.command, 'cmd.exe');
			assert.deepEqual(batResolved.prefixArgs, ['/c', 'my-copilot.bat']);

			// agy on win32 defaults to agy.exe
			const agyConfig = { ...DEFAULT_SETTINGS.providers.antigravity, cliCommand: 'agy' };
			const agyResolved = resolverService.resolveExecution(agyConfig, 'antigravity');
			assert.equal(agyResolved.command, 'agy.exe');
			assert.deepEqual(agyResolved.prefixArgs, []);

			// claude on win32 defaults to claude.exe (or ~/.local/bin/claude.exe if present)
			const claudeConfig = { ...DEFAULT_SETTINGS.providers.claude, cliCommand: 'claude' };
			const claudeResolved = resolverService.resolveExecution(claudeConfig, 'claude');
			assert.ok(claudeResolved.command.endsWith('claude.exe'));
			assert.deepEqual(claudeResolved.prefixArgs, []);

			// codex on win32 runs via cmd.exe /c (npm batch wrapper)
			const codexConfig = { ...DEFAULT_SETTINGS.providers.codex, cliCommand: 'codex' };
			const codexResolved = resolverService.resolveExecution(codexConfig, 'codex');
			assert.equal(codexResolved.command, 'cmd.exe');
			assert.equal(codexResolved.prefixArgs[0], '/c');
			assert.ok(codexResolved.prefixArgs[1].endsWith('codex') || codexResolved.prefixArgs[1].endsWith('codex.cmd'));
		} finally {
			Object.defineProperty(process, 'platform', { value: originalPlatform });
		}
	});

	test('resolves command for Unix/Linux/macOS standard executables without cmd.exe or .exe', () => {
		const originalPlatform = process.platform;
		const originalHome = process.env.HOME;
		try {
			Object.defineProperty(process, 'platform', { value: 'linux' });
			process.env.HOME = '/nonexistent_test_home';

			// Pi on Linux/macOS runs 'pi' directly (no cmd.exe wrapper)
			const piConfig = { ...DEFAULT_SETTINGS.providers.pi, cliCommand: 'pi', useWsl: false };
			const piResolved = resolverService.resolveExecution(piConfig, 'pi');
			assert.equal(piResolved.command, 'pi');
			assert.deepEqual(piResolved.prefixArgs, []);

			// Antigravity on Linux/macOS runs 'agy' directly (no .exe extension)
			const agyConfig = { ...DEFAULT_SETTINGS.providers.antigravity, cliCommand: 'agy', useWsl: false };
			const agyResolved = resolverService.resolveExecution(agyConfig, 'antigravity');
			assert.equal(agyResolved.command, 'agy');
			assert.deepEqual(agyResolved.prefixArgs, []);

			// Copilot on Linux/macOS runs 'copilot' directly
			const copilotConfig = { ...DEFAULT_SETTINGS.providers.copilot, cliCommand: 'copilot', useWsl: false };
			const copilotResolved = resolverService.resolveExecution(copilotConfig, 'copilot');
			assert.equal(copilotResolved.command, 'copilot');
			assert.deepEqual(copilotResolved.prefixArgs, []);

			// Claude on Linux/macOS runs 'claude' directly
			const claudeUnixConfig = { ...DEFAULT_SETTINGS.providers.claude, cliCommand: 'claude', useWsl: false };
			const claudeUnixResolved = resolverService.resolveExecution(claudeUnixConfig, 'claude');
			assert.equal(claudeUnixResolved.command, 'claude');
			assert.deepEqual(claudeUnixResolved.prefixArgs, []);

			// Codex on Linux/macOS runs 'codex' directly
			const codexUnixConfig = { ...DEFAULT_SETTINGS.providers.codex, cliCommand: 'codex', useWsl: false };
			const codexUnixResolved = resolverService.resolveExecution(codexUnixConfig, 'codex');
			assert.equal(codexUnixResolved.command, 'codex');
			assert.deepEqual(codexUnixResolved.prefixArgs, []);

			// Absolute Unix paths (e.g. /usr/local/bin or /opt/homebrew/bin)
			const homebrewConfig = { ...DEFAULT_SETTINGS.providers.antigravity, cliCommand: '/opt/homebrew/bin/agy', useWsl: false };
			const homebrewResolved = resolverService.resolveExecution(homebrewConfig, 'antigravity');
			assert.equal(homebrewResolved.command, '/opt/homebrew/bin/agy');
			assert.deepEqual(homebrewResolved.prefixArgs, []);
		} finally {
			Object.defineProperty(process, 'platform', { value: originalPlatform });
			process.env.HOME = originalHome;
		}
	});
});

describe('formatPromptWithHistory - Multi-Turn Conversation Context', () => {
	test('returns raw prompt when history is empty (Turn 1)', () => {
		const rawPrompt = 'The context: "/path/to/note.md":\n\nImprove the writing of this note';
		const result = formatPromptWithHistory(rawPrompt, []);
		assert.equal(result, rawPrompt);
	});

	test('formats previous turns with context and assistant responses (Turn 2)', () => {
		const history: HistoryTurn[] = [
			{
				role: 'user',
				content: 'Improve the writing of this note',
				attachedNotePath: '/path/to/note.md'
			},
			{
				role: 'assistant',
				content: 'Here is the improved note:\n# Summary\nMuch better text.'
			}
		];
		const currentPrompt = 'The context: "/path/to/note.md":\n\nWrite it back to the original file';
		const result = formatPromptWithHistory(currentPrompt, history);

		assert.ok(result.includes('Previous conversation history:'));
		assert.ok(result.includes('User:\nThe context: "/path/to/note.md":\n\nImprove the writing of this note'));
		assert.ok(result.includes('Assistant:\nHere is the improved note:\n# Summary\nMuch better text.'));
		assert.ok(result.includes('---\n\nCurrent request:\nThe context: "/path/to/note.md":\n\nWrite it back to the original file'));
	});

	test('formats selection context in previous turns', () => {
		const history: HistoryTurn[] = [
			{
				role: 'user',
				content: 'Translate this snippet',
				attachedNotePath: '/path/to/note.md',
				attachedSelection: 'const foo = 42;'
			},
			{
				role: 'assistant',
				content: 'Translated snippet.'
			}
		];
		const result = formatPromptWithHistory('Now optimize it', history);
		assert.ok(result.includes('Regarding the selected text in file "/path/to/note.md":\n"""\nconst foo = 42;\n"""\n\nTranslate this snippet'));
	});

	test('does not duplicate context prefix if user content already has it', () => {
		const history: HistoryTurn[] = [
			{
				role: 'user',
				content: 'The context: "/path/to/note.md":\n\nAlready prefixed',
				attachedNotePath: '/path/to/note.md'
			}
		];
		const result = formatPromptWithHistory('Next turn', history);
		assert.ok(!result.includes('The context: "/path/to/note.md":\n\nThe context:'));
	});

	test('ignores empty or whitespace-only messages', () => {
		const history: HistoryTurn[] = [
			{ role: 'user', content: '   ' },
			{ role: 'assistant', content: '' }
		];
		const result = formatPromptWithHistory('Hello', history);
		assert.equal(result, 'Hello');
	});

	test('limits history to maxHistoryTurns', () => {
		const history: HistoryTurn[] = [
			{ role: 'user', content: 'Turn 1' },
			{ role: 'assistant', content: 'Reply 1' },
			{ role: 'user', content: 'Turn 2' },
			{ role: 'assistant', content: 'Reply 2' },
			{ role: 'user', content: 'Turn 3' },
			{ role: 'assistant', content: 'Reply 3' }
		];
		const result = formatPromptWithHistory('Turn 4', history, { maxHistoryTurns: 2 });
		assert.ok(!result.includes('Turn 1'));
		assert.ok(!result.includes('Turn 2'));
		assert.ok(result.includes('Turn 3'));
		assert.ok(result.includes('Reply 3'));
	});

	test('limits history length when exceeding maxHistoryChars', () => {
		const history: HistoryTurn[] = [
			{ role: 'user', content: 'A'.repeat(500) },
			{ role: 'assistant', content: 'B'.repeat(500) }
		];
		const result = formatPromptWithHistory('Turn 2', history, { maxHistoryChars: 600 });
		assert.ok(result.length < 1000);
		assert.ok(result.includes('Turn 2'));
	});
});

describe('AgyCliService - buildPromptArgs', () => {
	const { service } = createMockService();

	test('pi passes -p without prompt string and appends model and thinking flags', () => {
		const piConfig = {
			...DEFAULT_SETTINGS.providers.pi,
			selectedModel: 'ollama/qwen2.5-coder:1.5b',
			modelEfforts: { 'ollama/qwen2.5-coder:1.5b': 'high' }
		};
		const args = service.buildPromptArgs('pi', piConfig, 'Hello Pi');
		assert.equal(args[0], '-p');
		// Prompt must NOT be an argument on the command line for Pi (it is passed over stdin)
		assert.ok(!args.includes('Hello Pi'));
		assert.ok(args.includes('--model'));
		assert.ok(args.includes('ollama/qwen2.5-coder:1.5b'));
		assert.ok(args.includes('--thinking'));
		assert.ok(args.includes('high'));
	});

	test('pi appends @file arguments when attachedFiles exist on disk', () => {
		const piConfig = {
			...DEFAULT_SETTINGS.providers.pi,
			selectedModel: 'ollama/qwen2.5-coder:1.5b'
		};
		// package.json exists in repo root
		const pkgPath = path.resolve('package.json');
		const args = service.buildPromptArgs('pi', piConfig, 'Summarize note', {
			attachedFiles: [pkgPath, '/nonexistent/file.md']
		});
		assert.equal(args[0], '-p');
		assert.ok(!args.includes('Summarize note'));
		assert.ok(args.includes('--'));
		assert.ok(args.includes(`@${pkgPath}`));
		assert.ok(!args.includes('@/nonexistent/file.md'));
	});

	test('copilot omits --allow-all-tools by default and includes it when disclaimer permission is accepted', () => {
		const copilotConfig = {
			...DEFAULT_SETTINGS.providers.copilot,
			selectedModel: 'auto'
		};
		const defaultArgs = service.buildPromptArgs('copilot', copilotConfig, 'Summarize this');
		assert.equal(defaultArgs[0], '-p');
		assert.equal(defaultArgs[1], 'Summarize this');
		assert.ok(defaultArgs.includes('-s'));
		assert.ok(!defaultArgs.includes('--allow-all-tools'));
		assert.ok(defaultArgs.includes('--output-format'));
		assert.ok(defaultArgs.includes('--model'));
		assert.ok(defaultArgs.includes('auto'));

		const { service: consentedService } = createMockService({ hasAcceptedProcessExecutionDisclaimer: true });
		const consentedArgs = consentedService.buildPromptArgs('copilot', copilotConfig, 'Summarize this');
		assert.ok(consentedArgs.includes('--allow-all-tools'));
	});

	test('antigravity omits --dangerously-skip-permissions by default and includes it when disclaimer permission is accepted', () => {
		const agyConfig = {
			...DEFAULT_SETTINGS.providers.antigravity,
			selectedModel: 'gemini-3.8-flash'
		};
		const defaultArgs = service.buildPromptArgs('antigravity', agyConfig, 'Summarize this');
		assert.equal(defaultArgs[0], '-p');
		assert.equal(defaultArgs[1], 'Summarize this');
		assert.ok(defaultArgs.includes('--output-format'));
		assert.ok(!defaultArgs.includes('--dangerously-skip-permissions'));
		assert.ok(defaultArgs.includes('--model'));

		const { service: consentedService } = createMockService({ hasAcceptedProcessExecutionDisclaimer: true });
		const consentedArgs = consentedService.buildPromptArgs('antigravity', agyConfig, 'Summarize this');
		assert.ok(consentedArgs.includes('--dangerously-skip-permissions'));
	});

	test('claude omits --dangerously-skip-permissions by default and includes it when disclaimer permission is accepted', () => {
		const claudeConfig = {
			...DEFAULT_SETTINGS.providers.claude,
			selectedModel: 'claude-3-7-sonnet',
			modelEfforts: { 'claude-3-7-sonnet': 'High' },
			conversationId: 'session-xyz-123'
		};
		const pkgPath = path.resolve('package.json');
		const defaultArgs = service.buildPromptArgs('claude', claudeConfig, 'Explain quantum computing', {
			attachedFiles: [pkgPath]
		});
		assert.equal(defaultArgs[0], '-p');
		assert.ok(defaultArgs.includes('--output-format'));
		assert.ok(defaultArgs.includes('text'));
		assert.ok(!defaultArgs.includes('--dangerously-skip-permissions'));
		assert.ok(defaultArgs.includes('--model'));
		assert.ok(defaultArgs.includes('claude-3-7-sonnet'));
		assert.ok(defaultArgs.includes('--effort'));
		assert.ok(defaultArgs.includes('high'));
		// Path A: Standalone execution without resume
		assert.ok(!defaultArgs.includes('--resume'));
		assert.ok(defaultArgs.includes('--add-dir'));
		assert.ok(defaultArgs.includes(path.dirname(pkgPath)));

		const { service: consentedService } = createMockService({ hasAcceptedProcessExecutionDisclaimer: true });
		const consentedArgs = consentedService.buildPromptArgs('claude', claudeConfig, 'Explain quantum computing', {
			attachedFiles: [pkgPath]
		});
		assert.ok(consentedArgs.includes('--dangerously-skip-permissions'));
	});

	test('codex passes exec, --skip-git-repo-check, --json, model reasoning effort, and stdin -', () => {
		const codexConfig = {
			...DEFAULT_SETTINGS.providers.codex,
			selectedModel: 'gpt-6-luna',
			modelEfforts: { 'gpt-6-luna': 'Medium' },
			conversationId: 'thread-456-789'
		};
		const pkgPath = path.resolve('package.json');
		const args = service.buildPromptArgs('codex', codexConfig, 'Refactor code', {
			attachedFiles: [pkgPath]
		});
		// Path A: Standalone execution without resume
		assert.equal(args[0], 'exec');
		assert.ok(args.includes('--color'));
		assert.ok(args.includes('never'));
		assert.ok(args.includes('--add-dir'));
		assert.ok(args.includes('--skip-git-repo-check'));
		assert.ok(args.includes('--json'));
		assert.ok(args.includes('-m'));
		assert.ok(args.includes('gpt-6-luna'));
		assert.ok(args.includes('-c'));
		assert.ok(args.includes('model_reasoning_effort="medium"'));
		assert.ok(!args.includes('resume'));
		assert.ok(args.includes(path.dirname(pkgPath)));
		assert.equal(args[args.length - 1], '-');
	});
});

describe('AgyCliService - Multi-Provider Model Cache & Parallel Refresh', () => {
	test('isCacheExpired returns true when lastRetrieved is undefined or expired', () => {
		const { service, currentSettings } = createMockService();
		assert.ok(currentSettings.providers.antigravity);

		// Undefined lastRetrieved
		currentSettings.providers.antigravity.lastRetrieved = undefined;
		assert.equal(service.isCacheExpired('antigravity', 300000), true);

		// Expired: 10 minutes ago
		currentSettings.providers.antigravity.lastRetrieved = Date.now() - 600000;
		assert.equal(service.isCacheExpired('antigravity', 300000), true);

		// Fresh: 1 minute ago
		currentSettings.providers.antigravity.lastRetrieved = Date.now() - 60000;
		assert.equal(service.isCacheExpired('antigravity', 300000), false);
	});

	test('areAnyActiveCachesExpired only evaluates enabled providers', () => {
		const { service, currentSettings } = createMockService();
		const now = Date.now();

		// Set all providers disabled first
		for (const key of Object.keys(currentSettings.providers)) {
			currentSettings.providers[key as any].enabled = false;
			currentSettings.providers[key as any].lastRetrieved = undefined; // expired
		}

		// When none enabled, returns false
		assert.equal(service.areAnyActiveCachesExpired(300000), false);

		// Enable copilot with fresh cache
		currentSettings.providers.copilot.enabled = true;
		currentSettings.providers.copilot.lastRetrieved = now - 10000;
		assert.equal(service.areAnyActiveCachesExpired(300000), false);

		// Enable antigravity with expired cache
		currentSettings.providers.antigravity.enabled = true;
		currentSettings.providers.antigravity.lastRetrieved = now - 400000;
		assert.equal(service.areAnyActiveCachesExpired(300000), true);

		// Mark antigravity fresh
		currentSettings.providers.antigravity.lastRetrieved = now - 5000;
		assert.equal(service.areAnyActiveCachesExpired(300000), false);
	});

	test('refreshAllActiveProviders targets all enabled providers and currentlyEditedProviderId', async () => {
		const { service, currentSettings } = createMockService();

		// Enable claude (claude static fallback returns immediately without CLI)
		currentSettings.providers.claude.enabled = true;
		currentSettings.providers.antigravity.enabled = false;
		currentSettings.providers.copilot.enabled = false;
		currentSettings.providers.pi.enabled = false;
		currentSettings.providers.codex.enabled = false;

		const results = await service.refreshAllActiveProviders('antigravity');

		// Both claude (enabled) and antigravity (currentlyEdited) should be in results
		assert.ok(results.claude);
		assert.ok(results.antigravity);
		assert.equal(results.claude.success, true);
		assert.ok(results.claude.models.length > 0);
	});
});

describe('AgyCliService - Cache-File Fallback & Schema Resilience', () => {
	function createTempHomeService(spawner?: any) {
		const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-cache-test-'));
		const currentSettings: AiChatPluginSettings = {
			...DEFAULT_SETTINGS,
			providers: {
				antigravity: { ...DEFAULT_SETTINGS.providers.antigravity },
				copilot: { ...DEFAULT_SETTINGS.providers.copilot },
				pi: { ...DEFAULT_SETTINGS.providers.pi },
				claude: { ...DEFAULT_SETTINGS.providers.claude },
				codex: { ...DEFAULT_SETTINGS.providers.codex },
				custom: { ...DEFAULT_SETTINGS.providers.custom }
			}
		};
		const mockApp = {
			vault: {
				adapter: { getBasePath: () => tempHome }
			}
		} as any;

		const defaultSpawner = (() => {
			const proc = new EventEmitter() as any;
			proc.stdout = new EventEmitter();
			proc.stderr = new EventEmitter();
			proc.kill = () => true;
			process.nextTick(() => proc.emit('close', 0, null));
			return proc;
		}) as any;

		const service = new AgyCliService(
			mockApp,
			() => currentSettings,
			async (newSettings) => { Object.assign(currentSettings, newSettings); },
			spawner || defaultSpawner,
			undefined,
			() => tempHome
		);

		return {
			tempHome,
			service,
			cleanup: () => fs.rmSync(tempHome, { recursive: true, force: true })
		};
	}

	test('Codex falls back to CODEX_DEFAULT_MODELS with isFallback=true when models_cache.json is missing', async () => {
		const { service, cleanup } = createTempHomeService();
		try {
			const res = await service.fetchAvailableModels('codex');
			assert.equal(res.success, true);
			assert.equal(res.isFallback, true);
			assert.deepEqual(res.models, CODEX_DEFAULT_MODELS);
			assert.equal(res.error, undefined);
		} finally {
			cleanup();
		}
	});

	test('Codex falls back with descriptive error when models_cache.json has invalid JSON', async () => {
		const { tempHome, service, cleanup } = createTempHomeService();
		try {
			const codexDir = path.join(tempHome, '.codex');
			fs.mkdirSync(codexDir, { recursive: true });
			fs.writeFileSync(path.join(codexDir, 'models_cache.json'), '{ invalid json', 'utf8');

			const res = await service.fetchAvailableModels('codex');
			assert.equal(res.success, true);
			assert.equal(res.isFallback, true);
			assert.deepEqual(res.models, CODEX_DEFAULT_MODELS);
			assert.ok(res.error?.includes('unreadable or invalid JSON'));
		} finally {
			cleanup();
		}
	});

	test('Codex falls back with descriptive error when models_cache.json schema changes', async () => {
		const { tempHome, service, cleanup } = createTempHomeService();
		try {
			const codexDir = path.join(tempHome, '.codex');
			fs.mkdirSync(codexDir, { recursive: true });
			fs.writeFileSync(path.join(codexDir, 'models_cache.json'), JSON.stringify({ data: [{ id: 'gpt-6' }] }), 'utf8');

			const res = await service.fetchAvailableModels('codex');
			assert.equal(res.success, true);
			assert.equal(res.isFallback, true);
			assert.deepEqual(res.models, CODEX_DEFAULT_MODELS);
			assert.ok(res.error?.includes('unrecognized schema'));
		} finally {
			cleanup();
		}
	});

	test('Codex parses valid models_cache.json and prepends config.toml model', async () => {
		const { tempHome, service, cleanup } = createTempHomeService();
		try {
			const codexDir = path.join(tempHome, '.codex');
			fs.mkdirSync(codexDir, { recursive: true });
			fs.writeFileSync(path.join(codexDir, 'models_cache.json'), JSON.stringify({
				models: [
					{
						slug: 'gpt-6-luna',
						display_name: 'GPT-6 Luna',
						visibility: 'list',
						supported_in_api: true,
						default_reasoning_level: 'medium',
						supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }]
					},
					{
						slug: 'hidden-model',
						visibility: 'hide',
						supported_in_api: true
					}
				]
			}), 'utf8');
			fs.writeFileSync(path.join(codexDir, 'config.toml'), "model = 'custom-codex-model'\n", 'utf8');

			const res = await service.fetchAvailableModels('codex');
			assert.equal(res.success, true);
			assert.equal(res.isFallback, false);
			assert.equal(res.error, undefined);
			assert.equal(res.models.length, 2);
			assert.equal(res.models[0].id, 'custom-codex-model');
			assert.equal(res.models[1].id, 'gpt-6-luna');
			assert.deepEqual(res.models[1].efforts, ['Low', 'Medium', 'High']);
			assert.equal(res.models[1].defaultEffort, 'Medium');
		} finally {
			cleanup();
		}
	});

	test('Copilot getLocalCopilotModels (Ollama probe) is removed', () => {
		const { service, cleanup } = createTempHomeService();
		try {
			assert.equal((service as any).getLocalCopilotModels, undefined);
		} finally {
			cleanup();
		}
	});

	test('Copilot getCopilotPlanStatus handles missing, free, and malformed copilot-user-cache.json', () => {
		const { tempHome, service, cleanup } = createTempHomeService();
		try {
			// Missing cache -> defaults to { isFree: false }
			assert.deepEqual(service.getCopilotPlanStatus(), { isFree: false });

			const cacheDir = path.join(tempHome, '.cache', 'copilot');
			fs.mkdirSync(cacheDir, { recursive: true });
			const cacheFile = path.join(cacheDir, 'copilot-user-cache.json');

			// Free plan with // comments
			fs.writeFileSync(cacheFile, '// comment\n{"copilotUserCache":{"u":{"response":{"access_type_sku":"free_limited_copilot"}}}}', 'utf8');
			assert.deepEqual(service.getCopilotPlanStatus(), { isFree: true });

			// Unexpected schema -> falls back to { isFree: false }
			fs.writeFileSync(cacheFile, '{"unexpected": true}', 'utf8');
			assert.deepEqual(service.getCopilotPlanStatus(), { isFree: false });

			// Corrupt JSON -> falls back to { isFree: false }
			fs.writeFileSync(cacheFile, '{not valid json', 'utf8');
			assert.deepEqual(service.getCopilotPlanStatus(), { isFree: false });
		} finally {
			cleanup();
		}
	});

	test('Antigravity checkAuthStatus ignores corrupt oauth_creds.json and falls back to CLI probe', async () => {
		const unauthSpawner = (() => {
			const proc = new EventEmitter() as any;
			proc.stdout = new EventEmitter();
			proc.stderr = new EventEmitter();
			proc.kill = () => true;
			process.nextTick(() => {
				proc.stderr.emit('data', Buffer.from('Not authenticated. Please sign in.'));
				proc.emit('close', 1, null);
			});
			return proc;
		}) as any;

		const { tempHome, service, cleanup } = createTempHomeService(unauthSpawner);
		try {
			const geminiDir = path.join(tempHome, '.gemini');
			fs.mkdirSync(geminiDir, { recursive: true });
			fs.writeFileSync(path.join(geminiDir, 'oauth_creds.json'), '{corrupt', 'utf8');

			const auth = await service.checkAuthStatus('antigravity');
			assert.equal(auth.loggedIn, false);
			assert.ok(auth.error?.includes('not signed in'));
		} finally {
			cleanup();
		}
	});

	test('parseAntigravityModels groups xhigh effort level with low/medium/high', () => {
		const { service, cleanup } = createTempHomeService();
		try {
			const raw = [
				'gemini-4-neon-low\tGemini 4 Neon (Low)',
				'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
				'gemini-4-neon-high\tGemini 4 Neon (High)',
				'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)'
			].join('\n');
			const parsed = (service as any).parseAntigravityModels(raw);
			assert.equal(parsed.length, 1);
			assert.equal(parsed[0].id, 'gemini-4-neon');
			assert.deepEqual(parsed[0].efforts, ['Low', 'Medium', 'High', 'Xhigh']);
			assert.equal(parsed[0].effortModelMap.xhigh, 'gemini-4-neon-xhigh');
		} finally {
			cleanup();
		}
	});
});

describe('AgyCliService - Argument Tokenization, Validation & cmd.exe Escaping', () => {
	test('buildPromptArgs tokenizes quoted extraCliFlags and rejects dangerous metacharacters', () => {
		const { service, currentSettings } = createMockService();

		const validArgs = service.buildPromptArgs('antigravity', {
			...currentSettings.providers.antigravity,
			defaultMode: 'plan',
			extraCliFlags: '--system-prompt "Be concise and clear" --add-dir "C:\\Program Files (x86)\\vault"'
		}, 'Hello');

		assert.ok(validArgs.includes('--mode=plan'));
		assert.ok(validArgs.includes('--system-prompt'));
		assert.ok(validArgs.includes('Be concise and clear'));
		assert.ok(validArgs.includes('--add-dir'));
		assert.ok(validArgs.includes('C:\\Program Files (x86)\\vault'));

		const invalidArgs = service.buildPromptArgs('antigravity', {
			...currentSettings.providers.antigravity,
			defaultMode: 'plan & calc',
			extraCliFlags: '--verbose && whoami'
		}, 'Hello');

		assert.ok(!invalidArgs.some(a => a.startsWith('--mode=')), 'Invalid defaultMode should be ignored');
		assert.ok(!invalidArgs.includes('whoami'), 'Invalid extraCliFlags should be ignored');
		assert.ok(!invalidArgs.includes('&&'), 'Invalid extraCliFlags should be ignored');
	});

	test('sendPrompt escapes bare cmd.exe metacharacters when invoking cmd.exe on Windows', async () => {
		const originalPlatform = process.platform;
		let capturedCommand = '';
		let capturedArgs: string[] = [];

		const mockSpawner = ((command: string, args: string[]) => {
			capturedCommand = command;
			capturedArgs = args;
			const proc = new EventEmitter() as any;
			proc.stdin = { write: () => {}, end: () => {}, on: () => {} };
			proc.stdout = new EventEmitter();
			proc.stderr = new EventEmitter();
			proc.killed = false;
			setImmediate(() => proc.emit('close', 0));
			return proc;
		}) as any;

		try {
			Object.defineProperty(process, 'platform', { value: 'win32' });
			const { service, currentSettings } = createMockService({}, mockSpawner);
			currentSettings.activeProvider = 'copilot';
			currentSettings.providers.copilot.enabled = true;
			currentSettings.providers.copilot.cliCommand = 'my-copilot.cmd';

			await service.sendPrompt('foo&calc', { onChunk: () => {}, onComplete: () => {}, onError: () => {} });

			assert.equal(capturedCommand, 'cmd.exe');
			assert.equal(capturedArgs[0], '/c');
			assert.equal(capturedArgs[1], 'my-copilot.cmd');
			assert.equal(capturedArgs[2], '-p');
			assert.equal(capturedArgs[3], 'foo^&calc');
		} finally {
			Object.defineProperty(process, 'platform', { value: originalPlatform });
		}
	});
});




