export type AiProviderId = 'antigravity' | 'copilot' | 'pi' | 'claude' | 'codex' | 'custom';
export type DictationMode = 'os' | 'local-cli';

export interface ModelDefinition {
	id: string;
	label: string;
	efforts: string[]; // e.g. ['Low', 'Medium', 'High'] or empty [] if not applicable
	defaultEffort?: string;
	effortModelMap?: Record<string, string>; // e.g. { 'low': 'gemini-3.8-flash-low', 'medium': 'gemini-3.8-flash-medium' }
}

export interface ModelDiscoveryResult {
	success: boolean;
	models: ModelDefinition[];
	isFallback: boolean;
	error?: string;
}

export interface ProviderConfig {
	id: AiProviderId;
	name: string;
	enabled: boolean;
	cliCommand: string;
	useWsl: boolean;
	wslDistro?: string;
	extraCliFlags: string;
	selectedModel: string;
	modelEfforts: Record<string, string>;
	cachedModels: ModelDefinition[];
	lastRetrieved?: number;
	defaultMode: string;
	conversationId: string | null;
	promptTemplate?: string;
}

export const ANTIGRAVITY_MODELS: ModelDefinition[] = [
	{
		id: 'gemini-3.8-flash',
		label: 'Gemini 3.8 Flash',
		efforts: ['Low', 'Medium', 'High'],
		defaultEffort: 'Medium',
		effortModelMap: {
			'low': 'gemini-3.8-flash-low',
			'medium': 'gemini-3.8-flash-medium',
			'high': 'gemini-3.8-flash-high'
		}
	},
	{
		id: 'gemini-3.7-flash',
		label: 'Gemini 3.7 Flash',
		efforts: ['Low', 'Medium', 'High'],
		defaultEffort: 'Medium',
		effortModelMap: {
			'low': 'gemini-3.7-flash-low',
			'medium': 'gemini-3.7-flash-medium',
			'high': 'gemini-3.7-flash-high'
		}
	},
	{
		id: 'gemini-3.6-flash',
		label: 'Gemini 3.6 Flash',
		efforts: ['Low', 'Medium', 'High'],
		defaultEffort: 'Medium',
		effortModelMap: {
			'low': 'gemini-3.6-flash-low',
			'medium': 'gemini-3.6-flash-medium',
			'high': 'gemini-3.6-flash-high'
		}
	},
	{
		id: 'gemini-3.1-pro',
		label: 'Gemini 3.1 Pro',
		efforts: ['Low', 'High'],
		defaultEffort: 'Low',
		effortModelMap: {
			'low': 'gemini-3.1-pro-low',
			'high': 'gemini-3.1-pro-high'
		}
	},
	{
		id: 'claude-sonnet-4-6',
		label: 'Claude Sonnet 4.6 (Thinking)',
		efforts: [],
		effortModelMap: {}
	},
	{
		id: 'claude-opus-4-6-thinking',
		label: 'Claude Opus 4.6 (Thinking)',
		efforts: [],
		effortModelMap: {}
	},
	{
		id: 'gpt-oss-120b',
		label: 'GPT-OSS 120B',
		efforts: ['Medium'],
		defaultEffort: 'Medium',
		effortModelMap: {
			'medium': 'gpt-oss-120b-medium'
		}
	}
];

export const PI_DEFAULT_MODELS: ModelDefinition[] = [
	{
		id: 'github-copilot/claude-sonnet-4.5',
		label: 'Claude Sonnet 4.5 (GitHub Copilot)',
		efforts: ['Off', 'Low', 'Medium', 'High'],
		defaultEffort: 'High'
	},
	{
		id: 'github-copilot/claude-haiku-4.5',
		label: 'Claude Haiku 4.5 (GitHub Copilot)',
		efforts: ['Off', 'Low', 'Medium', 'High'],
		defaultEffort: 'High'
	},
	{
		id: 'github-copilot/gpt-4o',
		label: 'GPT-4o (GitHub Copilot)',
		efforts: []
	}
];

export const COPILOT_DEFAULT_MODELS: ModelDefinition[] = [
	{
		id: 'auto',
		label: 'Copilot Fusion (Auto - Recommended)',
		efforts: []
	},
	{
		id: 'claude-3.7-sonnet',
		label: 'Claude 3.7 Sonnet (Paid plans)',
		efforts: []
	},
	{
		id: 'claude-3.5-sonnet',
		label: 'Claude 3.5 Sonnet (Paid plans)',
		efforts: []
	},
	{
		id: 'gpt-4o',
		label: 'GPT-4o (Paid plans)',
		efforts: []
	},
	{
		id: 'o3-mini',
		label: 'o3-mini (Paid plans)',
		efforts: []
	},
	{
		id: 'o1-mini',
		label: 'o1-mini (Paid plans)',
		efforts: []
	}
];

export const CLAUDE_DEFAULT_MODELS: ModelDefinition[] = [
	{
		id: 'default',
		label: 'Default (Claude Code Recommended)',
		efforts: ['Low', 'Medium', 'High', 'Max'],
		defaultEffort: 'Medium'
	},
	{
		id: 'sonnet',
		label: 'Claude Sonnet (Latest)',
		efforts: ['Low', 'Medium', 'High', 'Max'],
		defaultEffort: 'Medium'
	},
	{
		id: 'claude-3-7-sonnet',
		label: 'Claude 3.7 Sonnet',
		efforts: ['Low', 'Medium', 'High', 'Max'],
		defaultEffort: 'Medium'
	},
	{
		id: 'claude-3-5-sonnet',
		label: 'Claude 3.5 Sonnet',
		efforts: []
	},
	{
		id: 'haiku',
		label: 'Claude Haiku (Fast)',
		efforts: []
	},
	{
		id: 'claude-3-5-haiku',
		label: 'Claude 3.5 Haiku',
		efforts: []
	},
	{
		id: 'opus',
		label: 'Claude Opus (Deep)',
		efforts: ['Low', 'Medium', 'High', 'Max'],
		defaultEffort: 'Medium'
	},
	{
		id: 'claude-3-opus',
		label: 'Claude 3 Opus',
		efforts: []
	}
];

export const CODEX_DEFAULT_MODELS: ModelDefinition[] = [
	{
		id: 'gpt-6-luna',
		label: 'GPT-6-Luna (Recommended)',
		efforts: ['Low', 'Medium', 'High', 'Xhigh', 'Max'],
		defaultEffort: 'Low'
	},
	{
		id: 'gpt-5.6-luna',
		label: 'GPT-5.6-Luna',
		efforts: ['Low', 'Medium', 'High', 'Xhigh', 'Max'],
		defaultEffort: 'Low'
	}
];

export const PROVIDER_METADATA: Record<AiProviderId, { name: string; defaultCmd: string }> = {
	antigravity: {
		name: 'Google Antigravity',
		defaultCmd: 'agy'
	},
	copilot: {
		name: 'GitHub Copilot',
		defaultCmd: 'copilot'
	},
	pi: {
		name: 'Pi Coding Agent',
		defaultCmd: 'pi'
	},
	claude: {
		name: 'Claude Code',
		defaultCmd: 'claude'
	},
	codex: {
		name: 'OpenAI Codex',
		defaultCmd: 'codex'
	},
	custom: {
		name: 'Custom CLI',
		defaultCmd: 'super-ai'
	}
};

export interface AiChatPluginSettings {
	activeProvider: AiProviderId;
	providers: Record<AiProviderId, ProviderConfig>;
	autoAttachActiveNote: boolean;
	autoIncludeSelection: boolean;
	autoScrollChat: boolean;
	showStatusBarItem?: boolean;
	hasAcceptedProcessExecutionDisclaimer?: boolean;
	enableContextAttachment: boolean;
	autoAttachContext: boolean;
	contextScope: 'file' | 'folder';
	contextPath: string;
	enableDictation: boolean;
	dictationMode: DictationMode;
	sttCliCommand: string;
	sttCliArgs: string;
	sttUseWsl: boolean;
	sttWslDistro?: string;

	// Legacy backward-compatibility fields (migrated to active provider)
	cliCommand?: string;
	useWsl?: boolean;
	selectedModel?: string;
	modelEfforts?: Record<string, string>;
	cachedModels?: ModelDefinition[];
	defaultMode?: string;
	extraCliFlags?: string;
	conversationId?: string | null;
}

export const DEFAULT_PROVIDER_CONFIGS: Record<AiProviderId, ProviderConfig> = {
	antigravity: {
		id: 'antigravity',
		name: 'Google Antigravity',
		enabled: true,
		cliCommand: 'agy',
		useWsl: false,
		extraCliFlags: '',
		selectedModel: 'gemini-3.8-flash',
		modelEfforts: {
			'gemini-3.8-flash': 'Medium',
			'gemini-3.7-flash': 'Medium',
			'gemini-3.6-flash': 'Medium',
			'gemini-3.1-pro': 'Low',
			'gpt-oss-120b': 'Medium'
		},
		cachedModels: ANTIGRAVITY_MODELS,
		defaultMode: '',
		conversationId: null
	},
	copilot: {
		id: 'copilot',
		name: 'GitHub Copilot',
		enabled: false,
		cliCommand: 'copilot',
		useWsl: false,
		extraCliFlags: '',
		selectedModel: 'auto',
		modelEfforts: {},
		cachedModels: COPILOT_DEFAULT_MODELS,
		defaultMode: '',
		conversationId: null
	},
	pi: {
		id: 'pi',
		name: 'Pi Coding Agent',
		enabled: false,
		cliCommand: 'pi',
		useWsl: false,
		extraCliFlags: '',
		selectedModel: 'github-copilot/claude-sonnet-4.5',
		modelEfforts: {
			'github-copilot/claude-sonnet-4.5': 'High'
		},
		cachedModels: PI_DEFAULT_MODELS,
		defaultMode: '',
		conversationId: null
	},
	claude: {
		id: 'claude',
		name: 'Claude Code',
		enabled: false,
		cliCommand: 'claude',
		useWsl: false,
		extraCliFlags: '',
		selectedModel: 'default',
		modelEfforts: {
			'default': 'Medium',
			'sonnet': 'Medium',
			'claude-3-7-sonnet': 'Medium',
			'opus': 'Medium'
		},
		cachedModels: CLAUDE_DEFAULT_MODELS,
		defaultMode: '',
		conversationId: null
	},
	codex: {
		id: 'codex',
		name: 'OpenAI Codex',
		enabled: false,
		cliCommand: 'codex',
		useWsl: false,
		extraCliFlags: '',
		selectedModel: 'gpt-6-luna',
		modelEfforts: {
			'gpt-6-luna': 'Low',
			'o3': 'Medium',
			'o3-mini': 'Low'
		},
		cachedModels: CODEX_DEFAULT_MODELS,
		defaultMode: '',
		conversationId: null
	},
	custom: {
		id: 'custom',
		name: 'Custom CLI',
		enabled: false,
		cliCommand: 'super-ai',
		useWsl: false,
		extraCliFlags: '',
		selectedModel: '',
		modelEfforts: {},
		cachedModels: [],
		defaultMode: '',
		conversationId: null,
		promptTemplate: 'tell {prompt}'
	}
};

export function cloneProviderConfig(config: ProviderConfig): ProviderConfig {
	return {
		id: config.id,
		name: config.name,
		enabled: config.enabled ?? false,
		cliCommand: config.cliCommand,
		useWsl: config.useWsl,
		wslDistro: config.wslDistro,
		extraCliFlags: config.extraCliFlags,
		selectedModel: config.selectedModel,
		modelEfforts: { ...config.modelEfforts },
		cachedModels: config.cachedModels.map((m) => ({
			id: m.id,
			label: m.label,
			efforts: [...m.efforts],
			defaultEffort: m.defaultEffort,
			effortModelMap: m.effortModelMap ? { ...m.effortModelMap } : undefined
		})),
		lastRetrieved: config.lastRetrieved,
		defaultMode: config.defaultMode,
		conversationId: config.conversationId,
		promptTemplate: config.promptTemplate
	};
}

export function cloneDefaultProviderConfigs(): Record<AiProviderId, ProviderConfig> {
	return {
		antigravity: cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.antigravity),
		copilot: cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.copilot),
		pi: cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.pi),
		claude: cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.claude),
		codex: cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.codex),
		custom: cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.custom)
	};
}

export const DEFAULT_SETTINGS: AiChatPluginSettings = {
	activeProvider: 'antigravity',
	providers: DEFAULT_PROVIDER_CONFIGS,
	autoAttachActiveNote: true,
	autoIncludeSelection: true,
	autoScrollChat: true,
	hasAcceptedProcessExecutionDisclaimer: false,
	enableContextAttachment: false,
	autoAttachContext: true,
	contextScope: 'file',
	contextPath: '',
	enableDictation: false,
	dictationMode: 'os',
	sttCliCommand: '',
	sttCliArgs: '{file}',
	sttUseWsl: false,
	sttWslDistro: ''
};

export type MessageRole = 'user' | 'assistant' | 'system' | 'error';

export interface ChatMessage {
	id: string;
	role: MessageRole;
	content: string;
	timestamp: number;
	attachedNotePath?: string;
	attachedNoteTitle?: string;
	attachedSelection?: string;
	attachedContextPath?: string;
	attachedContextTitle?: string;
	attachedContextScope?: 'file' | 'folder';
	providerId?: AiProviderId;
	providerName?: string;
	modelLabel?: string;
	effort?: string;
	isStreaming?: boolean;
}

export interface ActiveNoteContext {
	path: string;
	fullPath?: string;
	title: string;
	content?: string;
	selection?: string;
	startLine?: number;
	endLine?: number;
}

export interface CliStreamCallbacks {
	onToken?: (token: string) => void;
	onConversationId?: (id: string) => void;
	onComplete?: (fullText: string, conversationId?: string) => void;
	onError?: (error: string) => void;
}
