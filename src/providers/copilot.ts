import { existsSync, readFileSync } from 'fs';
import * as http from 'http';
import * as path from 'path';
import { COPILOT_DEFAULT_MODELS, ModelDefinition, ProviderConfig } from '../types';
import {
	AuthCheckResult,
	CliProviderAdapter,
	FallbackRetryDecision,
	ProviderExecutionContext,
	SendPromptOptions
} from './CliProviderAdapter';

export function getCopilotUserCachePath(home: string): string | null {
	const candidates: string[] = [];

	if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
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

export function getCopilotPlanStatus(home: string): { isFree: boolean } {
	try {
		const cachePath = getCopilotUserCachePath(home);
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
			if (cacheMap && typeof cacheMap === 'object') {
				for (const entry of Object.values(cacheMap)) {
					const resp = entry?.response;
					if (resp) {
						if (resp.access_type_sku === 'free_limited_copilot' || resp.quota_snapshots?.premium_interactions?.has_quota === false) {
							return { isFree: true };
						}
					}
				}
			}
		}
	} catch {
		// ignore error
	}
	return { isFree: false };
}

export function getLocalCopilotModels(): Promise<ModelDefinition[]> {
	return new Promise((resolve) => {
		try {
			const req = http.get('http://127.0.0.1:11434/api/tags', { timeout: 600 }, (res) => {
				if (res.statusCode !== 200) {
					resolve([]);
					return;
				}
				let body = '';
				res.on('data', (chunk: Buffer | string) => { body += chunk.toString(); });
				res.on('end', () => {
					try {
						interface OllamaTagsResponse {
							models?: Array<{ name?: string }>;
						}
						const data = JSON.parse(body) as OllamaTagsResponse;
						if (Array.isArray(data?.models)) {
							const models: ModelDefinition[] = data.models
								.map(m => m.name?.trim())
								.filter((n): n is string => Boolean(n))
								.map(name => ({
									id: name,
									label: `${name} (Local)`,
									efforts: []
								}));
							resolve(models);
							return;
						}
					} catch {
						// ignore
					}
					resolve([]);
				});
			});
			req.on('error', () => resolve([]));
			req.on('timeout', () => {
				req.destroy();
				resolve([]);
			});
		} catch {
			resolve([]);
		}
	});
}

export function parseCopilotModels(rawOutput: string, isFreePlan = false): ModelDefinition[] {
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

export class CopilotProviderAdapter implements CliProviderAdapter {
	readonly id = 'copilot' as const;
	readonly defaultModels = COPILOT_DEFAULT_MODELS;

	getModelDiscoveryArgs(): string[] {
		return ['help', 'config'];
	}

	getDefaultModels(ctx: ProviderExecutionContext): ModelDefinition[] {
		return getCopilotPlanStatus(ctx.getUserHomeDir()).isFree
			? [{ id: 'auto', label: 'Copilot Fusion (Auto - Recommended)', efforts: [] }]
			: COPILOT_DEFAULT_MODELS;
	}

	parseModels(rawOutput: string): ModelDefinition[] {
		return parseCopilotModels(rawOutput, false);
	}

	async augmentDiscoveredModels(
		models: ModelDefinition[],
		ctx: ProviderExecutionContext
	): Promise<ModelDefinition[]> {
		const planStatus = getCopilotPlanStatus(ctx.getUserHomeDir());
		const baseModels = planStatus.isFree
			? [{ id: 'auto', label: 'Copilot Fusion (Auto - Recommended)', efforts: [] }]
			: [...models];
		const localModels = await getLocalCopilotModels();
		for (const lm of localModels) {
			if (!baseModels.some(m => m.id === lm.id)) {
				baseModels.push(lm);
			}
		}
		return baseModels;
	}

	buildPromptArgs(
		config: ProviderConfig,
		prompt: string,
		_options?: SendPromptOptions,
		ctx?: ProviderExecutionContext
	): string[] {
		const args: string[] = [
			'-p',
			prompt,
			'-s'
		];
		if (ctx?.allowAutoApprove) {
			args.push('--allow-all-tools');
		}
		args.push('--output-format', 'text');

		if (config.selectedModel && config.selectedModel !== 'auto') {
			args.push('--model', config.selectedModel);
		} else {
			args.push('--model', 'auto');
		}

		return args;
	}

	async checkAuthStatus(_config: ProviderConfig, ctx: ProviderExecutionContext): Promise<AuthCheckResult> {
		try {
			const env = ctx.getSpawnEnvironment();
			if (env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN) {
				return { loggedIn: true };
			}

			let ghAuthFailed = false;
			try {
				const ghCmd = process.platform === 'win32' ? 'gh.exe' : 'gh';
				const ghChild = ctx.spawner(ghCmd, ['auth', 'status'], {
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

			const home = ctx.getUserHomeDir();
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

	mapAuthError(errorCheck: string): string | null {
		if (
			errorCheck.includes('not authenticated') ||
			errorCheck.includes('not logged in') ||
			errorCheck.includes('authentication failed') ||
			errorCheck.includes('oauth token required') ||
			errorCheck.includes('unauthorized')
		) {
			return 'GitHub Copilot CLI is not signed in. Run "copilot login" in your terminal to authenticate.';
		}
		return null;
	}

	shouldRetryWithFallback(
		config: ProviderConfig,
		finalError: string,
		fullResponse: string
	): FallbackRetryDecision | null {
		if (
			config.selectedModel &&
			config.selectedModel !== 'auto' &&
			(finalError.includes('from --model flag is not available') || fullResponse.includes('from --model flag is not available'))
		) {
			const unavailableModel = config.selectedModel;
			return {
				nextModel: 'auto',
				noticeText: `*(Model "${unavailableModel}" is not available on your Copilot plan (Free tier only includes Copilot Fusion). Automatically switched to Copilot Fusion (Auto)...)*\n\n`
			};
		}
		return null;
	}
}
