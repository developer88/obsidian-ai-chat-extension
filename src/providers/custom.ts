import { ModelDiscoveryResult, ProviderConfig } from '../types';
import { AuthCheckResult, CliProviderAdapter, SendPromptOptions } from './CliProviderAdapter';

export function buildCustomCliArgs(template: string | undefined, prompt: string): string[] {
	const rawTemplate = template?.trim() || 'tell {prompt}';
	const args: string[] = [];

	if (rawTemplate.includes('{prompt}')) {
		const parts = rawTemplate.split(/\s+/);
		for (const part of parts) {
			if (part === '{prompt}') {
				args.push(prompt);
			} else if (part.includes('{prompt}')) {
				args.push(part.replace('{prompt}', prompt));
			} else {
				args.push(part);
			}
		}
	} else {
		if (rawTemplate.length > 0) {
			args.push(...rawTemplate.split(/\s+/));
		}
		args.push(prompt);
	}

	return args;
}

export class CustomProviderAdapter implements CliProviderAdapter {
	readonly id = 'custom' as const;
	readonly defaultModels = [];

	getModelDiscoveryArgs(): string[] {
		return [];
	}

	buildPromptArgs(
		config: ProviderConfig,
		prompt: string,
		_options?: SendPromptOptions
	): string[] {
		return buildCustomCliArgs(config.promptTemplate, prompt);
	}

	async checkAuthStatus(): Promise<AuthCheckResult> {
		return { loggedIn: true };
	}

	async discoverModels(): Promise<ModelDiscoveryResult> {
		return {
			success: true,
			models: [],
			isFallback: false
		};
	}
}
