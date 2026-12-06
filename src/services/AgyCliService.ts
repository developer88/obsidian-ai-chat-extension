import { spawn, ChildProcess } from 'child_process';
import { existsSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import * as path from 'path';
import type { App } from 'obsidian';
import {
	AiChatPluginSettings,
	CliStreamCallbacks,
	ModelDefinition,
	ModelDiscoveryResult,
	AiProviderId,
	ProviderConfig,
	ANTIGRAVITY_MODELS,
	PI_DEFAULT_MODELS,
	COPILOT_DEFAULT_MODELS,
	CLAUDE_DEFAULT_MODELS,
	CODEX_DEFAULT_MODELS,
	DEFAULT_PROVIDER_CONFIGS,
	PROVIDER_METADATA
} from '../types';
import {
	DANGEROUS_CLI_COMMAND_REGEX,
	DANGEROUS_UNQUOTED_ARG_CHARS_REGEX,
	escapeCmdExeArg,
	parseAndValidateCliArgs,
	sanitizeWslDistro
} from '../utils/cliArgs';

export interface HistoryTurn {
	role: 'user' | 'assistant';
	content: string;
	attachedNotePath?: string;
	attachedSelection?: string;
	attachedContextPath?: string;
	attachedContextScope?: 'file' | 'folder';
}

export interface HistoryFormatOptions {
	maxHistoryTurns?: number;
	maxHistoryChars?: number;
}

export interface SendPromptOptions {
	attachedFiles?: string[];
}

export function formatPromptWithHistory(
	currentPrompt: string,
	history: HistoryTurn[],
	options?: HistoryFormatOptions
): string {
	const maxTurns = options?.maxHistoryTurns ?? 6;
	const maxChars = options?.maxHistoryChars ?? 16000;

	// Filter out empty or whitespace-only messages
	const validTurns = history.filter(turn => turn.content && turn.content.trim().length > 0);
	if (validTurns.length === 0) {
		return currentPrompt;
	}

	// Slice the most recent turns up to maxTurns
	const recentTurns = validTurns.slice(-maxTurns);

	// Format each turn
	const formattedTurns: string[] = [];
	for (const turn of recentTurns) {
		if (turn.role === 'user') {
			let userBody = turn.content.trim();
			let prefixes = '';
			if (turn.attachedContextPath && !userBody.includes(turn.attachedContextPath)) {
				prefixes += `Here is the context: "${turn.attachedContextPath}":\n\n`;
			}
			if (turn.attachedNotePath && !userBody.includes(turn.attachedNotePath)) {
				if (turn.attachedSelection) {
					prefixes += `Regarding the selected text in file "${turn.attachedNotePath}":\n"""\n${turn.attachedSelection}\n"""\n\n`;
				} else {
					prefixes += `The context: "${turn.attachedNotePath}":\n\n`;
				}
			}
			formattedTurns.push(`User:\n${prefixes}${userBody}`);
		} else {
			formattedTurns.push(`Assistant:\n${turn.content.trim()}`);
		}
	}

	// Work backwards from latest turn to ensure total length does not exceed maxChars
	const selectedTurns: string[] = [];
	let currentLength = 0;

	for (let i = formattedTurns.length - 1; i >= 0; i--) {
		let turnText = formattedTurns[i];
		// If a single turn itself is larger than maxChars, truncate it
		if (turnText.length > maxChars) {
			turnText = turnText.slice(0, maxChars - 80) + '\n\n[... content truncated for length ...]';
		}

		if (currentLength + turnText.length + 2 > maxChars && selectedTurns.length > 0) {
			break;
		}

		selectedTurns.unshift(turnText);
		currentLength += turnText.length + 2;
	}

	if (selectedTurns.length === 0) {
		return currentPrompt;
	}

	const historyBlock = selectedTurns.join('\n\n');

	return `Previous conversation history:

${historyBlock}

---

Current request:
${currentPrompt}`;
}

/**
 * Resolves the user's home directory across platforms using Node's standard `os.homedir()`.
 * Avoids direct reads of identity-related environment variables (such as USERPROFILE or HOME).
 */
export function getUserHomeDir(): string {
	try {
		return homedir() || '';
	} catch {
		return '';
	}
}

export class AgyCliService {
	private activeProcess: ChildProcess | null = null;

	constructor(
		private app: App,
		private getSettings: () => AiChatPluginSettings,
		private saveSettings: (settings: AiChatPluginSettings) => Promise<void>,
		private spawner: typeof spawn = spawn,
		private onNotice?: (message: string) => void,
		private getHomeDir: () => string = getUserHomeDir
	) {}

	public getActiveProviderConfig(): ProviderConfig {
		const settings = this.getSettings();
		const providerId = settings.activeProvider || 'antigravity';
		if (!settings.providers || !settings.providers[providerId]) {
			return DEFAULT_PROVIDER_CONFIGS[providerId] || DEFAULT_PROVIDER_CONFIGS.antigravity;
		}
		return settings.providers[providerId];
	}

	public getConversationId(): string | null {
		const config = this.getActiveProviderConfig();
		return config.conversationId || null;
	}

	public setConversationId(id: string | null): void {
		const settings = this.getSettings();
		const providerId = settings.activeProvider || 'antigravity';
		if (settings.providers && settings.providers[providerId]) {
			settings.providers[providerId].conversationId = id;
			void this.saveSettings(settings);
		}
	}

	public isRunning(): boolean {
		return this.activeProcess !== null && !this.activeProcess.killed;
	}

	public abort(): void {
		const proc = this.activeProcess;
		this.activeProcess = null;
		if (proc && !proc.killed) {
			try {
				proc.kill('SIGINT');
				const timer = setTimeout(() => {
					if (proc.exitCode == null && proc.signalCode == null) {
						try {
							proc.kill('SIGTERM');
						} catch {
							// Process may have already exited
						}
					}
				}, 400);
				if (typeof timer.unref === 'function') {
					timer.unref();
				}
				if (typeof proc.once === 'function') {
					const clear = () => clearTimeout(timer);
					proc.once('close', clear);
					proc.once('exit', clear);
				}
			} catch (e) {
				console.error('[Sidecar AI] Error killing process:', e);
			}
		}
	}

	public resetSession(): void {
		this.abort();
		this.setConversationId(null);
	}

	private getVaultBasePath(): string {
		const adapter = this.app.vault.adapter as { getBasePath?: () => string } | undefined;
		if (adapter && typeof adapter.getBasePath === 'function') {
			return adapter.getBasePath();
		}
		return typeof process !== 'undefined' && process.cwd ? process.cwd() : '';
	}

	public toWslPath(winPath: string): string {
		const match = winPath.match(/^([a-zA-Z]):[\\/](.*)$/);
		if (match) {
			const drive = match[1].toLowerCase();
			const rest = match[2].replace(/\\/g, '/');
			return `/mnt/${drive}/${rest}`;
		}
		return winPath.replace(/\\/g, '/');
	}

	public static sanitizeCliCommand(rawCmd: string, defaultCmd: string): string {
		const trimmed = (rawCmd || defaultCmd).trim();
		// Disallow dangerous shell metacharacters that could enable command chaining or cmd.exe parsing
		if (DANGEROUS_CLI_COMMAND_REGEX.test(trimmed)) {
			console.warn(`[Sidecar AI] Dangerous shell metacharacters detected in CLI command: "${trimmed}". Falling back to default.`);
			return defaultCmd;
		}
		return trimmed;
	}

	public static getSpawnEnvironment(): NodeJS.ProcessEnv {
		// Preserve inherited process environment for spawned CLI processes,
		// with minimal operational overrides (PAGER=cat, CI=1).
		const env: NodeJS.ProcessEnv = Object.assign({}, process.env, {
			PAGER: 'cat',
			CI: '1',
		});

		const home = getUserHomeDir();

		// Normalize PATH casing: on Windows, process.env often has `Path` instead of `PATH`.
		// Copying into a plain object and assigning `env.PATH` would leave both `Path` and `PATH` keys.
		let currentPath = '';
		for (const key of Object.keys(env)) {
			if (key.toUpperCase() === 'PATH') {
				const val = env[key];
				if (!currentPath && val) {
					currentPath = val;
				}
				delete env[key];
			}
		}

		// On macOS/Linux GUI apps (like Obsidian launched via Finder/Dock), PATH often lacks Homebrew and user binaries.
		// Prepend standard binary paths so node, pi, agy, copilot can be located by /usr/bin/env shebangs.
		if (process.platform === 'darwin' || process.platform === 'linux') {
			const extraPaths = [
				home ? path.posix.join(home, '.pi', 'agent', 'bin') : '',
				home ? path.posix.join(home, '.local', 'bin') : '',
				home ? path.posix.join(home, '.cargo', 'bin') : '',
				'/opt/homebrew/bin',
				'/opt/homebrew/sbin',
				'/usr/local/bin',
				'/usr/local/sbin',
				'/usr/bin',
				'/bin',
				'/usr/sbin',
				'/sbin'
			].filter(Boolean);
			const currentSegments = currentPath.split(':').filter(Boolean);
			for (const p of extraPaths) {
				if (!currentSegments.includes(p)) {
					currentSegments.push(p);
				}
			}
			env.PATH = currentSegments.join(':');
		} else if (process.platform === 'win32') {
			// On Windows Electron apps, PATH often lacks user-installed CLI paths when launched from Desktop or Start Menu
			// (e.g. Pi agent non-npm install in ~/.pi/agent/bin, Antigravity in LocalAppData, etc.)
			const localAppData = home ? path.win32.join(home, 'AppData', 'Local') : '';
			const appData = home ? path.win32.join(home, 'AppData', 'Roaming') : '';

			const winExtraPaths = [
				home ? path.win32.join(home, '.pi', 'agent', 'bin') : '',
				home ? path.win32.join(home, '.local', 'bin') : '',
				localAppData ? path.win32.join(localAppData, 'agy', 'bin') : '',
				localAppData ? path.win32.join(localAppData, 'Programs', 'Antigravity', 'bin') : '',
				localAppData ? path.win32.join(localAppData, 'Programs', 'Antigravity IDE', 'bin') : '',
				localAppData ? path.win32.join(localAppData, 'Programs', 'experienced-llms', 'bin') : '',
				localAppData ? path.win32.join(localAppData, 'Microsoft', 'WinGet', 'Links') : '',
				home ? path.win32.join(home, '.cargo', 'bin') : '',
				appData ? path.win32.join(appData, 'npm') : ''
			].filter(Boolean);

			const currentSegments = currentPath.split(';').filter(Boolean);
			for (const p of winExtraPaths) {
				if (!currentSegments.some(s => s.toLowerCase() === p.toLowerCase())) {
					currentSegments.unshift(p);
				}
			}
			env.PATH = currentSegments.join(';');
		} else if (currentPath) {
			env.PATH = currentPath;
		}
		return env;
	}

	private resolveExecution(
		config: ProviderConfig,
		targetProvider: AiProviderId,
		vaultPath?: string
	): { command: string; prefixArgs: string[] } {
		const defaultCmd = PROVIDER_METADATA[targetProvider]?.defaultCmd || 'agy';
		const rawCmd = AgyCliService.sanitizeCliCommand(config.cliCommand, defaultCmd);

		if (config.useWsl) {
			const prefixArgs: string[] = [];
			const distro = sanitizeWslDistro(config.wslDistro);
			if (distro) {
				prefixArgs.push('-d', distro);
			}
			if (vaultPath) {
				prefixArgs.push('--cd', this.toWslPath(vaultPath));
			}
			prefixArgs.push('--', rawCmd);
			return { command: 'wsl', prefixArgs };
		}

		const home = getUserHomeDir();

		if (process.platform === 'win32') {
			let resolvedCmd = rawCmd;
			const appData = home ? path.win32.join(home, 'AppData', 'Roaming') : '';

			// Pi Agent standalone updater installs into ~/.pi/agent/bin/pi.cmd instead of global npm
			if (targetProvider === 'pi' && (rawCmd.toLowerCase() === 'pi' || rawCmd.toLowerCase() === 'pi.cmd')) {
				const piCmdCandidate = home ? path.win32.join(home, '.pi', 'agent', 'bin', 'pi.cmd') : '';
				if (piCmdCandidate && existsSync(piCmdCandidate)) {
					resolvedCmd = piCmdCandidate;
				}
			}

			// Claude CLI native install into ~/.local/bin/claude.exe or npm %APPDATA%\npm\claude.cmd
			if (targetProvider === 'claude' && (rawCmd.toLowerCase() === 'claude' || rawCmd.toLowerCase() === 'claude.exe' || rawCmd.toLowerCase() === 'claude.cmd')) {
				const claudeNativeCandidate = home ? path.win32.join(home, '.local', 'bin', 'claude.exe') : '';
				const claudeNpmCandidate = appData ? path.win32.join(appData, 'npm', 'claude.cmd') : '';
				if (claudeNativeCandidate && existsSync(claudeNativeCandidate)) {
					resolvedCmd = claudeNativeCandidate;
				} else if (claudeNpmCandidate && existsSync(claudeNpmCandidate)) {
					resolvedCmd = claudeNpmCandidate;
				}
			}

			// Codex CLI npm global install into %APPDATA%\npm\codex.cmd
			if (targetProvider === 'codex' && (rawCmd.toLowerCase() === 'codex' || rawCmd.toLowerCase() === 'codex.cmd')) {
				const codexCandidate = appData ? path.win32.join(appData, 'npm', 'codex.cmd') : '';
				if (codexCandidate && existsSync(codexCandidate)) {
					resolvedCmd = codexCandidate;
				}
			}

			if (
				targetProvider === 'pi' ||
				targetProvider === 'codex' ||
				rawCmd.toLowerCase() === 'pi' ||
				rawCmd.toLowerCase() === 'codex' ||
				resolvedCmd.toLowerCase().endsWith('.cmd') ||
				resolvedCmd.toLowerCase().endsWith('.bat')
			) {
				return { command: 'cmd.exe', prefixArgs: ['/c', resolvedCmd] };
			}
			if (!resolvedCmd.toLowerCase().endsWith('.exe') && !resolvedCmd.includes('\\') && !resolvedCmd.includes('/')) {
				return { command: `${resolvedCmd}.exe`, prefixArgs: [] };
			}
			return { command: resolvedCmd, prefixArgs: [] };
		}

		// On Unix/Linux/macOS, check standalone binary paths
		if (home && !home.includes('\\') && !home.includes(':')) {
			if (targetProvider === 'pi' && rawCmd === 'pi') {
				const piCandidate = path.posix.join(home, '.pi', 'agent', 'bin', 'pi');
				if (existsSync(piCandidate)) {
					return { command: piCandidate, prefixArgs: [] };
				}
			}
			if (targetProvider === 'claude' && rawCmd === 'claude') {
				const claudeCandidate = path.posix.join(home, '.local', 'bin', 'claude');
				if (existsSync(claudeCandidate)) {
					return { command: claudeCandidate, prefixArgs: [] };
				}
			}
		}

		return { command: rawCmd, prefixArgs: [] };
	}

	public async checkCliInstalled(providerId?: AiProviderId): Promise<boolean> {
		const settings = this.getSettings();
		const targetProvider = providerId || settings.activeProvider || 'antigravity';
		const config = (settings.providers && settings.providers[targetProvider]) || DEFAULT_PROVIDER_CONFIGS[targetProvider];

		return new Promise((resolve) => {
			const { command, prefixArgs } = this.resolveExecution(config, targetProvider);
			const args = [...prefixArgs, '--version'];

			try {
				const child = this.spawner(command, args, {
					env: AgyCliService.getSpawnEnvironment(),
					shell: false,
					timeout: 5000,
					stdio: ['ignore', 'pipe', 'pipe']
				});
				child.on('error', () => resolve(false));
				child.on('close', (code) => resolve(code === 0));
			} catch {
				resolve(false);
			}
		});
	}

	public getModelDiscoveryArgs(targetProvider: AiProviderId): string[] {
		if (targetProvider === 'copilot') {
			return ['help', 'config'];
		}
		if (targetProvider === 'pi') {
			return ['--list-models'];
		}
		if (targetProvider === 'claude' || targetProvider === 'codex') {
			return [];
		}
		return ['models'];
	}

	public async checkAuthStatus(providerId?: AiProviderId): Promise<{ loggedIn: boolean; error?: string }> {
		const settings = this.getSettings();
		const targetProvider = providerId || settings.activeProvider || 'antigravity';
		const config = (settings.providers && settings.providers[targetProvider]) || DEFAULT_PROVIDER_CONFIGS[targetProvider];

		if (targetProvider === 'claude') {
			try {
				const { command, prefixArgs } = this.resolveExecution(config, 'claude');
				const authChild = this.spawner(command, [...prefixArgs, 'auth', 'status'], {
					env: AgyCliService.getSpawnEnvironment(),
					shell: false,
					timeout: 5000,
					stdio: ['ignore', 'pipe', 'pipe']
				});
				let authStdout = '';
				authChild.stdout?.on('data', (d: Buffer) => {
					authStdout += d.toString();
				});
				await new Promise<void>((r) => {
					authChild.on('close', () => r());
					authChild.on('error', () => r());
				});
				if (authStdout.trim()) {
					try {
						const statusObj = JSON.parse(authStdout) as { loggedIn?: boolean; authMethod?: string };
						if (statusObj.loggedIn === false) {
							return {
								loggedIn: false,
								error: 'Claude Code CLI is installed, but not signed in. Run "claude auth login" in your terminal to sign in.'
							};
						}
					} catch {
						// Ignore JSON parse error
					}
				}
				return { loggedIn: true };
			} catch {
				return { loggedIn: true };
			}
		}

		if (targetProvider === 'codex') {
			try {
				const { command, prefixArgs } = this.resolveExecution(config, 'codex');
				const authChild = this.spawner(command, [...prefixArgs, 'login', 'status'], {
					env: AgyCliService.getSpawnEnvironment(),
					shell: false,
					timeout: 5000,
					stdio: ['ignore', 'pipe', 'pipe']
				});
				let authOut = '';
				authChild.stdout?.on('data', (d: Buffer) => { authOut += d.toString(); });
				authChild.stderr?.on('data', (d: Buffer) => { authOut += d.toString(); });
				const exitCode = await new Promise<number | null>((r) => {
					authChild.on('close', (code) => r(code));
					authChild.on('error', () => r(null));
				});
				const lower = authOut.toLowerCase();
				if (
					(exitCode !== null && exitCode !== 0) ||
					lower.includes('not logged in') ||
					lower.includes('logged out') ||
					lower.includes('not authenticated')
				) {
					return {
						loggedIn: false,
						error: 'OpenAI Codex CLI is installed, but not signed in. Run "codex login" in your terminal to sign in.'
					};
				}
				return { loggedIn: true };
			} catch {
				return { loggedIn: true };
			}
		}

		if (targetProvider === 'copilot') {
			try {
				const env = AgyCliService.getSpawnEnvironment();
				if (env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN) {
					return { loggedIn: true };
				}

				let ghAuthFailed = false;
				try {
					const ghCmd = process.platform === 'win32' ? 'gh.exe' : 'gh';
					const ghChild = this.spawner(ghCmd, ['auth', 'status'], {
						env,
						shell: false,
						timeout: 5000,
						stdio: ['ignore', 'pipe', 'pipe']
					});
					let ghOut = '';
					ghChild.stdout?.on('data', (d: Buffer) => { ghOut += d.toString(); });
					ghChild.stderr?.on('data', (d: Buffer) => { ghOut += d.toString(); });
					const ghCode = await new Promise<number | null>((r) => {
						ghChild.on('close', (code) => r(code));
						ghChild.on('error', () => r(null));
					});
					if (ghCode === 0 && (ghOut.toLowerCase().includes('logged in') || ghOut.toLowerCase().includes('active account: true'))) {
						return { loggedIn: true };
					}
					if (ghCode !== null && ghCode !== 0 && ghOut.toLowerCase().includes('not logged in')) {
						ghAuthFailed = true;
					}
				} catch {
					// gh binary not present, proceed
				}

				const home = this.getHomeDir();
				const copilotDir = home ? path.join(home, '.copilot') : '';
				const hasCopilotConfig = copilotDir && existsSync(copilotDir) && (
					existsSync(path.join(copilotDir, 'config.json')) ||
					existsSync(path.join(copilotDir, 'session-store.db')) ||
					existsSync(path.join(copilotDir, 'settings.json'))
				);

				if (!hasCopilotConfig && ghAuthFailed) {
					return {
						loggedIn: false,
						error: 'GitHub Copilot CLI is installed, but not signed in. Run "copilot login" in your terminal to authenticate.'
					};
				}

				return { loggedIn: true };
			} catch {
				return { loggedIn: true };
			}
		}

		if (targetProvider === 'antigravity') {
			try {
				const home = this.getHomeDir();
				const oauthPath = home ? path.join(home, '.gemini', 'oauth_creds.json') : '';
				const googleAccountsPath = home ? path.join(home, '.gemini', 'google_accounts.json') : '';
				const hasValidCredsFile = [oauthPath, googleAccountsPath].some((filePath) => {
					if (!filePath || !existsSync(filePath)) return false;
					try {
						const raw = readFileSync(filePath, 'utf8').trim();
						if (!raw) return false;
						const parsed: unknown = JSON.parse(raw);
						return parsed !== null && typeof parsed === 'object' && Object.keys(parsed).length > 0;
					} catch (e) {
						console.warn(`[Sidecar AI] Could not parse Antigravity auth file (${filePath}):`, e);
						return false;
					}
				});

				if (hasValidCredsFile) {
					return { loggedIn: true };
				}

				const { command, prefixArgs } = this.resolveExecution(config, 'antigravity');
				const child = this.spawner(command, [...prefixArgs, 'models'], {
					env: AgyCliService.getSpawnEnvironment(),
					shell: false,
					timeout: 7000,
					stdio: ['ignore', 'pipe', 'pipe']
				});
				let out = '';
				child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
				child.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
				const exitCode = await new Promise<number | null>((r) => {
					child.on('close', (code) => r(code));
					child.on('error', () => r(null));
				});
				const lower = out.toLowerCase();
				if (
					(exitCode !== null && exitCode !== 0) ||
					lower.includes('not authenticated') ||
					lower.includes('401') ||
					lower.includes('please sign in') ||
					lower.includes('authentication failed')
				) {
					return {
						loggedIn: false,
						error: 'Google Antigravity CLI is installed, but not signed in. Run "agy" in your terminal to authenticate.'
					};
				}
				return { loggedIn: true };
			} catch {
				return { loggedIn: true };
			}
		}

		return { loggedIn: true };
	}

	public async fetchAvailableModels(providerId?: AiProviderId): Promise<ModelDiscoveryResult> {
		const settings = this.getSettings();
		const targetProvider = providerId || settings.activeProvider || 'antigravity';
		const config = (settings.providers && settings.providers[targetProvider]) || DEFAULT_PROVIDER_CONFIGS[targetProvider];

		if (targetProvider === 'claude') {
			const auth = await this.checkAuthStatus('claude');
			if (settings.providers?.[targetProvider]) {
				settings.providers[targetProvider].cachedModels = CLAUDE_DEFAULT_MODELS;
				settings.providers[targetProvider].lastRetrieved = Date.now();
				await this.saveSettings(settings);
			}
			return {
				success: true,
				models: CLAUDE_DEFAULT_MODELS,
				isFallback: !auth.loggedIn,
				error: auth.error
			};
		}
		if (targetProvider === 'codex') {
			const home = this.getHomeDir();
			const { models, usedFallback, cacheError } = this.readCodexModelsCache(home);

			try {
				const configPath = home ? path.join(home, '.codex', 'config.toml') : '';
				if (configPath && existsSync(configPath)) {
					const content = readFileSync(configPath, 'utf8');
					const modelMatch = content.match(/^\s*model\s*=\s*["']([^"'\r\n]+)["']/m);
					if (modelMatch && modelMatch[1]) {
						const configuredModel = modelMatch[1].trim();
						const existingIdx = models.findIndex(m => m.id === configuredModel);
						if (existingIdx > 0) {
							const [found] = models.splice(existingIdx, 1);
							models.unshift(found);
						} else if (existingIdx === -1) {
							models.unshift({
								id: configuredModel,
								label: `${configuredModel} (Configured)`,
								efforts: ['Low', 'Medium', 'High'],
								defaultEffort: 'Low'
							});
						}
					}
				}
			} catch (e) {
				console.warn('[Sidecar AI] Error reading Codex config.toml:', e);
			}
			const auth = await this.checkAuthStatus('codex');
			if (settings.providers?.[targetProvider]) {
				settings.providers[targetProvider].cachedModels = models;
				settings.providers[targetProvider].lastRetrieved = Date.now();
				await this.saveSettings(settings);
			}
			return {
				success: true,
				models,
				isFallback: usedFallback || !auth.loggedIn,
				error: auth.error || cacheError
			};
		}
		const defaultModelsForProvider = targetProvider === 'antigravity'
			? ANTIGRAVITY_MODELS
			: (targetProvider === 'pi'
				? PI_DEFAULT_MODELS
				: (targetProvider === 'copilot'
					? (this.getCopilotPlanStatus().isFree
						? [{ id: 'auto', label: 'Copilot Fusion (Auto - Recommended)', efforts: [] }]
						: COPILOT_DEFAULT_MODELS)
					: []));

		const fallbackModels = config.cachedModels && config.cachedModels.length > 0
			? config.cachedModels
			: defaultModelsForProvider;

		const queryArgs = this.getModelDiscoveryArgs(targetProvider);

		const { command, prefixArgs } = this.resolveExecution(config, targetProvider);
		const args = [...prefixArgs, ...queryArgs];

		return new Promise((resolve) => {
			let output = '';
			let stderrOutput = '';

			try {
				const child = this.spawner(command, args, {
					env: AgyCliService.getSpawnEnvironment(),
					shell: false,
					timeout: 10000,
					stdio: ['ignore', 'pipe', 'pipe']
				});

				child.stdout?.on('data', (data: Buffer | string) => {
					output += data.toString();
				});

				child.stderr?.on('data', (data: Buffer | string) => {
					stderrOutput += data.toString();
				});

				child.on('error', (err: Error) => {
					console.warn(`[Sidecar AI] Could not query ${targetProvider} CLI:`, err);
					resolve({
						success: false,
						models: fallbackModels,
						isFallback: true,
						error: `Failed to execute "${command}": ${err.message}. Check your CLI path and PATH environment variable.`
					});
				});

				child.on('close', (code) => {
					void (async () => {
						if (code === 0 && output.trim()) {
							let parsed: ModelDefinition[] = [];
							if (targetProvider === 'copilot') {
								const planStatus = this.getCopilotPlanStatus();
								parsed = this.parseCopilotModels(output, planStatus.isFree);
							} else if (targetProvider === 'pi') {
								parsed = this.parsePiModels(output);
							} else {
								parsed = this.parseAntigravityModels(output);
							}

							if (parsed.length > 0) {
								if (settings.providers && settings.providers[targetProvider]) {
									const targetConf = settings.providers[targetProvider];
									targetConf.cachedModels = parsed;
									targetConf.lastRetrieved = Date.now();

									// Validate selectedModel against newly discovered models
									const modelExists = targetConf.selectedModel && parsed.some(m => m.id === targetConf.selectedModel);
									if (!modelExists) {
										targetConf.selectedModel = parsed[0].id;
										if (!targetConf.modelEfforts) {
											targetConf.modelEfforts = {};
										}
										if (parsed[0].defaultEffort) {
											targetConf.modelEfforts[parsed[0].id] = parsed[0].defaultEffort;
										}
									}

									await this.saveSettings(settings);
								}
								resolve({
									success: true,
									models: parsed,
									isFallback: false
								});
								return;
							}
						}

						if (settings.providers && settings.providers[targetProvider]) {
							settings.providers[targetProvider].lastRetrieved = Date.now();
							await this.saveSettings(settings);
						}

						const errDetail = stderrOutput.trim() || `CLI exited with code ${code}`;
						console.warn(`[Sidecar AI] Model discovery non-zero or empty for ${targetProvider}: ${errDetail}`);
						resolve({
							success: false,
							models: fallbackModels,
							isFallback: true,
							error: errDetail
						});
					})();
				});
			} catch (err: unknown) {
				const errMsg = err instanceof Error ? err.message : String(err);
				resolve({
					success: false,
					models: fallbackModels,
					isFallback: true,
					error: errMsg
				});
			}
		});
	}

	/**
	 * Checks whether the model discovery cache for a given provider is older than ttlMs (defaults to 5 minutes).
	 */
	public isCacheExpired(providerId: AiProviderId, ttlMs = 5 * 60 * 1000): boolean {
		const settings = this.getSettings();
		const conf = settings.providers?.[providerId];
		if (!conf || !conf.lastRetrieved) {
			return true;
		}
		return (Date.now() - conf.lastRetrieved) > ttlMs;
	}

	/**
	 * Checks whether any activated provider has an expired cache (> 5 minutes).
	 */
	public areAnyActiveCachesExpired(ttlMs = 5 * 60 * 1000): boolean {
		const settings = this.getSettings();
		const providerIds: AiProviderId[] = ['antigravity', 'copilot', 'pi', 'claude', 'codex'];
		return providerIds.some(id => {
			const conf = settings.providers?.[id];
			if (!conf?.enabled) return false;
			return this.isCacheExpired(id, ttlMs);
		});
	}

	/**
	 * Discovers models across all enabled providers in parallel.
	 * If currentlyEditedProviderId is supplied and fails, feedback is delivered via Notice.
	 * Errors from other background providers remain silent to avoid spamming the user.
	 */
	public async refreshAllActiveProviders(currentlyEditedProviderId?: AiProviderId): Promise<Record<AiProviderId, ModelDiscoveryResult>> {
		const settings = this.getSettings();
		const results: Partial<Record<AiProviderId, ModelDiscoveryResult>> = {};
		const providerIds: AiProviderId[] = ['antigravity', 'copilot', 'pi', 'claude', 'codex'];

		// Identify all activated providers (plus currently edited provider if supplied)
		const targets = providerIds.filter(id => {
			if (id === currentlyEditedProviderId) return true;
			const conf = settings.providers?.[id];
			return Boolean(conf?.enabled);
		});

		await Promise.allSettled(targets.map(async (id) => {
			try {
				const res = await this.fetchAvailableModels(id);
				results[id] = res;
				if (!res.success && id === currentlyEditedProviderId) {
					const provName = PROVIDER_METADATA[id]?.name || id;
					const detail = res.error ? `: ${res.error}` : '';
					this.onNotice?.(`Could not retrieve models for ${provName}${detail}`);
				}
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : String(err);
				results[id] = { success: false, models: [], isFallback: true, error: msg };
				if (id === currentlyEditedProviderId) {
					const provName = PROVIDER_METADATA[id]?.name || id;
					this.onNotice?.(`Error retrieving models for ${provName}: ${msg}`);
				}
			}
		}));

		return results as Record<AiProviderId, ModelDiscoveryResult>;
	}

	private readCodexModelsCache(home: string): { models: ModelDefinition[]; usedFallback: boolean; cacheError?: string } {
		const cachePath = home ? path.join(home, '.codex', 'models_cache.json') : '';
		if (!cachePath || !existsSync(cachePath)) {
			return { models: [...CODEX_DEFAULT_MODELS], usedFallback: true };
		}

		try {
			const cacheRaw = readFileSync(cachePath, 'utf8');
			interface RawCodexCacheModel {
				slug?: unknown;
				display_name?: unknown;
				visibility?: unknown;
				supported_in_api?: unknown;
				default_reasoning_level?: unknown;
				supported_reasoning_levels?: Array<{ effort?: unknown }>;
			}
			interface RawCodexCache {
				models?: unknown;
			}
			const cacheData = JSON.parse(cacheRaw) as RawCodexCache;
			if (!cacheData || typeof cacheData !== 'object' || !Array.isArray(cacheData.models)) {
				console.warn('[Sidecar AI] Unexpected schema in Codex models_cache.json: missing models array.');
				return {
					models: [...CODEX_DEFAULT_MODELS],
					usedFallback: true,
					cacheError: 'Codex models cache has an unrecognized schema; using built-in default models.'
				};
			}

			const rawModels = cacheData.models as RawCodexCacheModel[];
			const visible = rawModels.filter((m): m is RawCodexCacheModel & { slug: string } =>
				Boolean(m) &&
				typeof m === 'object' &&
				typeof m.slug === 'string' &&
				m.slug.trim().length > 0 &&
				(m.visibility === 'list' || (m.visibility !== 'hide' && m.visibility !== undefined)) &&
				m.supported_in_api !== false
			);

			const models: ModelDefinition[] = visible.map(m => {
				const slug = m.slug.trim();
				const efforts: string[] = Array.isArray(m.supported_reasoning_levels)
					? m.supported_reasoning_levels
						.map((r) => (r && typeof r.effort === 'string' ? r.effort.trim() : ''))
						.filter((eff): eff is string => eff.length > 0)
						.map((eff) => eff.charAt(0).toUpperCase() + eff.slice(1))
					: [];
				const defaultEffortRaw = typeof m.default_reasoning_level === 'string' ? m.default_reasoning_level.trim() : '';
				const defaultEffort = defaultEffortRaw
					? defaultEffortRaw.charAt(0).toUpperCase() + defaultEffortRaw.slice(1)
					: (efforts[0] || undefined);
				const label = typeof m.display_name === 'string' && m.display_name.trim()
					? m.display_name.trim()
					: slug;
				return {
					id: slug,
					label,
					efforts,
					defaultEffort
				};
			});

			if (models.length === 0) {
				const hasAnySlug = rawModels.some(m => Boolean(m) && typeof m === 'object' && typeof m.slug === 'string' && m.slug.trim().length > 0);
				if (rawModels.length > 0 && !hasAnySlug) {
					console.warn('[Sidecar AI] Codex models_cache.json contained no valid model entries.');
					return {
						models: [...CODEX_DEFAULT_MODELS],
						usedFallback: true,
						cacheError: 'Codex models cache contained no valid models; using built-in default models.'
					};
				}
				return { models: [...CODEX_DEFAULT_MODELS], usedFallback: true };
			}

			return { models, usedFallback: false };
		} catch (e) {
			console.warn('[Sidecar AI] Error reading Codex models_cache.json:', e);
			return {
				models: [...CODEX_DEFAULT_MODELS],
				usedFallback: true,
				cacheError: 'Codex models cache is unreadable or invalid JSON; using built-in default models.'
			};
		}
	}

	public getCopilotUserCachePath(): string | null {
		const home = this.getHomeDir();
		const candidates: string[] = [];

		if (this.getHomeDir === getUserHomeDir && process.platform === 'win32' && process.env.LOCALAPPDATA) {
			candidates.push(path.join(process.env.LOCALAPPDATA, 'copilot', 'copilot-user-cache.json'));
		}
		if (home) {
			candidates.push(path.join(home, 'AppData', 'Local', 'copilot', 'copilot-user-cache.json'));
			candidates.push(path.join(home, 'Library', 'Caches', 'copilot', 'copilot-user-cache.json'));
			candidates.push(path.join(home, '.cache', 'copilot', 'copilot-user-cache.json'));
		}

		for (const p of candidates) {
			if (existsSync(p)) return p;
		}
		return null;
	}

	public getCopilotPlanStatus(): { isFree: boolean } {
		try {
			const cachePath = this.getCopilotUserCachePath();
			if (cachePath && existsSync(cachePath)) {
				const raw = readFileSync(cachePath, 'utf8');
				const cleaned = raw.replace(/^\s*\/\/.*$/gm, '');
				interface CopilotUserCacheEntry {
					response?: {
						access_type_sku?: string;
						quota_snapshots?: {
							premium_interactions?: {
								has_quota?: boolean;
								entitlement?: number;
							};
						};
					};
				}
				interface CopilotUserCacheFile {
					copilotUserCache?: Record<string, CopilotUserCacheEntry>;
				}
				const data = JSON.parse(cleaned) as CopilotUserCacheFile;
				const cacheMap = data?.copilotUserCache;
				if (!cacheMap || typeof cacheMap !== 'object' || Array.isArray(cacheMap)) {
					console.warn('[Sidecar AI] Unexpected schema in copilot-user-cache.json; assuming standard Copilot plan.');
					return { isFree: false };
				}
				for (const entry of Object.values(cacheMap)) {
					const resp = entry?.response;
					if (resp && typeof resp === 'object') {
						if (resp.access_type_sku === 'free_limited_copilot' || resp.quota_snapshots?.premium_interactions?.has_quota === false) {
							return { isFree: true };
						}
					}
				}
			}
		} catch (e) {
			console.warn('[Sidecar AI] Error reading copilot-user-cache.json:', e);
		}
		return { isFree: false };
	}

	public parseCopilotModels(rawOutput: string, isFreePlan = false): ModelDefinition[] {
		if (isFreePlan) {
			return [{
				id: 'auto',
				label: 'Copilot Fusion (Auto - Recommended)',
				efforts: []
			}];
		}

		const models: ModelDefinition[] = [];

		// If the output contains an 'Unavailable models' section (e.g. from copilot /model output),
		// strip it out so unavailable plan models are never parsed as selectable choices!
		const accessibleOutput = rawOutput.split(/unavailable\s+models/i)[0];

		// 1. `copilot help config` lists models as `- "id"` bullets under the `model` setting
		const configMatch = accessibleOutput.match(/^\s*`model`:[^\n]*(?:\n(?![ \t]*-|[ \t]*`)[^\n]*)*\n((?:[ \t]*-[ \t]*"[^"\n]+"[ \t]*\r?\n?)+)/m);
		if (configMatch && configMatch[1]) {
			for (const line of configMatch[1].split(/\r?\n/)) {
				const id = line.match(/-\s*"([^"]+)"/)?.[1]?.trim();
				if (id && !models.some(m => m.id === id)) {
					const label = id.toLowerCase() === 'auto'
						? 'Copilot Fusion (Auto - Recommended)'
						: `${id} (Paid plan)`;
					models.push({ id, label, efforts: [] });
				}
			}
		}

		// 2. Legacy `copilot --help` format: --model <model> ... (choices: ...) or (allowed values: ...)
		if (models.length === 0) {
			const modelMatch = accessibleOutput.match(/--model\s+<model>[\s\S]*?\((?:choices|allowed values):\s*([^)]+)\)/i);
			if (modelMatch && modelMatch[1]) {
				const items = modelMatch[1].split(/,\s*/);
				for (const item of items) {
					const cleaned = item.replace(/['"]/g, '').trim();
					if (cleaned && !models.some(m => m.id === cleaned)) {
						const label = cleaned.toLowerCase() === 'auto'
							? 'Copilot Fusion (Auto - Recommended)'
							: `${cleaned} (Paid plan)`;
						models.push({
							id: cleaned,
							label,
							efforts: []
						});
					}
				}
			}
		}

		if (models.length > 0) {
			// Always ensure 'auto' (Copilot Fusion) is included and placed at the top for Copilot
			if (!models.some(m => m.id === 'auto')) {
				models.unshift({
					id: 'auto',
					label: 'Copilot Fusion (Auto - Recommended)',
					efforts: []
				});
			}
			return models;
		}

		// If CLI output has no enumerated model choices (e.g. Copilot CLI 1.0.105+),
		// return the standard default catalog with Copilot Fusion
		return [...COPILOT_DEFAULT_MODELS];
	}

	private parseAntigravityModels(rawOutput: string): ModelDefinition[] {
		const lines = rawOutput.split('\n');
		const grouped = new Map<string, { label: string; efforts: string[]; map: Record<string, string> }>();

		for (const rawLine of lines) {
			const line = rawLine.trim();
			if (!line || line.startsWith('Available') || line.startsWith('---') || line.startsWith('ID')) {
				continue;
			}

			const parts = line.split(/\s{2,}|\t/);
			const id = parts[0]?.trim();
			const label = parts[1]?.trim() || id;

			if (!id) continue;

			const effortMatch = id.match(/^(.*?)-(low|medium|high|xhigh|max)$/i);
			if (effortMatch) {
				const baseId = effortMatch[1];
				const effortRaw = effortMatch[2].toLowerCase();
				const effortTitle = effortRaw.charAt(0).toUpperCase() + effortRaw.slice(1);

				if (!grouped.has(baseId)) {
					const baseLabel = label.replace(/\s*\((low|medium|high|xhigh|max)\)/i, '').trim();
					grouped.set(baseId, { label: baseLabel, efforts: [], map: {} });
				}
				const item = grouped.get(baseId)!;
				if (!item.efforts.includes(effortTitle)) {
					item.efforts.push(effortTitle);
					item.map[effortRaw] = id;
				}
			} else {
				if (!grouped.has(id)) {
					grouped.set(id, { label, efforts: [], map: {} });
				}
			}
		}

		const result: ModelDefinition[] = [];
		for (const [id, data] of grouped.entries()) {
			result.push({
				id,
				label: data.label,
				efforts: data.efforts,
				defaultEffort: data.efforts.includes('Medium') ? 'Medium' : (data.efforts[0] || undefined),
				effortModelMap: Object.keys(data.map).length > 0 ? data.map : undefined
			});
		}

		return result.length > 0 ? result : ANTIGRAVITY_MODELS;
	}

	private parsePiModels(rawOutput: string): ModelDefinition[] {
		const lines = rawOutput.split('\n');
		const models: ModelDefinition[] = [];

		for (const rawLine of lines) {
			const line = rawLine.trim();
			if (!line || line.toLowerCase().startsWith('provider') || line.startsWith('---') || line.startsWith('ID')) {
				continue;
			}

			const parts = line.split(/\s+/);
			if (parts.length < 2) continue;

			const provider = parts[0];
			const model = parts[1];
			// Preserve unambiguous combined identifier <provider>/<model> (e.g. github-copilot/claude-haiku-4.5)
			const scopedId = `${provider}/${model}`;
			const isThinking = parts.length >= 5 && parts[4].toLowerCase() === 'yes';

			const providerFormatted = provider.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
			const cleanModel = model
				.split('-')
				.map(w => w.charAt(0).toUpperCase() + w.slice(1))
				.join(' ');

			const label = `${cleanModel} (${providerFormatted})`;
			// Pi supports off, low, medium, high when model supports thinking
			const efforts = isThinking ? ['Off', 'Low', 'Medium', 'High'] : [];

			models.push({
				id: scopedId,
				label,
				efforts,
				defaultEffort: isThinking ? 'High' : undefined
			});
		}

		return models.length > 0 ? models : PI_DEFAULT_MODELS;
	}

	/**
	 * Checks if a target file or folder exists, prioritizing the native Obsidian Vault API.
	 * Returns whether the item exists and whether it is a directory/folder.
	 */
	public isVaultFileOrDirectory(targetPath: string): { exists: boolean; isDirectory: boolean } {
		if (!targetPath) {
			return { exists: false, isDirectory: false };
		}
		try {
			// 1. Vault API check: resolve relative to vault root
			if (this.app?.vault) {
				const adapter = this.app.vault.adapter as { getBasePath?: () => string } | undefined;
				let relPath = targetPath;
				if (adapter && typeof adapter.getBasePath === 'function') {
					const basePath = adapter.getBasePath();
					if (targetPath.startsWith(basePath)) {
						relPath = targetPath.slice(basePath.length).replace(/^[\\/]/, '');
					}
				}
				const abstractFile = this.app.vault.getAbstractFileByPath ? this.app.vault.getAbstractFileByPath(relPath) : null;
				if (abstractFile) {
					const isFolder = Boolean(abstractFile && 'children' in (abstractFile as unknown as Record<string, unknown>));
					return { exists: true, isDirectory: isFolder };
				}
			}
		} catch {
			// Fallback to read-only filesystem check
		}

		// 2. Read-only filesystem check for non-vault paths or unit test environments
		try {
			if (existsSync(targetPath)) {
				return { exists: true, isDirectory: statSync(targetPath).isDirectory() };
			}
		} catch {
			// Inaccessible or does not exist
		}
		return { exists: false, isDirectory: false };
	}

	public buildPromptArgs(
		providerId: AiProviderId,
		config: ProviderConfig,
		prompt: string,
		options?: SendPromptOptions
	): string[] {
		const args: string[] = [];
		const allowAutoApprove = Boolean(this.getSettings().hasAcceptedProcessExecutionDisclaimer);

		if (providerId === 'pi') {
			// Pi Coding Agent uses -p (print/non-interactive mode) and reads the prompt from stdin.
			// Passing prompt via stdin avoids Windows cmd.exe argument newline truncation and the 8191-char limit.
			args.push('-p');

			if (config.selectedModel) {
				args.push('--model', config.selectedModel);
			}

			const selectedEffort = (config.modelEfforts?.[config.selectedModel] || 'high').toLowerCase();
			if (selectedEffort && selectedEffort !== 'off') {
				args.push('--thinking', selectedEffort);
			} else if (selectedEffort === 'off') {
				args.push('--thinking', 'off');
			}

			// If files are attached, pass them as @file arguments so models (even small local LLMs) read the note content
			const validFiles = (options?.attachedFiles || []).filter(f => f && this.isVaultFileOrDirectory(f).exists);
			if (validFiles.length > 0) {
				const formattedFiles = validFiles.map(f => `@${config.useWsl ? this.toWslPath(f) : f}`);
				args.push('--', ...formattedFiles);
			}
		} else if (providerId === 'claude') {
			// Path A: Standalone execution; multi-turn history is provided by Obsidian via formatPromptWithHistory.
			args.push('-p');
			args.push('--output-format', 'text');
			if (allowAutoApprove) {
				args.push('--dangerously-skip-permissions');
			}

			if (config.selectedModel) {
				args.push('--model', config.selectedModel);
			}

			const selectedEffort = config.modelEfforts?.[config.selectedModel];
			if (selectedEffort) {
				args.push('--effort', selectedEffort.toLowerCase());
			}

			const validFiles = (options?.attachedFiles || []).filter(f => f && this.isVaultFileOrDirectory(f).exists);
			const addedDirs = new Set<string>();
			for (const f of validFiles) {
				try {
					const info = this.isVaultFileOrDirectory(f);
					const dir = info.isDirectory ? f : path.dirname(f);
					if (!addedDirs.has(dir)) {
						addedDirs.add(dir);
						args.push('--add-dir', config.useWsl ? this.toWslPath(dir) : dir);
					}
				} catch {
					// ignore filesystem errors
				}
			}
		} else if (providerId === 'codex') {
			// Path A: Standalone execution; multi-turn history is provided by Obsidian via formatPromptWithHistory.
			args.push('exec');
			args.push('--color', 'never');
			const validFiles = (options?.attachedFiles || []).filter(f => f && this.isVaultFileOrDirectory(f).exists);
			const addedDirs = new Set<string>();
			for (const f of validFiles) {
				try {
					const info = this.isVaultFileOrDirectory(f);
					const dir = info.isDirectory ? f : path.dirname(f);
					if (!addedDirs.has(dir)) {
						addedDirs.add(dir);
						args.push('--add-dir', config.useWsl ? this.toWslPath(dir) : dir);
					}
				} catch {
					// ignore filesystem errors
				}
			}

			args.push('--skip-git-repo-check');
			args.push('--json');

			if (config.selectedModel) {
				args.push('-m', config.selectedModel);
			}

			const selectedEffort = config.modelEfforts?.[config.selectedModel];
			if (selectedEffort) {
				args.push('-c', `model_reasoning_effort="${selectedEffort.toLowerCase()}"`);
			}

			// Pass '-' so codex reads instructions from stdin, avoiding Windows cmd.exe newline command truncation
			args.push('-');
		} else {
			// Standard providers (Copilot, Antigravity) use -p <prompt> on argv.
			// CLI limitation: `agy -p` / `--print` in text mode requires the prompt as a flag argument
			// (`flag needs an argument: -p`; `--input-format stream-json` requires `--output-format stream-json`),
			// and `copilot -p, --prompt <text>` requires `<text>` as an option argument in non-interactive mode.
			// Both are invoked directly without cmd.exe (via .exe or wsl), avoiding cmd.exe's 8,191-char limit.
			// Path A: Standalone execution; multi-turn history is provided by Obsidian via formatPromptWithHistory.
			args.push('-p', prompt);

			if (providerId === 'copilot') {
				// Copilot CLI flags
				args.push('-s'); // Silent mode (only response)
				if (allowAutoApprove) {
					args.push('--allow-all-tools'); // Allow tools non-interactively
				}
				args.push('--output-format', 'text');

				if (config.selectedModel && config.selectedModel !== 'auto') {
					args.push('--model', config.selectedModel);
				} else {
					args.push('--model', 'auto');
				}
			} else {
				// Antigravity CLI flags
				args.push('--output-format', 'text');
				if (allowAutoApprove) {
					args.push('--dangerously-skip-permissions');
				}

				if (config.selectedModel) {
					const models = config.cachedModels && config.cachedModels.length > 0 ? config.cachedModels : ANTIGRAVITY_MODELS;
					const modelDef = models.find(m => m.id === config.selectedModel);
					const selectedEffort = (config.modelEfforts?.[config.selectedModel] || modelDef?.defaultEffort || 'Medium').toLowerCase();

					let exactCliModelId = config.selectedModel;
					if (modelDef && modelDef.effortModelMap && modelDef.effortModelMap[selectedEffort]) {
						exactCliModelId = modelDef.effortModelMap[selectedEffort];
					}

					args.push('--model', exactCliModelId);
				}
			}
		}

		// Execution mode if specified
		const trimmedMode = config.defaultMode?.trim();
		if (trimmedMode) {
			if (DANGEROUS_UNQUOTED_ARG_CHARS_REGEX.test(trimmedMode) || /['"\s]/.test(trimmedMode)) {
				console.warn(`[Sidecar AI] Invalid characters detected in defaultMode: "${trimmedMode}". Ignoring.`);
			} else {
				args.push(`--mode=${trimmedMode}`);
			}
		}

		// Extra user flags (shell-style quoted tokenization + metacharacter validation)
		if (config.extraCliFlags && config.extraCliFlags.trim()) {
			try {
				const extra = parseAndValidateCliArgs(config.extraCliFlags);
				args.push(...extra);
			} catch (err) {
				console.warn('[Sidecar AI] Invalid extraCliFlags ignored:', err instanceof Error ? err.message : String(err));
			}
		}

		return args;
	}

	public sendPrompt(
		prompt: string,
		callbacks: CliStreamCallbacks,
		options?: SendPromptOptions
	): Promise<void> {
		this.abort();

		const settings = this.getSettings();
		const providerId = settings.activeProvider || 'antigravity';
		const config = this.getActiveProviderConfig();
		const vaultPath = this.getVaultBasePath();
		const args: string[] = [];

		const { command, prefixArgs } = this.resolveExecution(config, providerId, vaultPath);
		const promptArgs = this.buildPromptArgs(providerId, config, prompt, options);
		const safePromptArgs = command === 'cmd.exe'
			? promptArgs.map(arg => escapeCmdExeArg(arg))
			: promptArgs;
		args.push(...prefixArgs, ...safePromptArgs);

		let fullResponse = '';
		let errorOutput = '';
		let codexJsonBuffer = '';

		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const resolveOnce = () => {
				if (!settled) {
					settled = true;
					resolve();
				}
			};
			const rejectOnce = (err: Error) => {
				if (!settled) {
					settled = true;
					reject(err);
				}
			};

			try {
				const child = this.spawner(command, args, {
					cwd: config.useWsl ? undefined : vaultPath,
					env: AgyCliService.getSpawnEnvironment(),
					shell: false,
					stdio: ['pipe', 'pipe', 'pipe']
				});

				this.activeProcess = child;
				if (child.stdin) {
					child.stdin.on('error', () => {});
					if (providerId === 'pi' || providerId === 'codex' || providerId === 'claude') {
						child.stdin.write(prompt, 'utf8');
						child.stdin.end();
					} else {
						child.stdin.end();
					}
				}

				child.stdout?.on('data', (data: Buffer) => {
					const chunk = data.toString();

					if (providerId === 'codex') {
						codexJsonBuffer += chunk;
						const lines = codexJsonBuffer.split('\n');
						codexJsonBuffer = lines.pop() || '';

						for (const line of lines) {
							const trimmed = line.trim();
							if (!trimmed) continue;
							if (trimmed.startsWith('{')) {
								try {
									const event = JSON.parse(trimmed) as {
										type?: string;
										thread_id?: string;
										item?: { type?: string; text?: string };
										delta?: { text?: string };
									};
									if (event.type === 'thread.started' && event.thread_id) {
										this.setConversationId(event.thread_id);
										callbacks.onConversationId?.(event.thread_id);
									} else if (event.type === 'item.completed') {
										if (event.item?.type === 'agent_message' && event.item?.text) {
											const text = event.item.text;
											const tokenChunk = fullResponse && !fullResponse.endsWith('\n\n') ? `\n\n${text}` : text;
											fullResponse += tokenChunk;
											callbacks.onToken?.(tokenChunk);
										}
									} else if (event.type === 'item.delta') {
										const deltaText = event.delta?.text || event.item?.text || '';
										if (deltaText) {
											fullResponse += deltaText;
											callbacks.onToken?.(deltaText);
										}
									}
								} catch {
									fullResponse += trimmed + '\n';
									callbacks.onToken?.(trimmed + '\n');
								}
							} else {
								fullResponse += trimmed + '\n';
								callbacks.onToken?.(trimmed + '\n');
							}
						}
					} else {
						fullResponse += chunk;

						const match = chunk.match(/conversation[:\s]+([a-zA-Z0-9_-]{8,})/i) ||
							chunk.match(/session[:\s]+([a-zA-Z0-9_-]{8,})/i) ||
							chunk.match(/resume[:\s]+([a-zA-Z0-9_-]{8,})/i) ||
							chunk.match(/"session_id"\s*:\s*"([a-zA-Z0-9_-]+)"/i);
						if (match && match[1]) {
							this.setConversationId(match[1]);
							callbacks.onConversationId?.(match[1]);
						}

						callbacks.onToken?.(chunk);
					}
				});

				child.stderr?.on('data', (data: Buffer) => {
					const chunk = data.toString();
					errorOutput += chunk;
				});

				child.on('error', (err: Error) => {
					if (this.activeProcess === child) {
						this.activeProcess = null;
					}
					const msg = `Failed to spawn "${command}": ${err.message}. Ensure "${config.cliCommand}" is installed and on your PATH.`;
					callbacks.onError?.(msg);
					rejectOnce(err);
				});

				child.on('close', (code: number | null, signal: string | null) => {
					if (this.activeProcess === child) {
						this.activeProcess = null;
					}
					if (settled) {
						return;
					}

					if (providerId === 'codex' && codexJsonBuffer.trim()) {
						const trimmed = codexJsonBuffer.trim();
						if (trimmed.startsWith('{')) {
							try {
								const event = JSON.parse(trimmed) as {
									type?: string;
									thread_id?: string;
									item?: { type?: string; text?: string };
								};
								if (event.type === 'thread.started' && event.thread_id) {
									this.setConversationId(event.thread_id);
									callbacks.onConversationId?.(event.thread_id);
								} else if (event.item?.type === 'agent_message' && event.item?.text) {
									const text = event.item.text;
									const tokenChunk = fullResponse && !fullResponse.endsWith('\n\n') ? `\n\n${text}` : text;
									fullResponse += tokenChunk;
									callbacks.onToken?.(tokenChunk);
								}
							} catch {
								fullResponse += trimmed;
								callbacks.onToken?.(trimmed);
							}
						} else {
							fullResponse += trimmed;
							callbacks.onToken?.(trimmed);
						}
					}

					if (signal === 'SIGINT' || signal === 'SIGTERM') {
						callbacks.onComplete?.(fullResponse + '\n\n*(Generation stopped)*', this.getConversationId() || undefined);
						resolveOnce();
						return;
					}

					if (code === 0) {
						callbacks.onComplete?.(fullResponse, this.getConversationId() || undefined);
						resolveOnce();
					} else {
						let finalError = errorOutput
							.replace(/Reading additional input from stdin\.\.\./g, '')
							.trim();
						if (!finalError && fullResponse.trim()) {
							callbacks.onComplete?.(fullResponse, this.getConversationId() || undefined);
							resolveOnce();
							return;
						}
						if (!finalError) {
							finalError = `Process exited with code ${code}`;
						}

						const errorCheck = (finalError + ' ' + fullResponse).toLowerCase();
						if (providerId === 'claude' && errorCheck.includes('not logged in')) {
							finalError = 'Claude Code CLI is not signed in. Run "claude auth login" in your terminal to authenticate.';
						} else if (
							providerId === 'codex' &&
							(errorCheck.includes('not logged in') ||
							 errorCheck.includes('not authenticated') ||
							 errorCheck.includes('logged out') ||
							 errorCheck.includes('login required') ||
							 (errorCheck.includes('unauthorized') && !errorCheck.includes('allow-all')))
						) {
							finalError = 'OpenAI Codex CLI is not signed in. Run "codex login" in your terminal to sign in.';
						} else if (
							providerId === 'copilot' &&
							(errorCheck.includes('not authenticated') ||
							 errorCheck.includes('not logged in') ||
							 errorCheck.includes('authentication failed') ||
							 errorCheck.includes('oauth token required') ||
							 errorCheck.includes('unauthorized'))
						) {
							finalError = 'GitHub Copilot CLI is not signed in. Run "copilot login" in your terminal to authenticate.';
						} else if (
							providerId === 'antigravity' &&
							(errorCheck.includes('not authenticated') ||
							 errorCheck.includes('please sign in') ||
							 errorCheck.includes('authentication failed') ||
							 errorCheck.includes('oauth_creds') ||
							 errorCheck.includes('401 unauthorized'))
						) {
							finalError = 'Google Antigravity CLI is not signed in. Run "agy" in your terminal to authenticate.';
						}

						// Automatic fallback for Copilot if a specific model flag is not available in user's plan
						if (
							providerId === 'copilot' &&
							config.selectedModel &&
							config.selectedModel !== 'auto' &&
							(finalError.includes('from --model flag is not available') || fullResponse.includes('from --model flag is not available'))
						) {
							const unavailableModel = config.selectedModel;
							console.warn(`[Sidecar AI] Model "${unavailableModel}" is not available in Copilot plan. Retrying with Copilot Fusion (Auto).`);
							config.selectedModel = 'auto';
							void this.saveSettings(this.getSettings());
							callbacks.onToken?.(`*(Model "${unavailableModel}" is not available on your Copilot plan (Free tier only includes Copilot Fusion). Automatically switched to Copilot Fusion (Auto)...)*\n\n`);
							this.sendPrompt(prompt, callbacks, options).then(resolveOnce, rejectOnce);
							return;
						}

						callbacks.onError?.(finalError);
						resolveOnce();
					}
				});
			} catch (err: unknown) {
				this.activeProcess = null;
				const errorObj = err instanceof Error ? err : new Error(String(err));
				callbacks.onError?.(`Spawn exception: ${errorObj.message}`);
				rejectOnce(errorObj);
			}
		});
	}
}
