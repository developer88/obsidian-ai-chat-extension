import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import { ANTIGRAVITY_MODELS, ModelDefinition, ProviderConfig } from '../types';
import {
	AuthCheckResult,
	CliProviderAdapter,
	ProviderExecutionContext,
	SendPromptOptions
} from './CliProviderAdapter';

export function parseAntigravityModels(rawOutput: string): ModelDefinition[] {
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

export class AntigravityProviderAdapter implements CliProviderAdapter {
	readonly id = 'antigravity' as const;
	readonly defaultModels = ANTIGRAVITY_MODELS;

	getModelDiscoveryArgs(): string[] {
		return ['models'];
	}

	parseModels(rawOutput: string): ModelDefinition[] {
		return parseAntigravityModels(rawOutput);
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
			'--output-format',
			'text'
		];
		if (ctx?.allowAutoApprove) {
			args.push('--dangerously-skip-permissions');
		}

		if (config.selectedModel) {
			const models = config.cachedModels && config.cachedModels.length > 0
				? config.cachedModels
				: ANTIGRAVITY_MODELS;
			const modelDef = models.find(m => m.id === config.selectedModel);
			const selectedEffort = (
				config.modelEfforts?.[config.selectedModel] ||
				modelDef?.defaultEffort ||
				'Medium'
			).toLowerCase();

			let exactCliModelId = config.selectedModel;
			if (modelDef?.effortModelMap?.[selectedEffort]) {
				exactCliModelId = modelDef.effortModelMap[selectedEffort];
			}

			args.push('--model', exactCliModelId);
		}

		return args;
	}

	async checkAuthStatus(config: ProviderConfig, ctx: ProviderExecutionContext): Promise<AuthCheckResult> {
		try {
			const home = ctx.getUserHomeDir();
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

			const { command, prefixArgs } = ctx.resolveExecution(config, 'antigravity');
			const child = ctx.spawner(command, [...prefixArgs, 'models'], {
				env: ctx.getSpawnEnvironment(),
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

	mapAuthError(errorCheck: string): string | null {
		if (
			errorCheck.includes('not authenticated') ||
			errorCheck.includes('please sign in') ||
			errorCheck.includes('authentication failed') ||
			errorCheck.includes('oauth_creds') ||
			errorCheck.includes('401 unauthorized')
		) {
			return 'Google Antigravity CLI is not signed in. Run "agy" in your terminal to authenticate.';
		}
		return null;
	}
}
