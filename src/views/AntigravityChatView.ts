import {
	ItemView,
	WorkspaceLeaf,
	MarkdownView,
	setIcon,
	Notice,
	FileSystemAdapter
} from 'obsidian';
import {
	AiChatPluginSettings,
	ChatMessage,
	ActiveNoteContext,
	PROVIDER_METADATA
} from '../types';
import { AgyCliService, formatPromptWithHistory, HistoryTurn } from '../services/AgyCliService';
import { ProcessExecutionNoticeModal } from '../modals/ModelSuggestModal';
import { isFileUrl, openFileUrl } from '../utils/FileLinkHelper';
import { DictationController } from './DictationController';
import { MessageRenderer } from './MessageRenderer';
import { attachChatContextMenu } from './ChatContextMenu';

export const ANTIGRAVITY_CHAT_VIEW_TYPE = 'antigravity-chat-view';

export class AntigravityChatView extends ItemView {
	private messages: ChatMessage[] = [];
	private messagesContainerEl!: HTMLElement;
	private inputContainerEl!: HTMLElement;
	private inputEl!: HTMLTextAreaElement;
	private micBtnEl!: HTMLButtonElement;
	private sendBtnEl!: HTMLButtonElement;
	private contextPillEl!: HTMLElement;
	private modelTriggerBtn!: HTMLElement;
	private modelTriggerLabel!: HTMLElement;
	private sessionBadgeEl!: HTMLElement;
	private refreshModelsBtn!: HTMLElement;
	private customProviderBadge!: HTMLElement;
	private isStreaming = false;
	private includeActiveNote = true;
	private includeContext = true;
	private contextSentInSession = false;
	private currentActiveContext: ActiveNoteContext | null = null;

	private dictationController: DictationController;
	private messageRenderer: MessageRenderer;

	constructor(
		leaf: WorkspaceLeaf,
		private cliService: AgyCliService,
		private getSettings: () => AiChatPluginSettings,
		private saveSettings: (settings: AiChatPluginSettings) => Promise<void>,
		private openSettingsTab: () => void,
		private openModelSelector: () => void
	) {
		super(leaf);
		this.dictationController = new DictationController({
			getSettings: () => this.getSettings(),
			getInputEl: () => this.inputEl,
			getMicBtnEl: () => this.micBtnEl,
			notify: (msg, duration) => new Notice(msg, duration)
		});
		this.messageRenderer = new MessageRenderer({
			app: this.app,
			component: this,
			getSourcePath: () => this.currentActiveContext?.path || '',
			insertIntoNote: (text) => this.insertTextIntoActiveNote(text),
			notify: (msg) => new Notice(msg)
		});
	}

	getViewType(): string {
		return ANTIGRAVITY_CHAT_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Sidecar AI';
	}

	getIcon(): string {
		return 'bot';
	}

	async onOpen(): Promise<void> {
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		container.addClass('agy-chat-root');

		this.includeActiveNote = this.getSettings().autoAttachActiveNote;
		this.includeContext = this.getSettings().autoAttachContext ?? true;
		this.contextSentInSession = false;

		// Native view header actions (top bar of the pane)
		this.addAction('rotate-ccw', 'New session', () => {
			void this.restartSession();
		});
		this.addAction('settings', 'Sidecar AI settings', () => {
			this.openSettingsTab();
		});

		this.buildHeader(container);
		this.buildToolbar(container);
		this.buildMessageList(container);
		this.buildQuickActions(container);
		this.buildContextPill(container);
		this.buildInputArea(container);

		this.registerEvent(
			this.app.workspace.on('active-leaf-change', () => {
				this.updateActiveDocumentContext();
			})
		);

		this.registerEvent(
			this.app.workspace.on('file-open', () => {
				this.updateActiveDocumentContext();
			})
		);

		this.updateActiveDocumentContext();
		this.updateModelSelectionFromSettings();
	}

	private buildHeader(parent: HTMLElement): void {
		const header = parent.createDiv({ cls: 'agy-header' });

		const titleGroup = header.createDiv({ cls: 'agy-title-group' });
		const titleIcon = titleGroup.createSpan({ cls: 'agy-title-icon' });
		setIcon(titleIcon, 'bot');
		titleGroup.createSpan({ text: 'Sidecar AI', cls: 'agy-title-text' });

		const convId = this.cliService.getConversationId();
		this.sessionBadgeEl = titleGroup.createSpan({
			cls: 'agy-session-badge',
			text: convId ? `ID: ${convId.slice(0, 6)}` : ''
		});
		if (!convId) {
			this.sessionBadgeEl.setCssStyles({ display: 'none' });
		}

		const actionsGroup = header.createDiv({ cls: 'agy-header-actions' });

		// New Session Icon Button
		const newSessionBtn = actionsGroup.createDiv({
			cls: 'clickable-icon agy-icon-btn',
			attr: { 'aria-label': 'New session' }
		});
		setIcon(newSessionBtn, 'rotate-ccw');
		newSessionBtn.addEventListener('click', () => { void this.restartSession(); });

		// Settings Icon Button
		const settingsBtn = actionsGroup.createDiv({
			cls: 'clickable-icon agy-icon-btn',
			attr: { 'aria-label': 'Settings' }
		});
		setIcon(settingsBtn, 'settings');
		settingsBtn.addEventListener('click', () => this.openSettingsTab());
	}

	private buildToolbar(parent: HTMLElement): void {
		const toolbar = parent.createDiv({ cls: 'agy-toolbar' });

		const modelGroup = toolbar.createDiv({ cls: 'agy-toolbar-group is-model-group' });

		this.modelTriggerBtn = modelGroup.createEl('button', {
			cls: 'agy-model-trigger-btn',
			attr: {
				'type': 'button',
				'aria-label': 'Select AI model and reasoning effort'
			}
		});

		const iconSpan = this.modelTriggerBtn.createSpan({ cls: 'agy-model-trigger-icon' });
		setIcon(iconSpan, 'sliders-horizontal');

		this.modelTriggerLabel = this.modelTriggerBtn.createSpan({
			cls: 'agy-model-trigger-label',
			text: 'Select model...'
		});

		const chevronSpan = this.modelTriggerBtn.createSpan({ cls: 'agy-model-trigger-chevron' });
		setIcon(chevronSpan, 'chevron-down');

		this.modelTriggerBtn.addEventListener('click', () => {
			void (async () => {
				const anyActive = Object.values(this.getSettings().providers || {}).some(p => p.enabled);
				if (!anyActive) {
					this.openSettingsTab();
					return;
				}

				if (this.cliService.areAnyActiveCachesExpired(5 * 60 * 1000)) {
					this.modelTriggerBtn.addClass('is-loading');
					this.refreshModelsBtn.addClass('is-spinning');
					try {
						await this.cliService.refreshAllActiveProviders();
					} finally {
						this.modelTriggerBtn.removeClass('is-loading');
						this.refreshModelsBtn.removeClass('is-spinning');
						this.updateModelSelectionFromSettings();
					}
				}
				this.openModelSelector();
			})();
		});

		// Refresh models button
		this.refreshModelsBtn = modelGroup.createDiv({
			cls: 'clickable-icon agy-refresh-btn',
			attr: { 'aria-label': 'Refresh models from CLI' }
		});
		setIcon(this.refreshModelsBtn, 'refresh-cw');
		this.refreshModelsBtn.addEventListener('click', () => { void this.refreshAvailableModels(true); });

		// Custom Provider Badge (shown instead of model dropdown when custom provider is active)
		this.customProviderBadge = modelGroup.createDiv({
			cls: 'agy-custom-provider-badge',
			text: 'Custom CLI'
		});
		this.customProviderBadge.setCssStyles({ display: 'none' });
	}

	public hasSelectedModel(): boolean {
		const settings = this.getSettings();
		const provId = settings.activeProvider || 'antigravity';
		const provConfig = settings.providers?.[provId];
		if (!provConfig || !provConfig.enabled) {
			return false;
		}
		if (provId === 'custom') {
			return Boolean((provConfig.cliCommand && provConfig.cliCommand.trim().length > 0) || (provConfig.selectedModel && provConfig.selectedModel.trim().length > 0));
		}
		return Boolean(provConfig.selectedModel && provConfig.selectedModel.trim().length > 0);
	}

	private promptSelectModelOrOpenSettings(): void {
		const anyActive = Object.values(this.getSettings().providers || {}).some(p => p.enabled);
		if (!anyActive) {
			new Notice('No AI provider is enabled. Please enable a provider in settings.');
			this.openSettingsTab();
		} else {
			new Notice('Please select an active AI model before sending messages.');
			this.openModelSelector();
		}
	}

	public updateModelSelectionFromSettings(): void {
		const settings = this.getSettings();
		const provId = settings.activeProvider || 'antigravity';
		const provConfig = settings.providers?.[provId];

		if (provId === 'custom') {
			if (this.modelTriggerBtn) this.modelTriggerBtn.setCssStyles({ display: 'none' });
			if (this.refreshModelsBtn) this.refreshModelsBtn.setCssStyles({ display: 'none' });
			if (this.customProviderBadge) {
				const cmd = provConfig?.cliCommand || 'super-ai';
				this.customProviderBadge.setText(`Custom CLI (${cmd})`);
				this.customProviderBadge.setCssStyles({ display: 'inline-flex' });
			}
			return;
		}

		if (this.customProviderBadge) {
			this.customProviderBadge.setCssStyles({ display: 'none' });
		}
		if (this.modelTriggerBtn) {
			this.modelTriggerBtn.setCssStyles({ display: '' });
		}
		if (this.refreshModelsBtn) {
			this.refreshModelsBtn.setCssStyles({ display: '' });
		}

		const anyEnabled = Object.values(settings.providers || {}).some(p => p.enabled);
		if (!anyEnabled) {
			if (this.modelTriggerLabel) {
				this.modelTriggerLabel.setText('No provider enabled (click to configure)');
			}
			this.setSendButtonState(this.isStreaming);
			return;
		}

		const provName = PROVIDER_METADATA[provId]?.name || providerFallbackName(provId);
		if (!provConfig?.enabled) {
			if (this.modelTriggerLabel) {
				this.modelTriggerLabel.setText('Active provider disabled (click to select model)');
			}
			this.setSendButtonState(this.isStreaming);
			return;
		}

		const currentModelId = provConfig.selectedModel?.trim() || '';
		if (!currentModelId) {
			if (this.modelTriggerLabel) {
				this.modelTriggerLabel.setText(`${provName} - No model selected (click to select)`);
			}
			this.setSendButtonState(this.isStreaming);
			return;
		}

		const models = provConfig.cachedModels || [];
		const modelDef = models.find(m => m.id === currentModelId || currentModelId.startsWith(m.id));
		const label = modelDef ? modelDef.label : currentModelId;

		let effortStr = '';
		if (modelDef && modelDef.efforts && modelDef.efforts.length > 1) {
			const effort = provConfig.modelEfforts?.[modelDef.id] || modelDef.defaultEffort || 'Medium';
			effortStr = ` (${effort})`;
		}

		if (this.modelTriggerLabel) {
			this.modelTriggerLabel.setText(`${provName} - ${label}${effortStr}`);
		}
		this.setSendButtonState(this.isStreaming);
	}

	private async refreshAvailableModels(showNotice = true): Promise<void> {
		this.refreshModelsBtn.addClass('is-spinning');
		this.modelTriggerBtn.addClass('is-loading');
		try {
			await this.cliService.refreshAllActiveProviders(this.getSettings().activeProvider);
			this.updateModelSelectionFromSettings();
			if (showNotice) {
				new Notice('Refreshed models for active providers.');
			}
		} catch (err: unknown) {
			if (showNotice) {
				const msg = err instanceof Error ? err.message : 'CLI error';
				new Notice(`Could not refresh models: ${msg}`);
			}
		} finally {
			this.refreshModelsBtn.removeClass('is-spinning');
			this.modelTriggerBtn.removeClass('is-loading');
		}
	}

	private buildMessageList(parent: HTMLElement): void {
		this.messagesContainerEl = parent.createDiv({ cls: 'agy-messages-container' });
		attachChatContextMenu(this.messagesContainerEl, {
			app: this.app,
			getActiveFilePath: () => this.currentActiveContext?.fullPath,
			getContextPath: () => this.resolveContextTarget()?.fullPath,
			insertIntoNote: (text) => this.insertTextIntoActiveNote(text),
			notify: (msg) => new Notice(msg)
		});
		this.setupFileLinkClickHandler();
		this.messageRenderer.renderEmptyState(this.messagesContainerEl);
	}

	private setupFileLinkClickHandler(): void {
		const handleLinkEvent = (e: MouseEvent) => {
			const target = e.target as HTMLElement | null;
			const linkEl = target?.closest('a') as HTMLAnchorElement | null;
			if (!linkEl) return;

			const href = linkEl.getAttribute('href');
			if (!href || !isFileUrl(href)) return;

			e.preventDefault();
			e.stopPropagation();

			const openInNewLeaf = e.ctrlKey || e.metaKey || e.button === 1;
			void openFileUrl(this.app, href, {
				activeFilePath: this.currentActiveContext?.fullPath,
				contextPath: this.resolveContextTarget()?.fullPath,
				openInNewLeaf,
				notify: (msg) => new Notice(msg)
			});
		};

		this.messagesContainerEl.addEventListener('click', handleLinkEvent);
		this.messagesContainerEl.addEventListener('auxclick', (e: MouseEvent) => {
			if (e.button === 1) {
				handleLinkEvent(e);
			}
		});
	}

	private buildQuickActions(parent: HTMLElement): void {
		const quickActionsBar = parent.createDiv({ cls: 'agy-quick-actions' });

		const actions = [
			{ label: 'Summarize', prompt: 'Please summarize this note cleanly with key bullet points.' },
			{ label: 'Polish writing', prompt: 'Please review and polish this text for clarity, grammar, and flow while keeping my original voice.' },
			{ label: 'Extract tasks', prompt: 'Extract all action items, decisions, and todos from this note formatted as an Obsidian markdown task list.' },
			{ label: 'Explain concepts', prompt: 'Explain the core ideas and concepts discussed in this note clearly and concisely.' }
		];

		for (const action of actions) {
			const chip = quickActionsBar.createEl('button', {
				cls: 'agy-chip-btn',
				text: action.label,
				attr: { 'type': 'button' }
			});
			chip.addEventListener('click', () => {
				if (this.isStreaming) {
					new Notice('Sidecar AI is currently generating a response. Click the stop button (■) if you want to cancel.');
					return;
				}
				if (!this.hasSelectedModel()) {
					this.promptSelectModelOrOpenSettings();
					return;
				}
				this.inputEl.value = action.prompt;
				void this.handleSend();
			});
		}
	}

	private buildContextPill(parent: HTMLElement): void {
		this.contextPillEl = parent.createDiv({ cls: 'agy-context-container' });
		this.renderContextPill();
	}

	public resolveContextTarget(): { title: string; path: string; fullPath: string; scope: 'file' | 'folder' } | null {
		const settings = this.getSettings();
		if (!settings.enableContextAttachment) {
			return null;
		}
		const scope = settings.contextScope || 'file';
		let targetPath = (settings.contextPath || '').trim();

		if (scope === 'folder') {
			if (!targetPath) {
				const activeFile = this.app.workspace.getActiveFile();
				targetPath = activeFile?.parent?.path || '';
			}
			const adapter = this.app.vault.adapter;
			let fullPath = targetPath;
			if (adapter instanceof FileSystemAdapter) {
				fullPath = adapter.getFullPath(targetPath);
			}
			const folderName = targetPath ? (targetPath.split('/').pop() || targetPath) : 'Vault root';
			return {
				title: folderName,
				path: targetPath,
				fullPath,
				scope: 'folder'
			};
		} else {
			if (!targetPath) {
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile) {
					targetPath = activeFile.path;
				} else {
					return null;
				}
			}
			const adapter = this.app.vault.adapter;
			let fullPath = targetPath;
			if (adapter instanceof FileSystemAdapter) {
				fullPath = adapter.getFullPath(targetPath);
			}
			const fileName = targetPath.split('/').pop()?.replace(/\.md$/, '') || targetPath;
			return {
				title: fileName,
				path: targetPath,
				fullPath,
				scope: 'file'
			};
		}
	}

	private renderContextPill(): void {
		this.contextPillEl.empty();

		if (!this.includeActiveNote || !this.currentActiveContext) {
			const detachedPill = this.contextPillEl.createDiv({ cls: 'agy-context-badge is-detached' });
			const icon = detachedPill.createSpan({ cls: 'agy-badge-icon' });
			setIcon(icon, 'file-text');
			detachedPill.createSpan({ text: 'Note detached (click to link active note)' });
			detachedPill.addEventListener('click', () => {
				this.includeActiveNote = true;
				this.updateActiveDocumentContext();
			});
		} else {
			const badge = this.contextPillEl.createDiv({ cls: 'agy-context-badge' });
			const fileIcon = badge.createSpan({ cls: 'agy-badge-icon' });
			setIcon(fileIcon, 'file-text');

			const title = this.currentActiveContext.title;
			const selectionText = this.currentActiveContext.selection
				? `${title} (selection)`
				: title;

			badge.createSpan({ cls: 'agy-badge-title', text: selectionText });

			const dismissBtn = badge.createSpan({
				cls: 'agy-badge-dismiss',
				attr: { 'aria-label': 'Detach active note' }
			});
			setIcon(dismissBtn, 'x');
			dismissBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.includeActiveNote = false;
				this.renderContextPill();
			});
		}

		const settings = this.getSettings();
		if (settings.enableContextAttachment) {
			const contextTarget = this.resolveContextTarget();
			if (this.contextSentInSession) {
				const sentBadge = this.contextPillEl.createDiv({ cls: 'agy-context-badge is-context is-sent' });
				const icon = sentBadge.createSpan({ cls: 'agy-badge-icon' });
				setIcon(icon, 'check');
				const title = contextTarget ? contextTarget.title : 'Context';
				sentBadge.createSpan({ text: `Context sent (${title})`, cls: 'agy-badge-title' });
			} else if (!this.includeContext || !contextTarget) {
				const detachedBadge = this.contextPillEl.createDiv({ cls: 'agy-context-badge is-context is-detached' });
				const icon = detachedBadge.createSpan({ cls: 'agy-badge-icon' });
				setIcon(icon, settings.contextScope === 'folder' ? 'folder' : 'book-open');
				detachedBadge.createSpan({ text: 'Context detached (click to link)' });
				detachedBadge.addEventListener('click', () => {
					this.includeContext = true;
					this.renderContextPill();
				});
			} else {
				const badge = this.contextPillEl.createDiv({ cls: 'agy-context-badge is-context' });
				const icon = badge.createSpan({ cls: 'agy-badge-icon' });
				setIcon(icon, contextTarget.scope === 'folder' ? 'folder' : 'book-open');
				badge.createSpan({
					cls: 'agy-badge-title',
					text: `Context: ${contextTarget.title} (${contextTarget.scope})`
				});
				const dismissBtn = badge.createSpan({
					cls: 'agy-badge-dismiss',
					attr: { 'aria-label': 'Detach context' }
				});
				setIcon(dismissBtn, 'x');
				dismissBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					this.includeContext = false;
					this.renderContextPill();
				});
			}
		}
	}

	private buildInputArea(parent: HTMLElement): void {
		const inputSection = parent.createDiv({ cls: 'agy-input-section' });
		this.inputContainerEl = inputSection.createDiv({ cls: 'agy-input-container' });

		this.inputEl = this.inputContainerEl.createEl('textarea', {
			cls: 'agy-textarea',
			attr: {
				placeholder: 'Ask Sidecar AI... (Enter to send, Shift+Enter for newline)',
				rows: '1'
			}
		});

		this.inputEl.addEventListener('input', () => {
			this.inputEl.setCssStyles({ height: 'auto' });
			this.inputEl.setCssStyles({ height: `${Math.min(this.inputEl.scrollHeight, 180)}px` });
		});

		this.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				if (this.isStreaming) {
					new Notice('Sidecar AI is still generating a response. Click the stop button (■) if you want to cancel.');
					return;
				}
				if (!this.hasSelectedModel()) {
					this.promptSelectModelOrOpenSettings();
					return;
				}
				void this.handleSend();
			}
		});

		this.micBtnEl = this.inputContainerEl.createEl('button', {
			cls: 'agy-mic-btn',
			attr: {
				'aria-label': 'Dictate prompt',
				'type': 'button'
			}
		});
		setIcon(this.micBtnEl, 'mic');
		this.micBtnEl.addEventListener('click', () => {
			void this.dictationController.handleMicClick();
		});
		this.updateDictationVisibility();

		this.sendBtnEl = this.inputContainerEl.createEl('button', {
			cls: 'agy-submit-btn',
			attr: {
				'aria-label': 'Send prompt',
				'type': 'button'
			}
		});
		setIcon(this.sendBtnEl, 'arrow-up');

		this.sendBtnEl.addEventListener('click', () => {
			if (this.isStreaming) {
				this.cliService.abort();
				this.isStreaming = false;
				this.setSendButtonState(false);
			} else {
				void this.handleSend();
			}
		});
	}

	public updateActiveDocumentContext(): void {
		const activeFile = this.app.workspace.getActiveFile();
		if (!activeFile) {
			this.currentActiveContext = null;
			this.renderContextPill();
			return;
		}

		const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		let selection = '';

		if (activeView && activeView.editor) {
			selection = activeView.editor.getSelection().trim();
		}

		let fullPath = activeFile.path;
		const adapter = this.app.vault.adapter;
		if (adapter instanceof FileSystemAdapter) {
			fullPath = adapter.getFullPath(activeFile.path);
		}

		this.currentActiveContext = {
			path: activeFile.path,
			fullPath,
			title: activeFile.basename,
			selection: selection.length > 0 ? selection : undefined
		};

		this.includeActiveNote = this.getSettings().autoAttachActiveNote;
		this.renderContextPill();
	}

	public restartSession(): void {
		this.messageRenderer.clearPendingStreamRender();
		this.cliService.resetSession();
		this.isStreaming = false;
		this.setSendButtonState(false);
		this.contextSentInSession = false;
		this.includeContext = this.getSettings().autoAttachContext ?? true;
		this.updateSessionBadge('');
		this.clearMessages();
		this.renderContextPill();
		new Notice('Session reset.');
	}

	private updateSessionBadge(text: string): void {
		if (this.sessionBadgeEl) {
			if (text) {
				this.sessionBadgeEl.setText(text);
				this.sessionBadgeEl.setCssStyles({ display: 'inline-block' });
			} else {
				this.sessionBadgeEl.setText('');
				this.sessionBadgeEl.setCssStyles({ display: 'none' });
			}
		}
	}

	public clearMessages(): void {
		this.messages = [];
		this.contextSentInSession = false;
		this.includeContext = this.getSettings().autoAttachContext ?? true;
		this.messageRenderer.renderEmptyState(this.messagesContainerEl);
		this.renderContextPill();
	}

	private async handleSend(): Promise<void> {
		if (this.isStreaming) {
			return;
		}

		if (!this.hasSelectedModel()) {
			this.promptSelectModelOrOpenSettings();
			return;
		}

		const userText = this.inputEl.value.trim();
		if (!userText) return;

		const settings = this.getSettings();
		if (!settings.hasAcceptedProcessExecutionDisclaimer) {
			new ProcessExecutionNoticeModal(this.app, () => {
				void (async () => {
					settings.hasAcceptedProcessExecutionDisclaimer = true;
					await this.saveSettings(settings);
					await this.executePromptSend(userText);
				})();
			}).open();
			return;
		}

		await this.executePromptSend(userText);
	}

	private async executePromptSend(userText: string): Promise<void> {
		const settings = this.getSettings();
		const provId = settings.activeProvider || 'antigravity';
		const provConfig = settings.providers?.[provId];
		if (!provConfig || !provConfig.enabled) {
			this.promptSelectModelOrOpenSettings();
			return;
		}

		const models = provConfig.cachedModels || [];
		const currentModelId = provConfig.selectedModel?.trim() || (provId === 'custom' ? (provConfig.cliCommand || '') : '');
		if (!currentModelId && provId !== 'custom') {
			this.promptSelectModelOrOpenSettings();
			return;
		}

		let noteContextPrefix = '';
		let attachedNotePath: string | undefined;
		let attachedNoteTitle: string | undefined;
		let attachedSelection: string | undefined;

		if (this.includeActiveNote && this.currentActiveContext) {
			const targetFilePath = this.currentActiveContext.fullPath || this.currentActiveContext.path;
			attachedNotePath = this.currentActiveContext.path;
			attachedNoteTitle = this.currentActiveContext.title;
			attachedSelection = this.currentActiveContext.selection;

			if (attachedSelection) {
				noteContextPrefix = `Regarding the selected text in file "${targetFilePath}":\n"""\n${attachedSelection}\n"""\n\n`;
			} else {
				noteContextPrefix = `The context: "${targetFilePath}":\n\n`;
			}
		}

		let additionalContextPrefix = '';
		let attachedContextPath: string | undefined;
		let attachedContextTitle: string | undefined;
		let attachedContextScope: 'file' | 'folder' | undefined;

		if (settings.enableContextAttachment && this.includeContext && !this.contextSentInSession) {
			const contextTarget = this.resolveContextTarget();
			if (contextTarget) {
				const targetContextPath = contextTarget.fullPath || contextTarget.path;
				additionalContextPrefix = `Here is the context: "${targetContextPath}":\n\n`;
				attachedContextPath = contextTarget.path;
				attachedContextTitle = contextTarget.title;
				attachedContextScope = contextTarget.scope;
				this.contextSentInSession = true;
				this.renderContextPill();
			}
		}

		const rawCurrentPrompt = `${additionalContextPrefix}${noteContextPrefix}${userText}`;

		const historyTurns: HistoryTurn[] = this.messages
			.filter(m => (m.role === 'user' || m.role === 'assistant') && !m.isStreaming && m.content && m.content.trim().length > 0)
			.map(m => ({
				role: m.role as 'user' | 'assistant',
				content: m.content,
				attachedNotePath: m.attachedNotePath,
				attachedSelection: m.attachedSelection,
				attachedContextPath: m.attachedContextPath,
				attachedContextScope: m.attachedContextScope
			}));

		const fullPromptForCli = formatPromptWithHistory(rawCurrentPrompt, historyTurns);

		// Clear input
		this.inputEl.value = '';
		this.inputEl.setCssStyles({ height: 'auto' });

		// Add user message
		const userMsg: ChatMessage = {
			id: String(Date.now()),
			role: 'user',
			content: userText,
			timestamp: Date.now(),
			attachedNotePath,
			attachedNoteTitle,
			attachedSelection,
			attachedContextPath,
			attachedContextTitle,
			attachedContextScope
		};
		this.appendMessage(userMsg);

		// Provider and model info for this response
		const provName = PROVIDER_METADATA[provId]?.name || providerFallbackName(provId);

		const modelDef = models.find(m => m.id === currentModelId || currentModelId.startsWith(m.id));
		const currentModelLabel = provId === 'custom' ? (provConfig?.cliCommand || 'Custom CLI') : (modelDef ? modelDef.label : currentModelId);
		const currentEffort = (provId !== 'custom' && modelDef && modelDef.efforts && modelDef.efforts.length > 1)
			? (provConfig?.modelEfforts?.[currentModelId] || modelDef.defaultEffort || 'Medium')
			: undefined;

		// Prepare assistant streaming message
		const assistantMsg: ChatMessage = {
			id: String(Date.now() + 1),
			role: 'assistant',
			content: '',
			timestamp: Date.now(),
			providerId: provId,
			providerName: provName,
			modelLabel: currentModelLabel,
			effort: currentEffort,
			isStreaming: true
		};
		const assistantMsgEl = this.appendMessage(assistantMsg);

		this.isStreaming = true;
		this.setSendButtonState(true);

		const attachedFiles: string[] = [];
		if (this.includeActiveNote && this.currentActiveContext?.fullPath) {
			attachedFiles.push(this.currentActiveContext.fullPath);
		}
		if (settings.enableContextAttachment && this.includeContext) {
			const contextTarget = this.resolveContextTarget();
			if (contextTarget?.fullPath && contextTarget.scope === 'file' && !attachedFiles.includes(contextTarget.fullPath)) {
				attachedFiles.push(contextTarget.fullPath);
			}
		}

		let accumulatedResponse = '';

		try {
			await this.cliService.sendPrompt(fullPromptForCli, {
				onToken: (chunk: string) => {
					accumulatedResponse += chunk;
					assistantMsg.content = accumulatedResponse;
					this.messageRenderer.updateAssistantMessageContent(assistantMsgEl, accumulatedResponse);
					this.scrollToBottom();
				},
				onConversationId: (id: string) => {
					this.updateSessionBadge(`ID: ${id.slice(0, 6)}`);
				},
				onComplete: (fullText: string, convId?: string) => {
					this.isStreaming = false;
					assistantMsg.isStreaming = false;
					assistantMsg.content = fullText || accumulatedResponse;
					this.messageRenderer.updateAssistantMessageContent(assistantMsgEl, assistantMsg.content, true);
					this.setSendButtonState(false);
					if (convId) {
						this.updateSessionBadge(`ID: ${convId.slice(0, 6)}`);
					}
					this.scrollToBottom();
				},
				onError: (errorMsg: string) => {
					this.isStreaming = false;
					assistantMsg.isStreaming = false;
					assistantMsg.role = 'error';
					const cleanError = errorMsg.replace(/^Error:\s*/i, '');
					assistantMsg.content = `⚠️ **Error**: ${cleanError}`;
					this.messageRenderer.updateAssistantMessageContent(assistantMsgEl, assistantMsg.content, true);
					this.setSendButtonState(false);
					this.scrollToBottom();
				}
			}, { attachedFiles });
		} catch {
			// Error state is already handled via the onError callback.
		}
	}

	private setSendButtonState(streaming: boolean): void {
		if (!this.sendBtnEl) return;

		if (streaming) {
			this.sendBtnEl.addClass('is-stopping');
			this.sendBtnEl.removeClass('is-disabled');
			this.sendBtnEl.removeAttribute('disabled');
			this.sendBtnEl.setAttribute('aria-label', 'Stop generation');
			setIcon(this.sendBtnEl, 'square');
			if (this.inputContainerEl) {
				this.inputContainerEl.addClass('is-generating');
			}
			if (this.inputEl) {
				this.inputEl.setAttribute('placeholder', 'Sidecar AI is generating a response... (Click ■ to stop)');
			}
		} else {
			this.sendBtnEl.removeClass('is-stopping');
			const canSend = this.hasSelectedModel();
			if (!canSend) {
				this.sendBtnEl.addClass('is-disabled');
				this.sendBtnEl.setAttribute('disabled', 'true');
				this.sendBtnEl.setAttribute('aria-label', 'Please select an AI model before sending');
			} else {
				this.sendBtnEl.removeClass('is-disabled');
				this.sendBtnEl.removeAttribute('disabled');
				this.sendBtnEl.setAttribute('aria-label', 'Send prompt');
			}
			setIcon(this.sendBtnEl, 'arrow-up');
			if (this.inputContainerEl) {
				this.inputContainerEl.removeClass('is-generating');
			}
			if (this.inputEl) {
				if (!canSend) {
					this.inputEl.setAttribute('placeholder', 'Please select an AI model first... (Click header dropdown)');
				} else {
					this.inputEl.setAttribute('placeholder', 'Ask Sidecar AI... (Enter to send, Shift+Enter for newline)');
				}
			}
		}
	}

	private appendMessage(msg: ChatMessage): HTMLElement {
		if (this.messages.length === 0) {
			this.messagesContainerEl.empty();
		}
		this.messages.push(msg);

		const msgRow = this.messageRenderer.appendMessageRow(this.messagesContainerEl, msg);
		this.scrollToBottom();
		return msgRow;
	}

	public insertTextIntoActiveNote(textToInsert: string): void {
		const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!activeView || !activeView.editor) {
			new Notice('No active note editor found.');
			return;
		}

		const editor = activeView.editor;
		const cursor = editor.getCursor();
		editor.replaceRange(`\n${textToInsert}\n`, cursor);
		new Notice('Inserted into note');
	}

	private scrollToBottom(): void {
		if (this.getSettings().autoScrollChat && this.messagesContainerEl) {
			this.messagesContainerEl.scrollTop = this.messagesContainerEl.scrollHeight;
		}
	}

	public updateDictationVisibility(): void {
		this.dictationController.updateVisibility();
	}

	async onClose(): Promise<void> {
		this.messageRenderer.clearPendingStreamRender();
		this.dictationController.dispose();
		this.cliService.abort();
	}
}

function providerFallbackName(provId: string): string {
	switch (provId) {
		case 'copilot': return 'GitHub Copilot';
		case 'pi': return 'Pi Coding Agent';
		case 'claude': return 'Claude Code';
		case 'codex': return 'OpenAI Codex';
		case 'custom': return 'Custom CLI';
		default: return 'Google Antigravity';
	}
}
