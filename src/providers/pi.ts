import { ModelDefinition, PI_DEFAULT_MODELS, ProviderConfig } from '../types';
import {
	AuthCheckResult,
	CliProviderAdapter,
	ProviderExecutionContext,
	SendPromptOptions
} from './CliProviderAdapter';

export function parsePiModels(rawOutput: string): ModelDefinition[] {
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

export class PiProviderAdapter implements CliProviderAdapter {
	readonly id = 'pi' as const;
	readonly defaultModels = PI_DEFAULT_MODELS;
	readonly usesStdinForPrompt = true;

	getModelDiscoveryArgs(): string[] {
		return ['--list-models'];
	}

	parseModels(rawOutput: string): ModelDefinition[] {
		return parsePiModels(rawOutput);
	}

	buildPromptArgs(
		config: ProviderConfig,
		_prompt: string,
		options: SendPromptOptions | undefined,
		ctx: ProviderExecutionContext
	): string[] {
		// Pi Coding Agent uses -p (print/non-interactive mode) and reads the prompt from stdin.
		// Passing prompt via stdin avoids Windows cmd.exe argument newline truncation and the 8191-char limit.
		const args: string[] = ['-p'];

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
		const validFiles = (options?.attachedFiles || []).filter(f => f && ctx.isVaultFileOrDirectory(f).exists);
		if (validFiles.length > 0) {
			const formattedFiles = validFiles.map(f => `@${config.useWsl ? ctx.toWslPath(f) : f}`);
			args.push('--', ...formattedFiles);
		}

		return args;
	}

	async checkAuthStatus(): Promise<AuthCheckResult> {
		return { loggedIn: true };
	}
}
