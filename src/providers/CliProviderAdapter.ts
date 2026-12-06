import type { spawn } from 'child_process';
import * as path from 'path';
import type {
	AiProviderId,
	CliStreamCallbacks,
	ModelDefinition,
	ModelDiscoveryResult,
	ProviderConfig
} from '../types';

export interface SendPromptOptions {
	attachedFiles?: string[];
}

export interface ProviderExecution {
	command: string;
	prefixArgs: string[];
}

export interface ProviderExecutionContext {
	spawner: typeof spawn;
	getSpawnEnvironment: () => NodeJS.ProcessEnv;
	resolveExecution: (config: ProviderConfig, providerId: AiProviderId, vaultPath?: string) => ProviderExecution;
	toWslPath: (winPath: string) => string;
	isVaultFileOrDirectory: (targetPath: string) => { exists: boolean; isDirectory: boolean };
	getUserHomeDir: () => string;
	useLocalAppDataEnv?: boolean;
	allowAutoApprove?: boolean;
}

export interface ProviderStreamParser {
	onChunk: (chunk: string) => void;
	flush: () => void;
}

export interface AuthCheckResult {
	loggedIn: boolean;
	error?: string;
}

export interface FallbackRetryDecision {
	nextModel: string;
	noticeText: string;
}

export interface CliProviderAdapter {
	readonly id: AiProviderId;
	readonly defaultModels: ModelDefinition[];
	readonly usesStdinForPrompt?: boolean;

	getModelDiscoveryArgs(): string[];

	buildPromptArgs(
		config: ProviderConfig,
		prompt: string,
		options: SendPromptOptions | undefined,
		ctx: ProviderExecutionContext
	): string[];

	checkAuthStatus(
		config: ProviderConfig,
		ctx: ProviderExecutionContext
	): Promise<AuthCheckResult>;

	discoverModels?(
		config: ProviderConfig,
		ctx: ProviderExecutionContext
	): Promise<ModelDiscoveryResult>;

	parseModels?(rawOutput: string): ModelDefinition[];

	augmentDiscoveredModels?(
		models: ModelDefinition[],
		ctx: ProviderExecutionContext
	): Promise<ModelDefinition[]>;

	getDefaultModels?(ctx: ProviderExecutionContext): ModelDefinition[];

	createStreamParser?(
		callbacks: CliStreamCallbacks,
		setConversationId: (id: string) => void
	): ProviderStreamParser;

	mapAuthError?(errorCheck: string): string | null;

	shouldRetryWithFallback?(
		config: ProviderConfig,
		finalError: string,
		fullResponse: string
	): FallbackRetryDecision | null;
}

/**
 * Resolves unique parent directories (or directory paths themselves) for attached files,
 * formatted for Windows or WSL as configured.
 */
export function collectAttachedDirs(
	attachedFiles: string[] | undefined,
	useWsl: boolean,
	ctx: Pick<ProviderExecutionContext, 'isVaultFileOrDirectory' | 'toWslPath'>
): string[] {
	const validFiles = (attachedFiles || []).filter(f => f && ctx.isVaultFileOrDirectory(f).exists);
	const addedDirs = new Set<string>();
	const result: string[] = [];

	for (const f of validFiles) {
		try {
			const info = ctx.isVaultFileOrDirectory(f);
			const dir = info.isDirectory ? f : path.dirname(f);
			if (!addedDirs.has(dir)) {
				addedDirs.add(dir);
				result.push(useWsl ? ctx.toWslPath(dir) : dir);
			}
		} catch {
			// ignore filesystem errors
		}
	}

	return result;
}
