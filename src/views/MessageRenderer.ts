import { App, Component, MarkdownRenderer, setIcon } from 'obsidian';
import { ChatMessage } from '../types';
import { decorateFileLinks, linkifyFileUrls } from '../utils/FileLinkHelper';

export interface MessageRendererDeps {
	app: App;
	component: Component;
	getSourcePath: () => string;
	insertIntoNote: (text: string) => void;
	notify: (message: string) => void;
}

export class MessageRenderer {
	public static readonly STREAM_RENDER_THROTTLE_MS = 80;
	private renderSeqMap = new WeakMap<HTMLElement, number>();
	private streamRenderTimer: number | null = null;
	private pendingStreamRender: { msgRow: HTMLElement; content: string } | null = null;
	private lastStreamRenderTime = 0;

	constructor(private deps: MessageRendererDeps) {}

	public renderEmptyState(containerEl: HTMLElement): void {
		containerEl.empty();
		const emptyDiv = containerEl.createDiv({ cls: 'agy-empty-state' });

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

	public appendMessageRow(containerEl: HTMLElement, msg: ChatMessage): HTMLElement {
		const msgRow = containerEl.createDiv({
			cls: `agy-message is-${msg.role}`
		});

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
				this.deps.notify('Message copied to clipboard');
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
				const effortStr = msg.effort ? ` (${msg.effort})` : '';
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

		return msgRow;
	}

	public renderWaitingIndicator(targetEl: HTMLElement): void {
		const seq = (this.renderSeqMap.get(targetEl) ?? 0) + 1;
		this.renderSeqMap.set(targetEl, seq);
		targetEl.empty();
		const indicator = targetEl.createDiv({ cls: 'agy-typing-indicator' });
		indicator.createSpan({ cls: 'agy-typing-dot' });
		indicator.createSpan({ cls: 'agy-typing-dot' });
		indicator.createSpan({ cls: 'agy-typing-dot' });
		indicator.createSpan({ cls: 'agy-typing-label', text: 'Thinking...' });
	}

	public clearPendingStreamRender(): void {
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

	public updateAssistantMessageContent(msgRow: HTMLElement, content: string, isFinal = false): void {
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
				if (elapsed >= MessageRenderer.STREAM_RENDER_THROTTLE_MS && !this.streamRenderTimer) {
					this.lastStreamRenderTime = now;
					void this.renderMarkdownTo(contentDiv, content);
				} else {
					this.pendingStreamRender = { msgRow, content };
					if (this.streamRenderTimer === null) {
						const delay = Math.max(0, MessageRenderer.STREAM_RENDER_THROTTLE_MS - elapsed);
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
			this.deps.notify('Response copied to clipboard');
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
			this.deps.insertIntoNote(content);
		});
	}

	public async renderMarkdownTo(targetEl: HTMLElement, markdownText: string, attachCodeActions = false): Promise<void> {
		const seq = (this.renderSeqMap.get(targetEl) ?? 0) + 1;
		this.renderSeqMap.set(targetEl, seq);
		const linkifiedText = linkifyFileUrls(markdownText || '');
		const tempEl = createDiv();
		await MarkdownRenderer.render(
			this.deps.app,
			linkifiedText,
			tempEl,
			this.deps.getSourcePath(),
			this.deps.component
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

	public attachCodeBlockActions(container: HTMLElement): void {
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
				this.deps.insertIntoNote(code);
			});
		});
	}
}
