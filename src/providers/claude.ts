import { CLAUDE_DEFAULT_MODELS, ModelDiscoveryResult, ProviderConfig } from '../types';
import {
	AuthCheckResult,
	CliProviderAdapter,
	collectAttachedDirs,
	ProviderExecutionContext,
	SendPromptOptions
} from './CliProviderAdapter';

export class ClaudeProviderAdapter implements CliProviderAdapter {
	readonly id = 'claude' as const;
	readonly defaultModels = CLAUDE_DEFAULT_MODELS;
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
		const args: string[] = [
			'-p',
			'--output-format',
			'text'
		];
		if (ctx.allowAutoApprove) {
			args.push('--dangerously-skip-permissions');
		}

		if (config.selectedModel) {
			args.push('--model', config.selectedModel);
		}

		const selectedEffort = config.modelEfforts?.[config.selectedModel];
		if (selectedEffort) {
			args.push('--effort', selectedEffort.toLowerCase());
		}

		for (const dir of collectAttachedDirs(options?.attachedFiles, config.useWsl, ctx)) {
			args.push('--add-dir', dir);
		}

		return args;
	}

	async checkAuthStatus(config: ProviderConfig, ctx: ProviderExecutionContext): Promise<AuthCheckResult> {
		try {
			const { command, prefixArgs } = ctx.resolveExecution(config, 'claude');
			const authChild = ctx.spawner(command, [...prefixArgs, 'auth', 'status'], {
				env: ctx.getSpawnEnvironment(),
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

	async discoverModels(config: ProviderConfig, ctx: ProviderExecutionContext): Promise<ModelDiscoveryResult> {
		const auth = await this.checkAuthStatus(config, ctx);
		return {
			success: true,
			models: CLAUDE_DEFAULT_MODELS,
			isFallback: !auth.loggedIn,
			error: auth.error
		};
	}

	mapAuthError(errorCheck: string): string | null {
		if (errorCheck.includes('not logged in')) {
			return 'Claude Code CLI is not signed in. Run "claude auth login" in your terminal to authenticate.';
		}
		return null;
	}
}
