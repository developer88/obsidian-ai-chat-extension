import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
	AiChatPluginSettings,
	ChatMessage,
	DEFAULT_SETTINGS,
	cloneDefaultProviderConfigs
} from '../src/types';
import { installObsidianDomHarness, ObsidianDomTestContext } from './helpers/obsidianDomHarness';

function createSettings(overrides: Partial<AiChatPluginSettings> = {}): AiChatPluginSettings {
	return {
		...DEFAULT_SETTINGS,
		providers: cloneDefaultProviderConfigs(),
		hasAcceptedProcessExecutionDisclaimer: true,
		...overrides
	};
}

describe('View Components - DictationController, MessageRenderer, ChatContextMenu', () => {
	let ctx: ObsidianDomTestContext;

	beforeEach(() => {
		ctx = installObsidianDomHarness();
	});

	afterEach(() => {
		ctx.cleanup();
	});

	test('DictationController updates visibility, handles OS dictation toggle, and validates local CLI', async () => {
		const { DictationController } = await import('../src/views/DictationController');

		const inputEl = document.createElement('textarea');
		const micBtnEl = document.createElement('button');
		const notices: string[] = [];
		let settings = createSettings({ enableDictation: false, dictationMode: 'os' });

		let osRunning = false;
		const mockDictationService = {
			triggerOsDictation: async () => {
				osRunning = true;
				return { triggered: true };
			},
			stopOsDictation: async () => {
				osRunning = false;
				return true;
			},
			transcribeBuffer: async () => 'hello',
			abort: () => {}
		};

		const controller = new DictationController({
			getSettings: () => settings,
			getInputEl: () => inputEl,
			getMicBtnEl: () => micBtnEl,
			notify: (msg) => notices.push(msg),
			dictationService: mockDictationService as never
		});

		controller.updateVisibility();
		assert.equal(micBtnEl.classList.contains('agy-hidden'), true);

		settings = createSettings({ enableDictation: true, dictationMode: 'os' });
		controller.updateVisibility();
		assert.equal(micBtnEl.classList.contains('agy-hidden'), false);

		await controller.handleMicClick();
		assert.equal(controller.getState(), 'recording');
		assert.equal(osRunning, true);
		assert.equal(micBtnEl.classList.contains('is-recording'), true);

		await controller.handleMicClick();
		assert.equal(controller.getState(), 'idle');
		assert.equal(osRunning, false);

		settings = createSettings({ enableDictation: true, dictationMode: 'local-cli', sttCliCommand: '' });
		await controller.handleMicClick();
		assert.ok(notices.some(n => n.includes('configure a local STT CLI command')));

		controller.dispose();
		assert.equal(controller.getState(), 'idle');
	});

	test('MessageRenderer renders empty state, user/assistant messages, streaming transitions, and code actions', async () => {
		const { MessageRenderer } = await import('../src/views/MessageRenderer');

		const inserted: string[] = [];
		const notices: string[] = [];
		const container = document.createElement('div');

		const renderer = new MessageRenderer({
			app: {} as never,
			component: {} as never,
			getSourcePath: () => 'notes/test.md',
			insertIntoNote: (text) => inserted.push(text),
			notify: (msg) => notices.push(msg)
		});

		renderer.renderEmptyState(container);
		assert.ok(container.querySelector('.agy-empty-state'));

		container.empty();
		const userMsg: ChatMessage = {
			id: '1',
			role: 'user',
			content: 'Summarize this',
			timestamp: Date.now(),
			attachedNotePath: 'notes/test.md',
			attachedNoteTitle: 'test'
		};
		const userRow = renderer.appendMessageRow(container, userMsg);
		assert.equal(userRow.querySelector('.agy-user-content')?.textContent, 'Summarize this');
		assert.ok(userRow.querySelector('.agy-msg-doc-ref'));

		const assistantMsg: ChatMessage = {
			id: '2',
			role: 'assistant',
			content: '',
			timestamp: Date.now(),
			providerName: 'Claude Code',
			modelLabel: 'Claude Sonnet',
			isStreaming: true
		};
		const assistantRow = renderer.appendMessageRow(container, assistantMsg);
		assert.ok(assistantRow.querySelector('.agy-typing-indicator'));

		renderer.updateAssistantMessageContent(assistantRow, 'Here is **code**:\n```js\nconsole.log(1);\n```', true);
		await new Promise(r => setTimeout(r, 20));

		assert.equal(assistantRow.getAttribute('data-raw-content'), 'Here is **code**:\n```js\nconsole.log(1);\n```');
		assert.equal(assistantRow.querySelector('.agy-streaming-indicator'), null);
		assert.equal(assistantRow.querySelector('.agy-msg-status-badge'), null);
		assert.ok(assistantRow.querySelector('.agy-msg-actions'));
	});

	test('attachChatContextMenu builds file:// link menu and message row menu', async () => {
		const { attachChatContextMenu } = await import('../src/views/ChatContextMenu');

		const container = document.createElement('div');
		const msgRow = document.createElement('div');
		msgRow.className = 'agy-message is-assistant';
		msgRow.setAttribute('data-raw-content', 'Full assistant text');
		const contentDiv = document.createElement('div');
		contentDiv.className = 'agy-assistant-content';
		const link = document.createElement('a');
		link.setAttribute('href', 'file:///vault/notes/target.md');
		link.textContent = 'target.md';
		contentDiv.appendChild(link);
		msgRow.appendChild(contentDiv);
		container.appendChild(msgRow);

		const inserted: string[] = [];
		const notices: string[] = [];

		attachChatContextMenu(container, {
			app: {} as never,
			getActiveFilePath: () => '/vault/notes/active.md',
			getContextPath: () => undefined,
			insertIntoNote: (text) => inserted.push(text),
			notify: (msg) => notices.push(msg)
		});

		const linkEvent = new ctx.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		link.dispatchEvent(linkEvent);
		assert.equal(linkEvent.defaultPrevented, true);

		const rowEvent = new ctx.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		contentDiv.dispatchEvent(rowEvent);
		assert.equal(rowEvent.defaultPrevented, true);
	});
});
