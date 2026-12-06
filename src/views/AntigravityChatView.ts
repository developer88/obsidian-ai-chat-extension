import {
	ItemView,
	WorkspaceLeaf,
	MarkdownRenderer,
	MarkdownView,
	setIcon,
	Notice,
	FileSystemAdapter,
	Menu
} from 'obsidian';
import {
	AiChatPluginSettings,
	ChatMessage,
	ActiveNoteContext,
	PROVIDER_METADATA
} from '../types';
import { AgyCliService, formatPromptWithHistory, HistoryTurn } from '../services/AgyCliService';
import {
	DictationService,
	insertTextAtCursor,
	isDictationEnabled,
	resolveDictationMode
} from '../services/DictationService';
import { ProcessExecutionNoticeModal, ExternalFileExecutionModal } from '../modals/ModelSuggestModal';
import {
	isFileUrl,
	parseFileUrl,
	linkifyFileUrls,
	openFileUrl,
	revealFileInFolder,
	decorateFileLinks,
	ExternalFileExecutionDecision
} from '../utils/FileLinkHelper';

export const ANTIGRAVITY_CHAT_VIEW_TYPE = 'antigravity-chat-view';

export class AntigravityChatView extends ItemView {
	private messages: ChatMessage[] = [];
	private messagesContainerEl!: HTMLElement;
	private inputContainerEl!: HTMLElement;
	private inputEl!: HTMLTextAreaElement;
	private micBtnEl!: HTMLButtonElement;
	private sendBtnEl!: HTMLButtonElement;
	private dictationService = new DictationService();
	private dictationState: 'idle' | 'recording' | 'transcribing' = 'idle';
	private mediaRecorder: MediaRecorder | null = null;
	private mediaStream: MediaStream | null = null;
	private recordedChunks: Blob[] = [];
	private contextPillEl!: HTMLElement;
	private modelTriggerBtn!: HTMLElement;
	private modelTriggerLabel!: HTMLElement;
	private sessionBadgeEl!: HTMLElement;
	private refreshModelsBtn!: HTMLElement;
	private customProviderBadge!: HTMLElement;
	private static readonly STREAM_RENDER_THROTTLE_MS = 80;
	private renderSeqMap = new WeakMap<HTMLElement, number>();
	private streamRenderTimer: number | null = null;
	private pendingStreamRender: { msgRow: HTMLElement; content: string } | null = null;
	private lastStreamRenderTime = 0;
	private isStreaming = false;
	private includeActiveNote = true;
	private includeContext = true;
	private contextSentInSession = false;
	private currentActiveContext: ActiveNoteContext | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private cliService: AgyCliService,
		private getSettings: () => AiChatPluginSettings,
		private saveSettings: (settings: AiChatPluginSettings) => Promise<void>,
		private openSettingsTab: () => void,
		private openModelSelector: () => void
	) {
		super(leaf);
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

		const provName = PROVIDER_METADATA[provId]?.name || provId;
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
		this.setupMessagesContextMenu();
		this.setupFileLinkClickHandler();
		this.renderEmptyState();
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
				notify: (msg) => new Notice(msg),
				confirmExternalExecution: (targetPath) => this.confirmExternalFileExecution(targetPath)
			});
		};

		this.messagesContainerEl.addEventListener('click', handleLinkEvent);
		this.messagesContainerEl.addEventListener('auxclick', (e: MouseEvent) => {
			if (e.button === 1) {
				handleLinkEvent(e);
			}
		});
	}

	private renderEmptyState(): void {
		this.messagesContainerEl.empty();
		const emptyDiv = this.messagesContainerEl.createDiv({ cls: 'agy-empty-state' });

		const icon = emptyDiv.createDiv({ cls: 'agy-empty-icon' });
		setIcon(icon, 'messages-square');

		emptyDiv.createDiv({
			cls: 'agy-empty-title',
			text: 'No messages yet'
		});

		emptyDiv.createDiv({
			cls: 'agy-empty-desc',
			text: 'Type a message below or pick a quick action to start chatting with your local AI CLI.'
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
			void this.handleMicClick();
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
		this.clearPendingStreamRender();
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
		this.renderEmptyState();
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
		const provName = PROVIDER_METADATA[provId]?.name || (provId === 'copilot' ? 'GitHub Copilot' : (provId === 'pi' ? 'Pi Coding Agent' : (provId === 'claude' ? 'Claude Code' : (provId === 'codex' ? 'OpenAI Codex' : (provId === 'custom' ? 'Custom CLI' : 'Google Antigravity')))));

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
					this.updateAssistantMessageContent(assistantMsgEl, accumulatedResponse);
					this.scrollToBottom();
				},
				onConversationId: (id: string) => {
					this.updateSessionBadge(`ID: ${id.slice(0, 6)}`);
				},
				onComplete: (fullText: string, convId?: string) => {
					this.isStreaming = false;
					assistantMsg.isStreaming = false;
					assistantMsg.content = fullText || accumulatedResponse;
					this.updateAssistantMessageContent(assistantMsgEl, assistantMsg.content, true);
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
					this.updateAssistantMessageContent(assistantMsgEl, assistantMsg.content, true);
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

		const msgRow = this.messagesContainerEl.createDiv({
			cls: `agy-message is-${msg.role}`
		});

		// Header for user message
		if (msg.role === 'user') {
			const metaRow = msgRow.createDiv({ cls: 'agy-msg-meta' });
			metaRow.createSpan({ text: 'You', cls: 'agy-msg-author' });

			if (msg.attachedNotePath) {
				const displayTitle = msg.attachedNoteTitle || msg.attachedNotePath.split('/').pop()?.replace(/\.md$/, '') || msg.attachedNotePath;
				const fullTooltip = msg.attachedSelection
					? `${msg.attachedNotePath} (selection)`
					: msg.attachedNotePath;

				const contextBadge = metaRow.createSpan({
					cls: 'agy-msg-doc-ref',
					attr: { 'aria-label': fullTooltip }
				});
				const icon = contextBadge.createSpan({ cls: 'agy-msg-doc-icon' });
				setIcon(icon, 'file-text');

				const labelText = msg.attachedSelection
					? `${displayTitle} (selection)`
					: displayTitle;
				contextBadge.createSpan({ cls: 'agy-msg-doc-label', text: labelText });
			}

			if (msg.attachedContextPath) {
				const displayTitle = msg.attachedContextTitle || msg.attachedContextPath.split('/').pop()?.replace(/\.md$/, '') || msg.attachedContextPath;
				const scopeLabel = msg.attachedContextScope === 'folder' ? 'Folder' : 'File';
				const fullTooltip = `Context (${scopeLabel}): ${msg.attachedContextPath}`;

				const contextBadge = metaRow.createSpan({
					cls: 'agy-msg-doc-ref is-context',
					attr: { 'aria-label': fullTooltip }
				});
				const icon = contextBadge.createSpan({ cls: 'agy-msg-doc-icon' });
				setIcon(icon, msg.attachedContextScope === 'folder' ? 'folder' : 'book-open');

				contextBadge.createSpan({ cls: 'agy-msg-doc-label', text: `Context: ${displayTitle}` });
			}

			const actionsEl = metaRow.createDiv({ cls: 'agy-msg-actions' });
			const copyBtn = actionsEl.createEl('button', {
				cls: 'agy-msg-action-btn',
				attr: { 'aria-label': 'Copy message' }
			});
			setIcon(copyBtn, 'copy');
			copyBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				void navigator.clipboard.writeText(msg.content);
				new Notice('Message copied to clipboard');
				setIcon(copyBtn, 'check');
				window.setTimeout(() => setIcon(copyBtn, 'copy'), 1500);
			});

			const contentDiv = msgRow.createDiv({ cls: 'agy-user-content' });
			contentDiv.setText(msg.content);
		} else {
			const metaRow = msgRow.createDiv({ cls: 'agy-msg-meta' });
			const authorLabel = msg.providerName ? msg.providerName : 'Sidecar AI';
			metaRow.createSpan({ text: authorLabel, cls: 'agy-msg-author' });

			if (msg.modelLabel) {
				const modelBadge = metaRow.createSpan({ cls: 'agy-msg-model-badge' });
				const effortStr = msg.effort ? (' (' + msg.effort + ')') : '';
				modelBadge.setText(msg.modelLabel + effortStr);
			}

			if (msg.isStreaming) {
				const statusBadge = metaRow.createSpan({ cls: 'agy-msg-status-badge is-streaming' });
				statusBadge.createSpan({ cls: 'agy-status-dot' });
				statusBadge.createSpan({ cls: 'agy-status-text', text: 'Thinking & working...' });
			}

			const contentDiv = msgRow.createDiv({ cls: 'agy-assistant-content markdown-rendered' });
			const indicatorDiv = msgRow.createDiv({ cls: 'agy-streaming-indicator' });

			if (!msg.content && msg.isStreaming) {
				this.renderWaitingIndicator(contentDiv);
				indicatorDiv.setCssStyles({ display: 'none' });
			} else {
				void this.renderMarkdownTo(contentDiv, msg.content, !msg.isStreaming);
				if (msg.isStreaming) {
					this.renderStreamingWorkingIndicator(indicatorDiv);
				} else {
					indicatorDiv.setCssStyles({ display: 'none' });
					this.attachAssistantMessageActions(msgRow, msg.content);
				}
			}
		}

		this.scrollToBottom();
		return msgRow;
	}

	private renderWaitingIndicator(targetEl: HTMLElement): void {
		const seq = (this.renderSeqMap.get(targetEl) ?? 0) + 1;
		this.renderSeqMap.set(targetEl, seq);
		targetEl.empty();
		const indicator = targetEl.createDiv({ cls: 'agy-typing-indicator' });
		indicator.createSpan({ cls: 'agy-typing-dot' });
		indicator.createSpan({ cls: 'agy-typing-dot' });
		indicator.createSpan({ cls: 'agy-typing-dot' });
		indicator.createSpan({ cls: 'agy-typing-label', text: 'Thinking...' });
	}

	private clearPendingStreamRender(): void {
		if (this.streamRenderTimer !== null) {
			window.clearTimeout(this.streamRenderTimer);
			this.streamRenderTimer = null;
		}
		this.pendingStreamRender = null;
	}

	private renderStreamingWorkingIndicator(targetEl: HTMLElement): void {
		targetEl.empty();
		targetEl.setCssStyles({ display: 'flex' });
		const bubble = targetEl.createDiv({ cls: 'agy-streaming-working-bubble' });
		const dots = bubble.createDiv({ cls: 'agy-typing-indicator' });
		dots.createSpan({ cls: 'agy-typing-dot' });
		dots.createSpan({ cls: 'agy-typing-dot' });
		dots.createSpan({ cls: 'agy-typing-dot' });
		bubble.createSpan({ cls: 'agy-streaming-label', text: 'Thinking & working...' });
	}

	private updateAssistantMessageContent(msgRow: HTMLElement, content: string, isFinal = false): void {
		const contentDiv = msgRow.querySelector<HTMLElement>('.agy-assistant-content');
		if (!contentDiv) return;

		let indicatorDiv = msgRow.querySelector<HTMLElement>('.agy-streaming-indicator');
		if (!indicatorDiv && !isFinal) {
			indicatorDiv = msgRow.createDiv({ cls: 'agy-streaming-indicator' });
		}

		const metaRow = msgRow.querySelector<HTMLElement>('.agy-msg-meta');

		if (!isFinal) {
			if (metaRow && !metaRow.querySelector('.agy-msg-status-badge')) {
				const statusBadge = metaRow.createSpan({ cls: 'agy-msg-status-badge is-streaming' });
				statusBadge.createSpan({ cls: 'agy-status-dot' });
				statusBadge.createSpan({ cls: 'agy-status-text', text: 'Thinking & working...' });
			}

			if (!content) {
				this.clearPendingStreamRender();
				this.renderWaitingIndicator(contentDiv);
				if (indicatorDiv) {
					indicatorDiv.setCssStyles({ display: 'none' });
				}
			} else {
				if (indicatorDiv) {
					this.renderStreamingWorkingIndicator(indicatorDiv);
				}
				const now = Date.now();
				const elapsed = now - this.lastStreamRenderTime;
				if (elapsed >= AntigravityChatView.STREAM_RENDER_THROTTLE_MS && !this.streamRenderTimer) {
					this.lastStreamRenderTime = now;
					void this.renderMarkdownTo(contentDiv, content);
				} else {
					this.pendingStreamRender = { msgRow, content };
					if (this.streamRenderTimer === null) {
						const delay = Math.max(0, AntigravityChatView.STREAM_RENDER_THROTTLE_MS - elapsed);
						this.streamRenderTimer = window.setTimeout(() => {
							this.streamRenderTimer = null;
							const pending = this.pendingStreamRender;
							this.pendingStreamRender = null;
							if (!pending) return;
							const target = pending.msgRow.querySelector<HTMLElement>('.agy-assistant-content');
							if (!target) return;
							this.lastStreamRenderTime = Date.now();
							void this.renderMarkdownTo(target, pending.content);
						}, delay);
					}
				}
			}
		} else {
			this.clearPendingStreamRender();
			void this.renderMarkdownTo(contentDiv, content, true);

			if (indicatorDiv) {
				indicatorDiv.remove();
			}

			if (metaRow) {
				const statusBadge = metaRow.querySelector('.agy-msg-status-badge');
				if (statusBadge) {
					statusBadge.remove();
				}
			}

			this.attachAssistantMessageActions(msgRow, content);
		}
	}

	private attachAssistantMessageActions(msgRow: HTMLElement, content: string): void {
		if (!content) return;
		msgRow.setAttribute('data-raw-content', content);

		const metaRow = msgRow.querySelector('.agy-msg-meta');
		if (!metaRow) return;

		let actionsEl = metaRow.querySelector<HTMLElement>('.agy-msg-actions');
		if (actionsEl) {
			actionsEl.empty();
		} else {
			actionsEl = metaRow.createDiv({ cls: 'agy-msg-actions' });
		}

		// Copy response button
		const copyBtn = actionsEl.createEl('button', {
			cls: 'agy-msg-action-btn',
			attr: { 'aria-label': 'Copy response' }
		});
		setIcon(copyBtn, 'copy');
		copyBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			void navigator.clipboard.writeText(content);
			new Notice('Response copied to clipboard');
			setIcon(copyBtn, 'check');
			window.setTimeout(() => setIcon(copyBtn, 'copy'), 1500);
		});

		// Insert response into active note button
		const insertBtn = actionsEl.createEl('button', {
			cls: 'agy-msg-action-btn',
			attr: { 'aria-label': 'Insert response into note' }
		});
		setIcon(insertBtn, 'file-text');
		insertBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.insertTextIntoActiveNote(content);
		});
	}

	private confirmExternalFileExecution(targetPath: string): Promise<ExternalFileExecutionDecision> {
		return new Promise((resolve) => {
			new ExternalFileExecutionModal(this.app, targetPath, resolve).open();
		});
	}

	private setupMessagesContextMenu(): void {
		this.messagesContainerEl.addEventListener('contextmenu', (e: MouseEvent) => {
			const target = e.target as HTMLElement | null;
			const linkEl = target?.closest('a') as HTMLAnchorElement | null;
			const href = linkEl?.getAttribute('href');

			if (linkEl && href && isFileUrl(href)) {
				const parsed = parseFileUrl(href);
				if (parsed) {
					const menu = new Menu();
					menu.addItem((item) => {
						item.setTitle('Open file')
							.setIcon('file-text')
							.onClick(() => {
								void openFileUrl(this.app, href, {
									activeFilePath: this.currentActiveContext?.fullPath,
									contextPath: this.resolveContextTarget()?.fullPath,
									openInNewLeaf: false,
									notify: (msg) => new Notice(msg),
									confirmExternalExecution: (targetPath) => this.confirmExternalFileExecution(targetPath)
								});
							});
					});
					menu.addItem((item) => {
						item.setTitle('Open in new tab')
							.setIcon('plus')
							.onClick(() => {
								void openFileUrl(this.app, href, {
									activeFilePath: this.currentActiveContext?.fullPath,
									contextPath: this.resolveContextTarget()?.fullPath,
									openInNewLeaf: true,
									notify: (msg) => new Notice(msg),
									confirmExternalExecution: (targetPath) => this.confirmExternalFileExecution(targetPath)
								});
							});
					});
					menu.addItem((item) => {
						item.setTitle('Reveal in system folder')
							.setIcon('folder')
							.onClick(() => {
								void revealFileInFolder(parsed.filePath);
							});
					});
					menu.addSeparator();
					menu.addItem((item) => {
						item.setTitle('Copy file path')
							.setIcon('copy')
							.onClick(() => {
								void navigator.clipboard.writeText(parsed.filePath);
								new Notice('File path copied to clipboard');
							});
					});
					menu.addItem((item) => {
						item.setTitle('Copy link address')
							.setIcon('link')
							.onClick(() => {
								void navigator.clipboard.writeText(href);
								new Notice('Link address copied to clipboard');
							});
					});
					menu.showAtMouseEvent(e);
					e.preventDefault();
					e.stopPropagation();
					return;
				}
			}

			const selection = window.getSelection()?.toString().trim();
			if (selection && selection.length > 0) {
				const menu = new Menu();
				menu.addItem((item) => {
					item.setTitle('Copy')
						.setIcon('copy')
						.onClick(() => {
							void navigator.clipboard.writeText(selection);
							new Notice('Copied selection to clipboard');
						});
				});
				menu.addItem((item) => {
					item.setTitle('Insert into note')
						.setIcon('file-text')
						.onClick(() => {
							this.insertTextIntoActiveNote(selection);
						});
				});
				menu.showAtMouseEvent(e);
				e.preventDefault();
				return;
			}

			const msgRow = target?.closest('.agy-message') as HTMLElement | null;
			if (msgRow) {
				const userContent = msgRow.querySelector<HTMLElement>('.agy-user-content');
				const assistantContent = msgRow.querySelector<HTMLElement>('.agy-assistant-content');

				const menu = new Menu();
				if (assistantContent) {
					const textToCopy = msgRow.getAttribute('data-raw-content') || assistantContent.innerText;
					menu.addItem((item) => {
						item.setTitle('Copy full response')
							.setIcon('copy')
							.onClick(() => {
								void navigator.clipboard.writeText(textToCopy);
								new Notice('Response copied to clipboard');
							});
					});
					menu.addItem((item) => {
						item.setTitle('Insert response into note')
							.setIcon('file-text')
							.onClick(() => {
								this.insertTextIntoActiveNote(textToCopy);
							});
					});
				} else if (userContent) {
					const textToCopy = userContent.innerText;
					menu.addItem((item) => {
						item.setTitle('Copy message')
							.setIcon('copy')
							.onClick(() => {
								void navigator.clipboard.writeText(textToCopy);
								new Notice('Message copied to clipboard');
							});
					});
				}
				menu.showAtMouseEvent(e);
				e.preventDefault();
			}
		});
	}

	private async renderMarkdownTo(targetEl: HTMLElement, markdownText: string, attachCodeActions = false): Promise<void> {
		const seq = (this.renderSeqMap.get(targetEl) ?? 0) + 1;
		this.renderSeqMap.set(targetEl, seq);
		const linkifiedText = linkifyFileUrls(markdownText || '');
		const tempEl = createDiv();
		await MarkdownRenderer.render(
			this.app,
			linkifiedText,
			tempEl,
			this.currentActiveContext?.path || '',
			this
		);
		if (this.renderSeqMap.get(targetEl) !== seq) {
			return;
		}
		targetEl.empty();
		while (tempEl.firstChild) {
			targetEl.appendChild(tempEl.firstChild);
		}
		decorateFileLinks(targetEl);
		if (attachCodeActions) {
			this.attachCodeBlockActions(targetEl);
		}
	}

	private attachCodeBlockActions(container: HTMLElement): void {
		const preElements = container.querySelectorAll('pre');
		preElements.forEach((pre) => {
			if (pre.querySelector('.agy-code-toolbar')) return;

			const actionsBar = pre.createDiv({ cls: 'agy-code-toolbar' });

			// Copy button
			const copyBtn = actionsBar.createEl('button', {
				text: 'Copy',
				cls: 'agy-code-btn'
			});
			copyBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				const code = pre.querySelector('code')?.innerText || pre.innerText;
				void navigator.clipboard.writeText(code);
				copyBtn.setText('Copied');
				window.setTimeout(() => copyBtn.setText('Copy'), 2000);
			});

			// Insert into Note button
			const insertBtn = actionsBar.createEl('button', {
				text: 'Insert into note',
				cls: 'agy-code-btn'
			});
			insertBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				const code = pre.querySelector('code')?.innerText || pre.innerText;
				this.insertTextIntoActiveNote(code);
			});
		});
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
		if (!this.micBtnEl) return;
		const enabled = isDictationEnabled(this.getSettings());
		this.micBtnEl.toggleClass('agy-hidden', !enabled);
	}

	private setMicButtonState(state: 'idle' | 'recording' | 'transcribing'): void {
		this.dictationState = state;
		if (!this.micBtnEl) return;

		this.micBtnEl.removeClass('is-recording', 'is-transcribing');
		this.micBtnEl.removeAttribute('disabled');

		if (state === 'recording') {
			this.micBtnEl.addClass('is-recording');
			this.micBtnEl.setAttribute('aria-label', 'Stop recording and transcribe');
			setIcon(this.micBtnEl, 'square');
		} else if (state === 'transcribing') {
			this.micBtnEl.addClass('is-transcribing');
			this.micBtnEl.setAttribute('disabled', 'true');
			this.micBtnEl.setAttribute('aria-label', 'Transcribing audio...');
			setIcon(this.micBtnEl, 'loader');
		} else {
			this.micBtnEl.setAttribute('aria-label', 'Dictate prompt');
			setIcon(this.micBtnEl, 'mic');
		}
	}

	private cleanupMediaRecorder(): void {
		if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
			try {
				this.mediaRecorder.stop();
			} catch {
				// Ignore recorder stop errors during teardown
			}
		}
		this.mediaRecorder = null;
		if (this.mediaStream) {
			for (const track of this.mediaStream.getTracks()) {
				track.stop();
			}
			this.mediaStream = null;
		}
		this.recordedChunks = [];
	}

	private async handleMicClick(): Promise<void> {
		if (this.dictationState === 'transcribing') {
			return;
		}

		const settings = this.getSettings();
		const mode = resolveDictationMode(settings);

		if (mode === 'os') {
			if (this.dictationState === 'recording') {
				await this.dictationService.stopOsDictation();
				this.setMicButtonState('idle');
				this.inputEl?.focus();
				return;
			}

			this.inputEl?.focus();
			const result = await this.dictationService.triggerOsDictation();
			if (result.triggered) {
				this.setMicButtonState('recording');
			} else if (result.message) {
				new Notice(result.message, 4500);
			}
			return;
		}

		if (this.dictationState === 'recording') {
			await this.stopLocalRecordingAndTranscribe();
			return;
		}

		await this.startLocalRecording();
	}

	private async startLocalRecording(): Promise<void> {
		const settings = this.getSettings();
		if (!settings.sttCliCommand?.trim()) {
			new Notice('Please configure a local STT CLI command in Sidecar AI settings, or switch dictation mode to OS dictation.');
			return;
		}

		if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function' || typeof MediaRecorder === 'undefined') {
			new Notice('Microphone recording is not available in this environment.');
			return;
		}

		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			this.mediaStream = stream;
			this.recordedChunks = [];

			const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
				? 'audio/webm;codecs=opus'
				: (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');

			const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
			this.mediaRecorder = recorder;

			recorder.addEventListener('dataavailable', (event: BlobEvent) => {
				if (event.data && event.data.size > 0) {
					this.recordedChunks.push(event.data);
				}
			});

			recorder.start();
			this.setMicButtonState('recording');
		} catch (err) {
			this.cleanupMediaRecorder();
			this.setMicButtonState('idle');
			const message = err instanceof Error ? err.message : String(err);
			new Notice(`Could not start microphone recording: ${message}`);
		}
	}

	private async stopLocalRecordingAndTranscribe(): Promise<void> {
		const recorder = this.mediaRecorder;
		if (!recorder) {
			this.cleanupMediaRecorder();
			this.setMicButtonState('idle');
			return;
		}

		this.setMicButtonState('transcribing');

		try {
			const audioBlob = await new Promise<Blob>((resolve) => {
				const handleStop = () => {
					const mimeType = recorder.mimeType || 'audio/webm';
					resolve(new Blob(this.recordedChunks, { type: mimeType }));
				};
				if (recorder.state === 'inactive') {
					handleStop();
				} else {
					recorder.addEventListener('stop', handleStop, { once: true });
					recorder.stop();
				}
			});

			// Release microphone stream immediately once recording stops
			if (this.mediaStream) {
				for (const track of this.mediaStream.getTracks()) {
					track.stop();
				}
				this.mediaStream = null;
			}
			this.mediaRecorder = null;
			this.recordedChunks = [];

			if (audioBlob.size === 0) {
				new Notice('No audio was captured.');
				return;
			}

			const arrayBuffer = await audioBlob.arrayBuffer();
			const ext = audioBlob.type.includes('wav') ? 'wav' : 'webm';
			const transcript = await this.dictationService.transcribeBuffer(arrayBuffer, ext, this.getSettings());

			if (!transcript) {
				new Notice('Speech-to-text returned empty output.');
				return;
			}

			if (this.inputEl) {
				const { nextValue, nextCursorPos } = insertTextAtCursor(this.inputEl, transcript);
				this.inputEl.value = nextValue;
				this.inputEl.selectionStart = nextCursorPos;
				this.inputEl.selectionEnd = nextCursorPos;
				this.inputEl.dispatchEvent(new Event('input'));
				this.inputEl.focus();
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			new Notice(`Transcription failed: ${message}`);
		} finally {
			this.cleanupMediaRecorder();
			this.setMicButtonState('idle');
		}
	}

	async onClose(): Promise<void> {
		this.clearPendingStreamRender();
		if (this.dictationState === 'recording' && resolveDictationMode(this.getSettings()) === 'os') {
			void this.dictationService.stopOsDictation();
		}
		this.cleanupMediaRecorder();
		this.dictationService.abort();
		this.cliService.abort();
	}
}


