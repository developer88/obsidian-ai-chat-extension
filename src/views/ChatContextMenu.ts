import { App, Menu } from 'obsidian';
import {
	ExternalFileExecutionDecision,
	isFileUrl,
	openFileUrl,
	parseFileUrl,
	revealFileInFolder
} from '../utils/FileLinkHelper';

export interface ChatContextMenuDeps {
	app: App;
	getActiveFilePath: () => string | undefined;
	getContextPath: () => string | undefined;
	insertIntoNote: (text: string) => void;
	notify: (message: string) => void;
	confirmExternalExecution?: (targetPath: string) => Promise<ExternalFileExecutionDecision>;
}

export function attachChatContextMenu(containerEl: HTMLElement, deps: ChatContextMenuDeps): void {
	containerEl.addEventListener('contextmenu', (e: MouseEvent) => {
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
							void openFileUrl(deps.app, href, {
								activeFilePath: deps.getActiveFilePath(),
								contextPath: deps.getContextPath(),
								openInNewLeaf: false,
								notify: deps.notify,
								confirmExternalExecution: deps.confirmExternalExecution
							});
						});
				});
				menu.addItem((item) => {
					item.setTitle('Open in new tab')
						.setIcon('plus')
						.onClick(() => {
							void openFileUrl(deps.app, href, {
								activeFilePath: deps.getActiveFilePath(),
								contextPath: deps.getContextPath(),
								openInNewLeaf: true,
								notify: deps.notify,
								confirmExternalExecution: deps.confirmExternalExecution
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
							deps.notify('File path copied to clipboard');
						});
				});
				menu.addItem((item) => {
					item.setTitle('Copy link address')
						.setIcon('link')
						.onClick(() => {
							void navigator.clipboard.writeText(href);
							deps.notify('Link address copied to clipboard');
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
						deps.notify('Copied selection to clipboard');
					});
			});
			menu.addItem((item) => {
				item.setTitle('Insert into note')
					.setIcon('file-text')
					.onClick(() => {
						deps.insertIntoNote(selection);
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
							deps.notify('Response copied to clipboard');
						});
				});
				menu.addItem((item) => {
					item.setTitle('Insert response into note')
						.setIcon('file-text')
						.onClick(() => {
							deps.insertIntoNote(textToCopy);
						});
				});
			} else if (userContent) {
				const textToCopy = userContent.innerText;
				menu.addItem((item) => {
					item.setTitle('Copy message')
						.setIcon('copy')
						.onClick(() => {
							void navigator.clipboard.writeText(textToCopy);
							deps.notify('Message copied to clipboard');
						});
				});
			}
			menu.showAtMouseEvent(e);
			e.preventDefault();
		}
	});
}
