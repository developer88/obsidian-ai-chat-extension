import { spawn, ChildProcess } from 'child_process';
import { existsSync, statSync } from 'fs';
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
import {
	getCopilotPlanStatus as getCopilotPlanStatusHelper,
	getCopilotUserCachePath as getCopilotUserCachePathHelper,
	getProviderAdapter,
	parseAntigravityModels as parseAntigravityModelsHelper,
	parseCopilotModels as parseCopilotModelsHelper,
	parsePiModels as parsePiModelsHelper,
	ProviderExecution,
	ProviderExecutionContext,
	ProviderStreamParser,
	SendPromptOptions
} from '../providers';

export type { SendPromptOptions };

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
			const userBody = turn.content.trim();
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

	private getProviderContext(): ProviderExecutionContext {
		return {
			spawner: this.spawner,
			getSpawnEnvironment: () => AgyCliService.getSpawnEnvironment(),
			resolveExecution: (config, providerId, vaultPath) => this.resolveExecution(config, providerId, vaultPath),
			toWslPath: (winPath) => this.toWslPath(winPath),
			isVaultFileOrDirectory: (targetPath) => this.isVaultFileOrDirectory(targetPath),
			getUserHomeDir: () => this.getHomeDir(),
			useLocalAppDataEnv: this.getHomeDir === getUserHomeDir,
			allowAutoApprove: Boolean(this.getSettings().hasAcceptedProcessExecutionDisclaimer)
		};
	}

	private resolveExecution(
		config: ProviderConfig,
		targetProvider: AiProviderId,
		vaultPath?: string
	): ProviderExecution {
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

		const home = this.getHomeDir();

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
		return getProviderAdapter(targetProvider).getModelDiscoveryArgs();
	}

	public async checkAuthStatus(providerId?: AiProviderId): Promise<{ loggedIn: boolean; error?: string }> {
		const settings = this.getSettings();
		const targetProvider = providerId || settings.activeProvider || 'antigravity';
		const config = (settings.providers && settings.providers[targetProvider]) || DEFAULT_PROVIDER_CONFIGS[targetProvider];
		const adapter = getProviderAdapter(targetProvider);
		return adapter.checkAuthStatus(config, this.getProviderContext());
	}

	public async fetchAvailableModels(providerId?: AiProviderId): Promise<ModelDiscoveryResult> {
		const settings = this.getSettings();
		const targetProvider = providerId || settings.activeProvider || 'antigravity';
		const config = (settings.providers && settings.providers[targetProvider]) || DEFAULT_PROVIDER_CONFIGS[targetProvider];
		const adapter = getProviderAdapter(targetProvider);
		const ctx = this.getProviderContext();

		if (adapter.discoverModels) {
			const result = await adapter.discoverModels(config, ctx);
			if (settings.providers?.[targetProvider]) {
				settings.providers[targetProvider].cachedModels = result.models;
				settings.providers[targetProvider].lastRetrieved = Date.now();
				await this.saveSettings(settings);
			}
			return result;
		}

		const defaultModelsForProvider = adapter.getDefaultModels
			? adapter.getDefaultModels(ctx)
			: adapter.defaultModels;

		const fallbackModels = config.cachedModels && config.cachedModels.length > 0
			? config.cachedModels
			: defaultModelsForProvider;

		const queryArgs = adapter.getModelDiscoveryArgs();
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
							let parsed = adapter.parseModels ? adapter.parseModels(output) : [...defaultModelsForProvider];
							if (adapter.augmentDiscoveredModels) {
								parsed = await adapter.augmentDiscoveredModels(parsed, ctx);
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

	public getCopilotUserCachePath(): string | null {
		return getCopilotUserCachePathHelper(this.getHomeDir(), this.getHomeDir === getUserHomeDir);
	}

	public getCopilotPlanStatus(): { isFree: boolean } {
		return getCopilotPlanStatusHelper(this.getHomeDir(), this.getHomeDir === getUserHomeDir);
	}

	public parseCopilotModels(rawOutput: string, isFreePlan = false): ModelDefinition[] {
		return parseCopilotModelsHelper(rawOutput, isFreePlan);
	}

	public parseAntigravityModels(rawOutput: string): ModelDefinition[] {
		return parseAntigravityModelsHelper(rawOutput);
	}

	public parsePiModels(rawOutput: string): ModelDefinition[] {
		return parsePiModelsHelper(rawOutput);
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
		const adapter = getProviderAdapter(providerId);
		const args = adapter.buildPromptArgs(config, prompt, options, this.getProviderContext());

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

	private createDefaultStreamParser(callbacks: CliStreamCallbacks): ProviderStreamParser {
		return {
			onChunk: (chunk: string) => {
				const match = chunk.match(/conversation[:\s]+([a-zA-Z0-9_-]{8,})/i) ||
					chunk.match(/session[:\s]+([a-zA-Z0-9_-]{8,})/i) ||
					chunk.match(/resume[:\s]+([a-zA-Z0-9_-]{8,})/i) ||
					chunk.match(/"session_id"\s*:\s*"([a-zA-Z0-9_-]+)"/i);
				if (match && match[1]) {
					this.setConversationId(match[1]);
					callbacks.onConversationId?.(match[1]);
				}
				callbacks.onToken?.(chunk);
			},
			flush: () => {}
		};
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
		const adapter = getProviderAdapter(providerId);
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

		const trackingCallbacks: CliStreamCallbacks = {
			...callbacks,
			onToken: (chunk: string) => {
				fullResponse += chunk;
				callbacks.onToken?.(chunk);
			}
		};

		const streamParser = adapter.createStreamParser
			? adapter.createStreamParser(trackingCallbacks, (id) => this.setConversationId(id))
			: this.createDefaultStreamParser(trackingCallbacks);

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
					if (adapter.usesStdinForPrompt) {
						child.stdin.write(prompt, 'utf8');
						child.stdin.end();
					} else {
						child.stdin.end();
					}
				}

				child.stdout?.on('data', (data: Buffer) => {
					streamParser.onChunk(data.toString());
				});

				child.stderr?.on('data', (data: Buffer) => {
					errorOutput += data.toString();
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

					streamParser.flush();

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
						const mappedAuthError = adapter.mapAuthError?.(errorCheck);
						if (mappedAuthError) {
							finalError = mappedAuthError;
						}

						const retryDecision = adapter.shouldRetryWithFallback?.(config, finalError, fullResponse);
						if (retryDecision) {
							console.warn(`[Sidecar AI] Model "${config.selectedModel}" is not available. Retrying with ${retryDecision.nextModel}.`);
							config.selectedModel = retryDecision.nextModel;
							void this.saveSettings(this.getSettings());
							callbacks.onToken?.(retryDecision.noticeText);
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
