import type { AiProviderId } from '../types';
import { AntigravityProviderAdapter } from './antigravity';
import { ClaudeProviderAdapter } from './claude';
import type { CliProviderAdapter } from './CliProviderAdapter';
import { CodexProviderAdapter } from './codex';
import { CopilotProviderAdapter } from './copilot';
import { CustomProviderAdapter } from './custom';
import { PiProviderAdapter } from './pi';

export type {
	AuthCheckResult,
	CliProviderAdapter,
	FallbackRetryDecision,
	ProviderExecution,
	ProviderExecutionContext,
	ProviderStreamParser,
	SendPromptOptions
} from './CliProviderAdapter';
export { collectAttachedDirs } from './CliProviderAdapter';
export { AntigravityProviderAdapter, parseAntigravityModels } from './antigravity';
export {
	CopilotProviderAdapter,
	getCopilotPlanStatus,
	getCopilotUserCachePath,
	getLocalCopilotModels,
	parseCopilotModels
} from './copilot';
export { PiProviderAdapter, parsePiModels } from './pi';
export { ClaudeProviderAdapter } from './claude';
export { CodexProviderAdapter } from './codex';
export { CustomProviderAdapter, buildCustomCliArgs } from './custom';

export const PROVIDER_ADAPTERS: Record<AiProviderId, CliProviderAdapter> = {
	antigravity: new AntigravityProviderAdapter(),
	copilot: new CopilotProviderAdapter(),
	pi: new PiProviderAdapter(),
	claude: new ClaudeProviderAdapter(),
	codex: new CodexProviderAdapter(),
	custom: new CustomProviderAdapter()
};

export function getProviderAdapter(providerId: AiProviderId): CliProviderAdapter {
	return PROVIDER_ADAPTERS[providerId] || PROVIDER_ADAPTERS.antigravity;
}
