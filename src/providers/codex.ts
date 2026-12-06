import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import {
	CliStreamCallbacks,
	CODEX_DEFAULT_MODELS,
	ModelDefinition,
	ModelDiscoveryResult,
	ProviderConfig
} from '../types';
import {
	AuthCheckResult,
	CliProviderAdapter,
	collectAttachedDirs,
	ProviderExecutionContext,
	ProviderStreamParser,
	SendPromptOptions
} from './CliProviderAdapter';

export class CodexProviderAdapter implements CliProviderAdapter {
	readonly id = 'codex' as const;
	readonly defaultModels = CODEX_DEFAULT_MODELS;
	readonly usesStdinForPrompt = true;

	getModelDiscoveryArgs(): string[] {
		return [];
	}

	buildPromptArgs(
		config: ProviderConfig,
		_prompt: string,
		options: SendPromptOptions | undefined,
		ctx: ProviderExecutionContext
	): string[] {
		// Path A: Standalone execution; multi-turn history is provided by Obsidian via formatPromptWithHistory.
		const args: string[] = ['exec', '--color', 'never'];

		for (const dir of collectAttachedDirs(options?.attachedFiles, config.useWsl, ctx)) {
			args.push('--add-dir', dir);
		}

		args.push('--skip-git-repo-check', '--json');

		if (config.selectedModel) {
			args.push('-m', config.selectedModel);
		}

		const selectedEffort = config.modelEfforts?.[config.selectedModel];
		if (selectedEffort) {
			args.push('-c', `model_reasoning_effort="${selectedEffort.toLowerCase()}"`);
		}

		// Pass '-' so codex reads instructions from stdin, avoiding Windows cmd.exe newline command truncation
		args.push('-');

		return args;
	}

	async checkAuthStatus(config: ProviderConfig, ctx: ProviderExecutionContext): Promise<AuthCheckResult> {
		try {
			const { command, prefixArgs } = ctx.resolveExecution(config, 'codex');
			const authChild = ctx.spawner(command, [...prefixArgs, 'login', 'status'], {
				env: ctx.getSpawnEnvironment(),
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

	async discoverModels(config: ProviderConfig, ctx: ProviderExecutionContext): Promise<ModelDiscoveryResult> {
		const home = ctx.getUserHomeDir();
		const { models, usedFallback, cacheError } = readCodexModelsCache(home);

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

		const auth = await this.checkAuthStatus(config, ctx);
		return {
			success: true,
			models,
			isFallback: usedFallback || !auth.loggedIn,
			error: auth.error || cacheError
		};
	}

	createStreamParser(
		callbacks: CliStreamCallbacks,
		setConversationId: (id: string) => void
	): ProviderStreamParser {
		let jsonBuffer = '';
		let hasEmittedText = false;

		const processLine = (trimmed: string, appendNewlineFallback: boolean) => {
			if (!trimmed) return;
			if (trimmed.startsWith('{')) {
				try {
					const event = JSON.parse(trimmed) as {
						type?: string;
						thread_id?: string;
						item?: { type?: string; text?: string };
						delta?: { text?: string };
					};
					if (event.type === 'thread.started' && event.thread_id) {
						setConversationId(event.thread_id);
						callbacks.onConversationId?.(event.thread_id);
					} else if (event.type === 'item.completed') {
						if (event.item?.type === 'agent_message' && event.item?.text) {
							const text = event.item.text;
							const tokenChunk = hasEmittedText ? `\n\n${text}` : text;
							hasEmittedText = true;
							callbacks.onToken?.(tokenChunk);
						}
					} else if (event.type === 'item.delta') {
						const deltaText = event.delta?.text || event.item?.text || '';
						if (deltaText) {
							hasEmittedText = true;
							callbacks.onToken?.(deltaText);
						}
					}
				} catch {
					const fallback = appendNewlineFallback ? `${trimmed}\n` : trimmed;
					hasEmittedText = true;
					callbacks.onToken?.(fallback);
				}
			} else {
				const fallback = appendNewlineFallback ? `${trimmed}\n` : trimmed;
				hasEmittedText = true;
				callbacks.onToken?.(fallback);
			}
		};

		return {
			onChunk(chunk: string): void {
				jsonBuffer += chunk;
				const lines = jsonBuffer.split('\n');
				jsonBuffer = lines.pop() || '';
				for (const line of lines) {
					processLine(line.trim(), true);
				}
			},
			flush(): void {
				const trimmed = jsonBuffer.trim();
				jsonBuffer = '';
				if (trimmed) {
					processLine(trimmed, false);
				}
			}
		};
	}

	mapAuthError(errorCheck: string): string | null {
		if (
			errorCheck.includes('not logged in') ||
			errorCheck.includes('not authenticated') ||
			errorCheck.includes('logged out') ||
			errorCheck.includes('login required') ||
			(errorCheck.includes('unauthorized') && !errorCheck.includes('allow-all'))
		) {
			return 'OpenAI Codex CLI is not signed in. Run "codex login" in your terminal to sign in.';
		}
		return null;
	}
}

export function readCodexModelsCache(home: string): { models: ModelDefinition[]; usedFallback: boolean; cacheError?: string } {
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
