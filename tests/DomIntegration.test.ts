import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { AgyCliService } from '../src/services/AgyCliService';
import {
	AiChatPluginSettings,
	DEFAULT_SETTINGS,
	cloneDefaultProviderConfigs
} from '../src/types';
import { installObsidianDomHarness, ObsidianDomTestContext } from './helpers/obsidianDomHarness';

class MockChildProcess extends EventEmitter {
	stdout = new EventEmitter();
	stderr = new EventEmitter();
	stdin = Object.assign(new EventEmitter(), {
		write: () => true,
		end: () => {}
	});
	killed = false;
	exitCode: number | null = null;
	signalCode: NodeJS.Signals | null = null;
	signals: Array<NodeJS.Signals | number | undefined> = [];

	kill(signal?: NodeJS.Signals | number): boolean {
		this.signals.push(signal);
		this.killed = true;
		return true;
	}
}

function createSettings(overrides: Partial<AiChatPluginSettings> = {}): AiChatPluginSettings {
	return {
		...DEFAULT_SETTINGS,
		providers: cloneDefaultProviderConfigs(),
		hasAcceptedProcessExecutionDisclaimer: true,
		...overrides
	};
}

describe('AgyCliService - abort() & sendPrompt() Promise lifecycle', () => {
	let ctx: ObsidianDomTestContext;

	beforeEach(() => {
		ctx = installObsidianDomHarness();
	});

	afterEach(() => {
		ctx.cleanup();
	});

	test('abort() captures process synchronously, sends SIGINT, and falls back to SIGTERM after 400ms if still alive', async () => {
		let proc: MockChildProcess | null = null;
		const settings = createSettings({ activeProvider: 'antigravity' });
		const service = new AgyCliService(
			{ vault: { adapter: { getBasePath: () => '/mock/vault' } } } as never,
			() => settings,
			async () => {},
			(() => {
				proc = new MockChildProcess();
				return proc as never;
			}) as never
		);

		const promptPromise = service.sendPrompt('Hello', {});
		assert.ok(proc);

		service.abort();
		assert.equal(service.isRunning(), false);
		assert.deepEqual(proc!.signals, ['SIGINT']);

		await new Promise((r) => setTimeout(r, 450));
		assert.deepEqual(proc!.signals, ['SIGINT', 'SIGTERM']);

		proc!.emit('close', null, 'SIGTERM');
		await promptPromise;
	});

	test('abort() cancels SIGTERM fallback when process exits before 400ms', async () => {
		let proc: MockChildProcess | null = null;
		const settings = createSettings({ activeProvider: 'antigravity' });
		const service = new AgyCliService(
			{ vault: { adapter: { getBasePath: () => '/mock/vault' } } } as never,
			() => settings,
			async () => {},
			(() => {
				proc = new MockChildProcess();
				return proc as never;
			}) as never
		);

		const promptPromise = service.sendPrompt('Hello', {});
		assert.ok(proc);

		service.abort();
		assert.deepEqual(proc!.signals, ['SIGINT']);

		proc!.exitCode = 0;
		proc!.emit('close', 0, 'SIGINT');
		await promptPromise;

		await new Promise((r) => setTimeout(r, 450));
		assert.deepEqual(proc!.signals, ['SIGINT']);
	});

	test('sendPrompt() stays pending until close and rejects on spawn error', async () => {
		let proc: MockChildProcess | null = null;
		const settings = createSettings({ activeProvider: 'antigravity' });
		const service = new AgyCliService(
			{ vault: { adapter: { getBasePath: () => '/mock/vault' } } } as never,
			() => settings,
			async () => {},
			(() => {
				proc = new MockChildProcess();
				return proc as never;
			}) as never
		);

		let resolved = false;
		let capturedError = '';
		const promise = service.sendPrompt('Test', {
			onError: (msg) => { capturedError = msg; }
		}).then(() => {
			resolved = true;
		});

		await new Promise((r) => setTimeout(r, 20));
		assert.equal(resolved, false);

		proc!.emit('error', new Error('ENOENT'));
		await assert.rejects(promise, /ENOENT/);
		assert.ok(capturedError.includes('ENOENT'));
		assert.equal(service.isRunning(), false);
	});
});

describe('AntigravityChatView - Real DOM Integration', () => {
	let ctx: ObsidianDomTestContext;

	beforeEach(() => {
		ctx = installObsidianDomHarness();
	});

	afterEach(() => {
		ctx.cleanup();
	});

	async function createMountedView(options: {
		settingsOverrides?: Partial<AiChatPluginSettings>;
		spawner?: () => MockChildProcess;
	} = {}) {
		const { AntigravityChatView } = await import('../src/views/AntigravityChatView');
		const settings = createSettings(options.settingsOverrides);
		const mockApp = {
			vault: {
				adapter: { getBasePath: () => '/mock/vault' },
				getAbstractFileByPath: () => null,
				read: async () => ''
			},
			workspace: {
				getActiveViewOfType: () => null,
				getActiveFile: () => null,
				on: () => ({}),
				off: () => {}
			}
		} as never;

		const cliService = new AgyCliService(
			mockApp,
			() => settings,
			async (s) => { Object.assign(settings, s); },
			options.spawner as never
		);

		const mockLeaf = { app: mockApp } as never;
		let settingsOpened = false;
		let modelSelectorOpened = false;

		const view = new AntigravityChatView(
			mockLeaf,
			cliService,
			() => settings,
			async (s) => { Object.assign(settings, s); },
			() => { settingsOpened = true; },
			() => { modelSelectorOpened = true; }
		);

		await view.onOpen();
		return {
			view,
			cliService,
			settings,
			rootEl: view.containerEl.children[1] as HTMLElement,
			getSettingsOpened: () => settingsOpened,
			getModelSelectorOpened: () => modelSelectorOpened
		};
	}

	test('onOpen() renders header, model trigger, textarea, and send button', async () => {
		const { rootEl, view } = await createMountedView();
		try {
			assert.ok(rootEl.classList.contains('agy-chat-root'));
			assert.ok(rootEl.querySelector('.agy-header'));
			assert.ok(rootEl.querySelector('.agy-model-trigger-btn'));
			assert.ok(rootEl.querySelector('.agy-quick-actions'));
			const textarea = rootEl.querySelector('textarea.agy-textarea');
			const sendBtn = rootEl.querySelector('button.agy-submit-btn');
			assert.ok(textarea);
			assert.ok(sendBtn);
		} finally {
			await view.onClose();
		}
	});

	test('blocks sending when no model is selected and disables send button', async () => {
		const settings = createSettings();
		settings.providers.antigravity.selectedModel = '';
		const { rootEl, view } = await createMountedView({ settingsOverrides: settings });
		try {
			const sendBtn = rootEl.querySelector<HTMLButtonElement>('button.agy-submit-btn')!;
			assert.equal(sendBtn.disabled, true);
			assert.ok(sendBtn.classList.contains('is-disabled'));
		} finally {
			await view.onClose();
		}
	});

	test('streams tokens with throttled MarkdownRenderer and finalizes code actions on close', async () => {
		let proc: MockChildProcess | null = null;
		let renderCount = 0;
		ctx.setMarkdownRendererHook(async (md, el) => {
			renderCount += 1;
			const p = el.ownerDocument.createElement('p');
			p.textContent = md;
			el.appendChild(p);
			if (md.includes('```ts')) {
				const pre = el.ownerDocument.createElement('pre');
				const code = el.ownerDocument.createElement('code');
				code.textContent = 'const x = 1;';
				pre.appendChild(code);
				el.appendChild(pre);
			}
		});

		const { rootEl, view } = await createMountedView({
			spawner: () => {
				proc = new MockChildProcess();
				return proc;
			}
		});

		try {
			const textarea = rootEl.querySelector<HTMLTextAreaElement>('textarea.agy-textarea')!;
			const sendBtn = rootEl.querySelector<HTMLButtonElement>('button.agy-submit-btn')!;

			textarea.value = 'Explain TypeScript';
			textarea.dispatchEvent(new ctx.dom.window.Event('input'));
			sendBtn.click();

			assert.ok(proc, 'Expected child process to be spawned');
			assert.ok(sendBtn.classList.contains('is-stopping'));

			// Emit 10 rapid chunks synchronously — should be throttled, not 10 renders
			for (let i = 1; i <= 10; i++) {
				proc!.stdout.emit('data', Buffer.from(`chunk-${i} `));
			}

			// Allow microtasks from initial throttled render
			await new Promise((r) => setTimeout(r, 20));
			assert.ok(renderCount <= 2, `Expected throttled render count <= 2, got ${renderCount}`);

			// Complete with code block
			proc!.stdout.emit('data', Buffer.from('\n```ts\nconst x = 1;\n```'));
			proc!.emit('close', 0, null);

			await new Promise((r) => setTimeout(r, 30));

			const assistantContent = rootEl.querySelector('.agy-assistant-content');
			assert.ok(assistantContent);
			assert.ok(assistantContent!.textContent?.includes('chunk-10'));
			assert.ok(assistantContent!.querySelector('.agy-code-toolbar'), 'Expected code copy toolbar on final render');
			assert.equal(sendBtn.classList.contains('is-stopping'), false);
		} finally {
			await view.onClose();
		}
	});

	test('render sequence guard prevents out-of-order async MarkdownRenderer overwrites', async () => {
		let proc: MockChildProcess | null = null;
		const resolvers: Array<() => void> = [];

		ctx.setMarkdownRendererHook((md, el) => {
			return new Promise<void>((resolve) => {
				resolvers.push(() => {
					const p = el.ownerDocument.createElement('p');
					p.textContent = md;
					el.appendChild(p);
					resolve();
				});
			});
		});

		const { rootEl, view } = await createMountedView({
			spawner: () => {
				proc = new MockChildProcess();
				return proc;
			}
		});

		try {
			const textarea = rootEl.querySelector<HTMLTextAreaElement>('textarea.agy-textarea')!;
			const sendBtn = rootEl.querySelector<HTMLButtonElement>('button.agy-submit-btn')!;

			textarea.value = 'Race test';
			textarea.dispatchEvent(new ctx.dom.window.Event('input'));
			sendBtn.click();

			// First streaming render starts immediately
			proc!.stdout.emit('data', Buffer.from('OLD_PARTIAL'));
			// Finalize immediately while OLD_PARTIAL render is still in-flight
			proc!.stdout.emit('data', Buffer.from(' FINAL_COMPLETE'));
			proc!.emit('close', 0, null);

			assert.equal(resolvers.length, 2);

			// Resolve FINAL_COMPLETE (index 1) FIRST, then OLD_PARTIAL (index 0) SECOND
			resolvers[1]();
			await new Promise((r) => setTimeout(r, 10));
			resolvers[0]();
			await new Promise((r) => setTimeout(r, 10));

			const assistantContent = rootEl.querySelector('.agy-assistant-content');
			assert.ok(assistantContent);
			assert.ok(assistantContent!.textContent?.includes('FINAL_COMPLETE'));
			assert.equal(assistantContent!.querySelectorAll('p').length, 1, 'Stale render must not duplicate or overwrite final content');
		} finally {
			await view.onClose();
		}
	});

	test('clicking Stop while streaming aborts the active CLI process', async () => {
		let proc: MockChildProcess | null = null;
		const { rootEl, view } = await createMountedView({
			spawner: () => {
				proc = new MockChildProcess();
				return proc;
			}
		});

		try {
			const textarea = rootEl.querySelector<HTMLTextAreaElement>('textarea.agy-textarea')!;
			const sendBtn = rootEl.querySelector<HTMLButtonElement>('button.agy-submit-btn')!;

			textarea.value = 'Long task';
			textarea.dispatchEvent(new ctx.dom.window.Event('input'));
			sendBtn.click();

			assert.ok(sendBtn.classList.contains('is-stopping'));
			sendBtn.click();

			assert.deepEqual(proc!.signals, ['SIGINT']);
			proc!.emit('close', null, 'SIGINT');
		} finally {
			await view.onClose();
		}
	});

	test('omits session ID badge and forwards full chat history when switching providers mid-chat', async () => {
		const spawnedArgs: string[][] = [];
		let currentProc: MockChildProcess | null = null;
		const { rootEl, view, settings } = await createMountedView({
			spawner: (_cmd, args) => {
				spawnedArgs.push([...args]);
				currentProc = new MockChildProcess();
				return currentProc;
			}
		});

		try {
			// Header must not render any session ID badge under Path A
			assert.equal(rootEl.querySelector('.agy-session-badge'), null);

			const textarea = rootEl.querySelector<HTMLTextAreaElement>('textarea.agy-textarea')!;
			const sendBtn = rootEl.querySelector<HTMLButtonElement>('button.agy-submit-btn')!;

			// Turn 1 with antigravity
			textarea.value = 'First turn message';
			textarea.dispatchEvent(new ctx.dom.window.Event('input'));
			sendBtn.click();

			currentProc!.stdout.emit('data', Buffer.from('conversation: agy-sess-999\nFirst turn reply'));
			currentProc!.emit('close', 0, null);
			await new Promise((r) => setTimeout(r, 20));

			assert.equal(rootEl.querySelector('.agy-session-badge'), null);
			assert.equal('conversationId' in settings.providers.antigravity, false);

			// Switch provider to copilot mid-conversation
			settings.providers.copilot.enabled = true;
			settings.activeProvider = 'copilot';
			view.updateModelSelectionFromSettings();

			// Turn 2 with copilot should send full Path A history including Turn 1
			textarea.value = 'Second turn follow-up';
			textarea.dispatchEvent(new ctx.dom.window.Event('input'));
			sendBtn.click();

			currentProc!.stdout.emit('data', Buffer.from('Second turn reply'));
			currentProc!.emit('close', 0, null);
			await new Promise((r) => setTimeout(r, 20));

			assert.equal(spawnedArgs.length, 2);
			const secondPromptArg = spawnedArgs[1][1];
			assert.ok(secondPromptArg.includes('First turn message'));
			assert.ok(secondPromptArg.includes('First turn reply'));
			assert.ok(secondPromptArg.includes('Second turn follow-up'));
		} finally {
			await view.onClose();
		}
	});

	test('persists chat history across view close/reopen and clears on restartSession', async () => {
		const { AntigravityChatView } = await import('../src/views/AntigravityChatView');
		let proc: MockChildProcess | null = null;

		const { rootEl, view, settings, cliService } = await createMountedView({
			spawner: () => {
				proc = new MockChildProcess();
				return proc;
			}
		});

		try {
			const textarea = rootEl.querySelector<HTMLTextAreaElement>('textarea.agy-textarea')!;
			const sendBtn = rootEl.querySelector<HTMLButtonElement>('button.agy-submit-btn')!;

			textarea.value = 'Remember this question';
			textarea.dispatchEvent(new ctx.dom.window.Event('input'));
			sendBtn.click();

			proc!.stdout.emit('data', Buffer.from('Remembered answer'));
			proc!.emit('close', 0, null);
			await new Promise((r) => setTimeout(r, 20));

			assert.ok(Array.isArray(settings.chatHistory));
			assert.equal(settings.chatHistory.length, 2);
			assert.equal(settings.chatHistory[0].content, 'Remember this question');
			assert.equal(settings.chatHistory[1].content, 'Remembered answer');
		} finally {
			await view.onClose();
		}

		// Reopen a fresh AntigravityChatView with the same persisted settings
		const mockApp = {
			vault: {
				adapter: { getBasePath: () => '/mock/vault' },
				getAbstractFileByPath: () => null,
				read: async () => ''
			},
			workspace: {
				getActiveViewOfType: () => null,
				getActiveFile: () => null,
				on: () => ({}),
				off: () => {}
			}
		} as never;
		const reopenedView = new AntigravityChatView(
			{ app: mockApp } as never,
			cliService,
			() => settings,
			async (s) => { Object.assign(settings, s); },
			() => {},
			() => {}
		);

		try {
			await reopenedView.onOpen();
			const reopenedRoot = reopenedView.containerEl.children[1] as HTMLElement;
			assert.equal(reopenedRoot.querySelector('.agy-empty-state'), null);
			const renderedMessages = reopenedRoot.querySelectorAll('.agy-message');
			assert.equal(renderedMessages.length, 2);
			assert.ok((reopenedRoot.textContent || '').includes('Remember this question'));
			assert.ok((reopenedRoot.textContent || '').includes('Remembered answer'));

			// Clicking reset session clears both DOM and persisted chatHistory
			reopenedView.restartSession();
			assert.ok(reopenedRoot.querySelector('.agy-empty-state'));
			assert.equal(settings.chatHistory, undefined);
		} finally {
			await reopenedView.onClose();
		}
	});
});

describe('AntigravitySettingTab - Real DOM Integration', () => {
	let ctx: ObsidianDomTestContext;

	beforeEach(() => {
		ctx = installObsidianDomHarness();
	});

	afterEach(() => {
		ctx.cleanup();
	});

	test('display() renders all 5 provider cards, dictation settings, and disclaimer', async () => {
		const { AntigravitySettingTab } = await import('../src/settings');
		const settings = createSettings({ hasAcceptedProcessExecutionDisclaimer: false });
		let saveCount = 0;

		const mockPlugin = {
			settings,
			saveSettings: async () => { saveCount += 1; },
			cliService: {
				refreshAllActiveProviders: async () => {}
			}
		} as never;

		const tab = new AntigravitySettingTab({} as never, mockPlugin);
		tab.display();

		const cards = tab.containerEl.querySelectorAll('details.agy-provider-card');
		assert.equal(cards.length, 5, 'Expected 5 collapsible provider cards');

		const titles = Array.from(tab.containerEl.querySelectorAll('.agy-provider-summary-title')).map((el) => el.textContent);
		assert.deepEqual(titles, [
			'Google Antigravity',
			'GitHub Copilot',
			'Pi Coding Agent',
			'Claude Code',
			'OpenAI Codex'
		]);

		const headings = Array.from(tab.containerEl.querySelectorAll('.setting-item-heading .setting-item-name')).map((el) => el.textContent);
		assert.ok(headings.includes('AI providers'));
		assert.ok(headings.includes('Vault integration and display'));
		assert.ok(headings.includes('Dictation (experimental)'));
		assert.ok(headings.includes('Disclaimer'));

		// Toggle Copilot enabled switch in DOM
		const copilotCard = cards[1];
		const copilotToggle = copilotCard.querySelector<HTMLInputElement>('.agy-provider-card-body input[type="checkbox"]')!;
		assert.equal(copilotToggle.checked, false);
		copilotToggle.checked = true;
		copilotToggle.dispatchEvent(new ctx.dom.window.Event('change'));

		await new Promise((r) => setTimeout(r, 10));
		assert.equal(settings.providers.copilot.enabled, true);
		assert.ok(saveCount >= 1);

		// Toggle Disclaimer permission in DOM
		const allCheckboxes = Array.from(tab.containerEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
		const disclaimerCheckbox = allCheckboxes[allCheckboxes.length - 1];
		assert.equal(disclaimerCheckbox.checked, false);
		disclaimerCheckbox.checked = true;
		disclaimerCheckbox.dispatchEvent(new ctx.dom.window.Event('change'));

		await new Promise((r) => setTimeout(r, 10));
		assert.equal(settings.hasAcceptedProcessExecutionDisclaimer, true);
	});

	test('ProcessExecutionNoticeModal discloses auto-approval flags and respects Cancel vs Acknowledge', async () => {
		const { ProcessExecutionNoticeModal } = await import('../src/modals/ModelSuggestModal');
		let confirmed = 0;
		const modal = new ProcessExecutionNoticeModal({} as never, () => {
			confirmed += 1;
		});
		modal.onOpen();

		const text = modal.contentEl.textContent || '';
		assert.ok(text.includes('--dangerously-skip-permissions'));
		assert.ok(text.includes('--allow-all-tools'));

		const buttons = Array.from(modal.contentEl.querySelectorAll<HTMLButtonElement>('button'));
		const cancelBtn = buttons.find((b) => b.textContent === 'Cancel');
		const ackBtn = buttons.find((b) => b.textContent === 'Acknowledge and proceed');
		assert.ok(cancelBtn);
		assert.ok(ackBtn);

		cancelBtn.click();
		assert.equal(confirmed, 0);

		modal.onOpen();
		const ackBtn2 = Array.from(modal.contentEl.querySelectorAll<HTMLButtonElement>('button'))
			.find((b) => b.textContent === 'Acknowledge and proceed')!;
		ackBtn2.click();
		assert.equal(confirmed, 1);
	});

	test('ExternalFileExecutionModal renders path and invokes onDecision for reveal, open, cancel, and close', async () => {
		const { ExternalFileExecutionModal } = await import('../src/modals/ModelSuggestModal');
		const decisions: string[] = [];

		const modalReveal = new ExternalFileExecutionModal({} as never, 'C:\\Temp\\run.bat', (d) => decisions.push(d));
		modalReveal.onOpen();
		assert.ok((modalReveal.contentEl.textContent || '').includes('C:\\Temp\\run.bat'));
		const revealBtn = Array.from(modalReveal.contentEl.querySelectorAll<HTMLButtonElement>('button'))
			.find((b) => b.textContent === 'Reveal in folder')!;
		revealBtn.click();
		assert.deepEqual(decisions, ['reveal']);

		const modalOpen = new ExternalFileExecutionModal({} as never, '/tmp/run.sh', (d) => decisions.push(d));
		modalOpen.onOpen();
		const openBtn = Array.from(modalOpen.contentEl.querySelectorAll<HTMLButtonElement>('button'))
			.find((b) => b.textContent === 'Open anyway')!;
		openBtn.click();
		assert.deepEqual(decisions, ['reveal', 'open']);

		const modalClose = new ExternalFileExecutionModal({} as never, '/tmp/run.sh', (d) => decisions.push(d));
		modalClose.onOpen();
		modalClose.onClose();
		assert.deepEqual(decisions, ['reveal', 'open', 'cancel']);
	});
});
