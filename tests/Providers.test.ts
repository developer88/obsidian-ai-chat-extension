import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
	AntigravityProviderAdapter,
	ClaudeProviderAdapter,
	CodexProviderAdapter,
	CopilotProviderAdapter,
	PiProviderAdapter,
	collectAttachedDirs,
	getProviderAdapter,
	parseAntigravityModels,
	parsePiModels,
	ProviderExecutionContext
} from '../src/providers';
import {
	ANTIGRAVITY_MODELS,
	DEFAULT_PROVIDER_CONFIGS,
	PI_DEFAULT_MODELS,
	cloneProviderConfig
} from '../src/types';

function createMockContext(overrides: Partial<ProviderExecutionContext> = {}): ProviderExecutionContext {
	return {
		spawner: (() => { throw new Error('spawner not expected'); }) as never,
		getSpawnEnvironment: () => ({}),
		resolveExecution: (_cfg, id) => ({ command: id, prefixArgs: [] }),
		toWslPath: (p) => p.replace(/^([a-zA-Z]):[\\/](.*)$/, (_, d: string, rest: string) => `/mnt/${d.toLowerCase()}/${rest.replace(/\\/g, '/')}`),
		isVaultFileOrDirectory: () => ({ exists: true, isDirectory: false }),
		getUserHomeDir: () => '/mock/home',
		...overrides
	};
}

describe('Providers - Registry & Adapter Contracts', () => {
	test('getProviderAdapter returns distinct adapter per provider and falls back to antigravity', () => {
		assert.ok(getProviderAdapter('antigravity') instanceof AntigravityProviderAdapter);
		assert.ok(getProviderAdapter('copilot') instanceof CopilotProviderAdapter);
		assert.ok(getProviderAdapter('pi') instanceof PiProviderAdapter);
		assert.ok(getProviderAdapter('claude') instanceof ClaudeProviderAdapter);
		assert.ok(getProviderAdapter('codex') instanceof CodexProviderAdapter);
		assert.ok(getProviderAdapter('unknown' as never) instanceof AntigravityProviderAdapter);
	});

	test('collectAttachedDirs deduplicates directories and converts to WSL paths when enabled', () => {
		const ctx = createMockContext({
			isVaultFileOrDirectory: (target) => ({
				exists: true,
				isDirectory: target.endsWith('folder')
			})
		});

		const winDirs = collectAttachedDirs(
			['/vault/notes/a.md', '/vault/notes/b.md', '/vault/folder'],
			false,
			ctx
		);
		assert.deepEqual(winDirs, ['/vault/notes', '/vault/folder']);

		const wslDirs = collectAttachedDirs(
			['C:/vault/notes/a.md', 'C:/vault/notes/b.md'],
			true,
			ctx
		);
		assert.deepEqual(wslDirs, ['/mnt/c/vault/notes']);
	});
});

describe('AntigravityProviderAdapter', () => {
	test('parseAntigravityModels groups effort variants and falls back on empty output', () => {
		const raw = [
			'Available models:',
			'ID                       Name',
			'---',
			'gemini-3.8-flash-low     Gemini 3.8 Flash (Low)',
			'gemini-3.8-flash-medium  Gemini 3.8 Flash (Medium)',
			'gemini-3.8-flash-high    Gemini 3.8 Flash (High)',
			'claude-sonnet-4-6        Claude Sonnet 4.6'
		].join('\n');

		const parsed = parseAntigravityModels(raw);
		assert.equal(parsed.length, 2);
		assert.equal(parsed[0].id, 'gemini-3.8-flash');
		assert.deepEqual(parsed[0].efforts, ['Low', 'Medium', 'High']);
		assert.equal(parsed[0].defaultEffort, 'Medium');
		assert.equal(parsed[0].effortModelMap?.high, 'gemini-3.8-flash-high');
		assert.equal(parsed[1].id, 'claude-sonnet-4-6');

		assert.deepEqual(parseAntigravityModels(''), ANTIGRAVITY_MODELS);
	});

	test('buildPromptArgs resolves effortModelMap and mapAuthError detects auth failures', () => {
		const adapter = new AntigravityProviderAdapter();
		const config = cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.antigravity);
		config.selectedModel = 'gemini-3.8-flash';
		config.modelEfforts = { 'gemini-3.8-flash': 'High' };

		const args = adapter.buildPromptArgs(config, 'Hello');
		assert.ok(args.includes('gemini-3.8-flash-high'));
		assert.ok(adapter.mapAuthError('401 unauthorized')?.includes('agy'));
		assert.equal(adapter.mapAuthError('network timeout'), null);
	});
});

describe('PiProviderAdapter', () => {
	test('parsePiModels parses scoped provider/model IDs and thinking flag', () => {
		const raw = [
			'provider       model              context  max  thinking',
			'github-copilot claude-sonnet-4.5  200k     16k  yes',
			'openai         gpt-4o             128k     16k  no'
		].join('\n');

		const parsed = parsePiModels(raw);
		assert.equal(parsed.length, 2);
		assert.equal(parsed[0].id, 'github-copilot/claude-sonnet-4.5');
		assert.deepEqual(parsed[0].efforts, ['Off', 'Low', 'Medium', 'High']);
		assert.equal(parsed[0].defaultEffort, 'High');
		assert.equal(parsed[1].id, 'openai/gpt-4o');
		assert.deepEqual(parsed[1].efforts, []);

		assert.deepEqual(parsePiModels(''), PI_DEFAULT_MODELS);
	});

	test('usesStdinForPrompt is true', () => {
		const adapter = new PiProviderAdapter();
		assert.equal(adapter.usesStdinForPrompt, true);
	});
});

describe('CodexProviderAdapter', () => {
	test('createStreamParser handles NDJSON events and flushes trailing buffer', () => {
		const adapter = new CodexProviderAdapter();
		const tokens: string[] = [];
		const convIds: string[] = [];

		const parser = adapter.createStreamParser(
			{ onToken: (t) => tokens.push(t), onConversationId: (id) => convIds.push(id) },
			(id) => convIds.push(`saved:${id}`)
		);

		parser.onChunk('{"type":"thread.started","thread_id":"thr_abc12345"}\n');
		parser.onChunk('{"type":"item.delta","delta":{"text":"Hello "}}\n');
		parser.onChunk('{"type":"item.completed","item":{"type":"agent_message","text":"World"}}');
		parser.flush();

		assert.deepEqual(convIds, ['saved:thr_abc12345', 'thr_abc12345']);
		assert.deepEqual(tokens, ['Hello ', '\n\nWorld']);
	});
});

describe('CopilotProviderAdapter & Permission Gating', () => {
	test('CopilotProviderAdapter.shouldRetryWithFallback triggers only on non-auto unavailable model error', () => {
		const adapter = new CopilotProviderAdapter();
		const config = cloneProviderConfig(DEFAULT_PROVIDER_CONFIGS.copilot);
		config.selectedModel = 'claude-3.7-sonnet';

		const decision = adapter.shouldRetryWithFallback(
			config,
			'Model claude-3.7-sonnet from --model flag is not available',
			''
		);
		assert.ok(decision);
		assert.equal(decision?.nextModel, 'auto');

		config.selectedModel = 'auto';
		assert.equal(
			adapter.shouldRetryWithFallback(config, 'from --model flag is not available', ''),
			null
		);
	});

	test('buildPromptArgs only includes auto-approve flags when allowAutoApprove is true', () => {
		const agy = new AntigravityProviderAdapter();
		const copilot = new CopilotProviderAdapter();
		const claude = new ClaudeProviderAdapter();

		const noApproveCtx = createMockContext({ allowAutoApprove: false });
		const approveCtx = createMockContext({ allowAutoApprove: true });

		assert.equal(agy.buildPromptArgs(DEFAULT_PROVIDER_CONFIGS.antigravity, 'Hi', undefined, noApproveCtx).includes('--dangerously-skip-permissions'), false);
		assert.equal(agy.buildPromptArgs(DEFAULT_PROVIDER_CONFIGS.antigravity, 'Hi', undefined, approveCtx).includes('--dangerously-skip-permissions'), true);

		assert.equal(copilot.buildPromptArgs(DEFAULT_PROVIDER_CONFIGS.copilot, 'Hi', undefined, noApproveCtx).includes('--allow-all-tools'), false);
		assert.equal(copilot.buildPromptArgs(DEFAULT_PROVIDER_CONFIGS.copilot, 'Hi', undefined, approveCtx).includes('--allow-all-tools'), true);

		assert.equal(claude.buildPromptArgs(DEFAULT_PROVIDER_CONFIGS.claude, 'Hi', undefined, noApproveCtx).includes('--dangerously-skip-permissions'), false);
		assert.equal(claude.buildPromptArgs(DEFAULT_PROVIDER_CONFIGS.claude, 'Hi', undefined, approveCtx).includes('--dangerously-skip-permissions'), true);
	});
});
