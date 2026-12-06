import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
	DEFAULT_SETTINGS,
	DEFAULT_PROVIDER_CONFIGS,
	ANTIGRAVITY_MODELS,
	PI_DEFAULT_MODELS,
	COPILOT_DEFAULT_MODELS,
	AiChatPluginSettings,
	ProviderConfig,
	AiProviderId,
	cloneProviderConfig,
	cloneDefaultProviderConfigs
} from '../src/types';

// Migration function mirroring the logic in AntigravityPlugin.prototype.loadSettings
function migrateSettings(rawData: Record<string, unknown> | null): AiChatPluginSettings {
	const settings: AiChatPluginSettings = {
		...DEFAULT_SETTINGS,
		providers: cloneDefaultProviderConfigs(),
		...((rawData as Partial<AiChatPluginSettings>) || {})
	};

	if (!settings.providers) {
		settings.providers = cloneDefaultProviderConfigs();
	} else {
		for (const provKey of Object.keys(DEFAULT_PROVIDER_CONFIGS) as AiProviderId[]) {
			if (!settings.providers[provKey]) {
				settings.providers[provKey] = cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS[provKey]);
			}
		}
	}

	if (settings.providers.copilot) {
		const copilotConfig = settings.providers.copilot;
		if (!copilotConfig.cachedModels || copilotConfig.cachedModels.length === 0) {
			copilotConfig.cachedModels = [...COPILOT_DEFAULT_MODELS];
		} else if (!copilotConfig.cachedModels.some(m => m.id === 'auto')) {
			copilotConfig.cachedModels.unshift({
				id: 'auto',
				label: 'Copilot Fusion (Auto - Recommended)',
				efforts: []
			});
		}
		if (!copilotConfig.selectedModel || !copilotConfig.cachedModels.some(m => m.id === copilotConfig.selectedModel)) {
			copilotConfig.selectedModel = 'auto';
		}
	}

	if (rawData?.cliCommand && settings.providers.antigravity) {
		settings.providers.antigravity.cliCommand = rawData.cliCommand;
	}
	if (rawData?.useWsl !== undefined && settings.providers.antigravity) {
		settings.providers.antigravity.useWsl = rawData.useWsl;
	}
	if (rawData?.selectedModel && settings.providers.antigravity) {
		settings.providers.antigravity.selectedModel = rawData.selectedModel;
	}
	if (rawData?.modelEfforts && settings.providers.antigravity) {
		settings.providers.antigravity.modelEfforts = Object.assign(
			{},
			settings.providers.antigravity.modelEfforts,
			rawData.modelEfforts
		);
	}
	if (rawData?.cachedModels && settings.providers.antigravity) {
		settings.providers.antigravity.cachedModels = rawData.cachedModels;
	}
	if (rawData?.extraCliFlags && settings.providers.antigravity) {
		settings.providers.antigravity.extraCliFlags = rawData.extraCliFlags;
	}
	if (rawData?.defaultMode && settings.providers.antigravity) {
		settings.providers.antigravity.defaultMode = rawData.defaultMode;
	}

	// Strip any legacy conversationId fields persisted before Path A
	delete (settings as unknown as Record<string, unknown>).conversationId;
	for (const provKey of Object.keys(settings.providers) as AiProviderId[]) {
		delete (settings.providers[provKey] as unknown as Record<string, unknown>).conversationId;
	}

	return settings;
}

describe('Settings & Migration', () => {
	test('initializes default settings with all providers', () => {
		const settings = migrateSettings(null);
		assert.equal(settings.activeProvider, 'antigravity');
		assert.ok(settings.providers.antigravity);
		assert.ok(settings.providers.copilot);
		assert.ok(settings.providers.pi);
		assert.ok(settings.providers.claude);
		assert.ok(settings.providers.codex);
		assert.ok(settings.providers.custom);

		assert.equal(settings.providers.antigravity.selectedModel, 'gemini-3.8-flash');
		assert.equal(settings.providers.pi.selectedModel, 'github-copilot/claude-sonnet-4.5');
		assert.equal(settings.providers.pi.modelEfforts['github-copilot/claude-sonnet-4.5'], 'High');
		assert.equal(settings.providers.claude.selectedModel, 'default');
		assert.equal(settings.providers.codex.selectedModel, 'gpt-6-luna');
		assert.equal(settings.providers.custom.cliCommand, 'super-ai');
		assert.equal(settings.providers.custom.promptTemplate, 'tell {prompt}');
	});

	test('migrates legacy single-provider settings to antigravity provider config', () => {
		const legacyData = {
			activeProvider: 'antigravity',
			cliCommand: '/custom/bin/agy',
			useWsl: true,
			selectedModel: 'gemini-3.1-pro',
			modelEfforts: { 'gemini-3.1-pro': 'High' },
			extraCliFlags: '--verbose',
			conversationId: 'legacy-conv-999'
		};

		const migrated = migrateSettings(legacyData);
		assert.equal(migrated.providers.antigravity.cliCommand, '/custom/bin/agy');
		assert.equal(migrated.providers.antigravity.useWsl, true);
		assert.equal(migrated.providers.antigravity.selectedModel, 'gemini-3.1-pro');
		assert.equal(migrated.providers.antigravity.modelEfforts['gemini-3.1-pro'], 'High');
		assert.equal(migrated.providers.antigravity.extraCliFlags, '--verbose');
		assert.equal('conversationId' in migrated, false);
		assert.equal('conversationId' in migrated.providers.antigravity, false);

		// Ensure copilot and pi were also populated with defaults
		assert.ok(migrated.providers.copilot);
		assert.ok(migrated.providers.pi);
		assert.equal(migrated.providers.pi.cliCommand, 'pi');
	});

	test('preserves existing multi-provider configurations and fills missing providers', () => {
		const existingData = {
			activeProvider: 'pi' as AiProviderId,
			providers: {
				pi: {
					id: 'pi' as AiProviderId,
					name: 'Pi Coding Agent',
					cliCommand: '/opt/homebrew/bin/pi',
					useWsl: false,
					extraCliFlags: '',
					selectedModel: 'github-copilot/gpt-4o',
					modelEfforts: {},
					cachedModels: PI_DEFAULT_MODELS,
					defaultMode: '',
					conversationId: 'pi-123'
				}
			}
		};

		const settings = migrateSettings(existingData);
		assert.equal(settings.activeProvider, 'pi');
		assert.equal(settings.providers.pi.cliCommand, '/opt/homebrew/bin/pi');
		assert.equal(settings.providers.pi.selectedModel, 'github-copilot/gpt-4o');
		assert.equal('conversationId' in settings.providers.pi, false);

		// Antigravity and Copilot should be added from defaults
		assert.ok(settings.providers.antigravity);
		assert.ok(settings.providers.copilot);
		assert.equal(settings.providers.antigravity.cliCommand, 'agy');
	});

	test('migrates Copilot provider to include auto and ensures valid selectedModel', () => {
		const staleCopilotData = {
			activeProvider: 'copilot' as AiProviderId,
			providers: {
				copilot: {
					id: 'copilot' as AiProviderId,
					name: 'GitHub Copilot',
					cliCommand: 'copilot',
					useWsl: false,
					extraCliFlags: '',
					selectedModel: '',
					modelEfforts: {},
					cachedModels: [
						{ id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5', efforts: [] }
					],
					defaultMode: '',
					conversationId: null
				}
			}
		};

		const settings = migrateSettings(staleCopilotData);
		assert.equal(settings.providers.copilot.cachedModels[0].id, 'auto');
		assert.equal(settings.providers.copilot.selectedModel, 'auto');
	});

	test('initializes default dictation settings to OS dictation and preserves existing configs on migration', () => {
		const defaults = migrateSettings(null);
		assert.equal(defaults.enableDictation, false);
		assert.equal(defaults.dictationMode, 'os');
		assert.equal(defaults.sttCliCommand, '');
		assert.equal(defaults.sttCliArgs, '{file}');
		assert.equal(defaults.sttUseWsl, false);

		const legacyData = {
			activeProvider: 'claude' as AiProviderId,
			autoScrollChat: false
		};
		const migrated = migrateSettings(legacyData);
		assert.equal(migrated.enableDictation, false);
		assert.equal(migrated.dictationMode, 'os');
		assert.equal(migrated.sttCliCommand, '');
		assert.equal(migrated.sttCliArgs, '{file}');
		assert.equal(migrated.sttUseWsl, false);
		assert.equal(migrated.activeProvider, 'claude');
		assert.equal(migrated.autoScrollChat, false);
	});
});
