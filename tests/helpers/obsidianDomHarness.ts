import { JSDOM } from 'jsdom';
import Module from 'node:module';

export interface RecordedNotice {
	message: string;
}

export type MarkdownRenderHook = (
	markdown: string,
	el: HTMLElement
) => Promise<void> | void;

let activeMarkdownHook: MarkdownRenderHook | null = null;
let activeNotices: RecordedNotice[] = [];

export interface ObsidianDomTestContext {
	dom: JSDOM;
	notices: RecordedNotice[];
	setMarkdownRendererHook: (hook: MarkdownRenderHook | null) => void;
	cleanup: () => void;
}

function attachObsidianDomExtensions(win: Window): void {
	const proto = win.HTMLElement.prototype as unknown as Record<string, unknown>;

	if (!proto.empty) {
		proto.empty = function (this: HTMLElement) {
			while (this.firstChild) {
				this.removeChild(this.firstChild);
			}
			return this;
		};
	}

	if (!proto.addClass) {
		proto.addClass = function (this: HTMLElement, ...classes: string[]) {
			for (const cls of classes) {
				for (const part of cls.split(/\s+/).filter(Boolean)) {
					this.classList.add(part);
				}
			}
			return this;
		};
	}

	if (!proto.removeClass) {
		proto.removeClass = function (this: HTMLElement, ...classes: string[]) {
			for (const cls of classes) {
				for (const part of cls.split(/\s+/).filter(Boolean)) {
					this.classList.remove(part);
				}
			}
			return this;
		};
	}

	if (!proto.hasClass) {
		proto.hasClass = function (this: HTMLElement, cls: string) {
			return this.classList.contains(cls);
		};
	}

	if (!proto.toggleClass) {
		proto.toggleClass = function (this: HTMLElement, cls: string, value?: boolean) {
			if (value === undefined) {
				this.classList.toggle(cls);
			} else {
				this.classList.toggle(cls, value);
			}
			return this;
		};
	}

	if (!proto.setText) {
		proto.setText = function (this: HTMLElement, text: string) {
			this.textContent = text;
			return this;
		};
	}

	if (!proto.setCssStyles) {
		proto.setCssStyles = function (this: HTMLElement, styles: Partial<CSSStyleDeclaration>) {
			Object.assign(this.style, styles);
			return this;
		};
	}

	if (!proto.setCssProps) {
		proto.setCssProps = function (this: HTMLElement, props: Record<string, string>) {
			for (const [key, val] of Object.entries(props)) {
				this.style.setProperty(key, val);
			}
			return this;
		};
	}

	if (!proto.show) {
		proto.show = function (this: HTMLElement) {
			this.style.display = '';
			return this;
		};
	}

	if (!proto.hide) {
		proto.hide = function (this: HTMLElement) {
			this.style.display = 'none';
			return this;
		};
	}

	const createElHelper = function (
		this: HTMLElement,
		tag: string,
		o?: string | { cls?: string; text?: string; attr?: Record<string, string>; type?: string; placeholder?: string; href?: string }
	): HTMLElement {
		const el = this.ownerDocument.createElement(tag);
		if (typeof o === 'string') {
			el.className = o;
		} else if (o) {
			if (o.cls) {
				for (const part of o.cls.split(/\s+/).filter(Boolean)) {
					el.classList.add(part);
				}
			}
			if (o.text !== undefined) {
				el.textContent = o.text;
			}
			if (o.type !== undefined && 'type' in el) {
				(el as HTMLInputElement).type = o.type;
			}
			if (o.placeholder !== undefined && 'placeholder' in el) {
				(el as HTMLInputElement).placeholder = o.placeholder;
			}
			if (o.href !== undefined && 'href' in el) {
				(el as HTMLAnchorElement).href = o.href;
			}
			if (o.attr) {
				for (const [k, v] of Object.entries(o.attr)) {
					el.setAttribute(k, v);
				}
			}
		}
		this.appendChild(el);
		return el;
	};

	proto.createEl = createElHelper;
	proto.createDiv = function (this: HTMLElement, o?: string | { cls?: string; text?: string; attr?: Record<string, string> }) {
		return createElHelper.call(this, 'div', o);
	};
	proto.createSpan = function (this: HTMLElement, o?: string | { cls?: string; text?: string; attr?: Record<string, string> }) {
		return createElHelper.call(this, 'span', o);
	};
}

export function installObsidianDomHarness(): ObsidianDomTestContext {
	const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
		url: 'http://localhost/'
	});

	attachObsidianDomExtensions(dom.window as unknown as Window);

	const prevGlobals: Record<string, unknown> = {
		window: (globalThis as Record<string, unknown>).window,
		document: (globalThis as Record<string, unknown>).document,
		HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
		HTMLTextAreaElement: (globalThis as Record<string, unknown>).HTMLTextAreaElement,
		HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
		HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
		HTMLDetailsElement: (globalThis as Record<string, unknown>).HTMLDetailsElement,
		Event: (globalThis as Record<string, unknown>).Event,
		KeyboardEvent: (globalThis as Record<string, unknown>).KeyboardEvent,
		MouseEvent: (globalThis as Record<string, unknown>).MouseEvent,
		Node: (globalThis as Record<string, unknown>).Node,
		Element: (globalThis as Record<string, unknown>).Element,
		createDiv: (globalThis as Record<string, unknown>).createDiv,
		createSpan: (globalThis as Record<string, unknown>).createSpan,
		createEl: (globalThis as Record<string, unknown>).createEl
	};

	const win = dom.window as unknown as Record<string, unknown>;
	Object.assign(globalThis, {
		window: dom.window,
		document: dom.window.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLButtonElement: dom.window.HTMLButtonElement,
		HTMLDetailsElement: dom.window.HTMLDetailsElement,
		Event: dom.window.Event,
		KeyboardEvent: dom.window.KeyboardEvent,
		MouseEvent: dom.window.MouseEvent,
		Node: dom.window.Node,
		Element: dom.window.Element,
		createDiv: (o?: string | { cls?: string; text?: string; attr?: Record<string, string> }) => {
			const el = dom.window.document.createElement('div');
			if (typeof o === 'string') el.className = o;
			else if (o?.cls) el.className = o.cls;
			if (typeof o === 'object' && o?.text) el.textContent = o.text;
			return el;
		},
		createSpan: (o?: string | { cls?: string; text?: string; attr?: Record<string, string> }) => {
			const el = dom.window.document.createElement('span');
			if (typeof o === 'string') el.className = o;
			else if (o?.cls) el.className = o.cls;
			if (typeof o === 'object' && o?.text) el.textContent = o.text;
			return el;
		},
		createEl: (tag: string, o?: string | { cls?: string; text?: string }) => {
			const el = dom.window.document.createElement(tag);
			if (typeof o === 'string') el.className = o;
			else if (o?.cls) el.className = o.cls;
			if (typeof o === 'object' && o?.text) el.textContent = o.text;
			return el;
		}
	});
	// Ensure window.setTimeout / window.clearTimeout exist
	win.setTimeout = globalThis.setTimeout;
	win.clearTimeout = globalThis.clearTimeout;

	const notices: RecordedNotice[] = [];
	activeNotices = notices;
	activeMarkdownHook = null;

	class MockNotice {
		constructor(message: string) {
			activeNotices.push({ message });
		}
	}

	class MockSetting {
		settingEl: HTMLElement;
		infoEl: HTMLElement;
		nameEl: HTMLElement;
		descEl: HTMLElement;
		controlEl: HTMLElement;

		constructor(containerEl: HTMLElement) {
			this.settingEl = (containerEl as unknown as { createDiv: (o: { cls: string }) => HTMLElement }).createDiv({ cls: 'setting-item' });
			this.infoEl = (this.settingEl as unknown as { createDiv: (o: { cls: string }) => HTMLElement }).createDiv({ cls: 'setting-item-info' });
			this.nameEl = (this.infoEl as unknown as { createDiv: (o: { cls: string }) => HTMLElement }).createDiv({ cls: 'setting-item-name' });
			this.descEl = (this.infoEl as unknown as { createDiv: (o: { cls: string }) => HTMLElement }).createDiv({ cls: 'setting-item-description' });
			this.controlEl = (this.settingEl as unknown as { createDiv: (o: { cls: string }) => HTMLElement }).createDiv({ cls: 'setting-item-control' });
		}

		setName(name: string) {
			this.nameEl.textContent = name;
			return this;
		}

		setDesc(desc: string) {
			this.descEl.textContent = desc;
			return this;
		}

		setHeading() {
			this.settingEl.classList.add('setting-item-heading');
			return this;
		}

		setClass(cls: string) {
			this.settingEl.classList.add(cls);
			return this;
		}

		addText(cb: (text: unknown) => void) {
			const input = this.controlEl.ownerDocument.createElement('input');
			input.type = 'text';
			this.controlEl.appendChild(input);
			let changeHandler: ((val: string) => void) | null = null;
			const api = {
				inputEl: input,
				setPlaceholder(p: string) {
					input.placeholder = p;
					return api;
				},
				setValue(v: string) {
					input.value = v;
					return api;
				},
				onChange(fn: (val: string) => void) {
					changeHandler = fn;
					input.addEventListener('input', () => changeHandler?.(input.value));
					input.addEventListener('change', () => changeHandler?.(input.value));
					return api;
				}
			};
			cb(api);
			return this;
		}

		addTextArea(cb: (text: unknown) => void) {
			const textarea = this.controlEl.ownerDocument.createElement('textarea');
			this.controlEl.appendChild(textarea);
			let changeHandler: ((val: string) => void) | null = null;
			const api = {
				inputEl: textarea,
				setPlaceholder(p: string) {
					textarea.placeholder = p;
					return api;
				},
				setValue(v: string) {
					textarea.value = v;
					return api;
				},
				onChange(fn: (val: string) => void) {
					changeHandler = fn;
					textarea.addEventListener('input', () => changeHandler?.(textarea.value));
					return api;
				}
			};
			cb(api);
			return this;
		}

		addToggle(cb: (toggle: unknown) => void) {
			const checkbox = this.controlEl.ownerDocument.createElement('input');
			checkbox.type = 'checkbox';
			checkbox.className = 'checkbox-container';
			this.controlEl.appendChild(checkbox);
			let changeHandler: ((val: boolean) => void) | null = null;
			const api = {
				toggleEl: checkbox,
				setValue(v: boolean) {
					checkbox.checked = v;
					return api;
				},
				onChange(fn: (val: boolean) => void) {
					changeHandler = fn;
					checkbox.addEventListener('change', () => changeHandler?.(checkbox.checked));
					return api;
				}
			};
			cb(api);
			return this;
		}

		addDropdown(cb: (dropdown: unknown) => void) {
			const select = this.controlEl.ownerDocument.createElement('select');
			this.controlEl.appendChild(select);
			let changeHandler: ((val: string) => void) | null = null;
			const api = {
				selectEl: select,
				addOption(value: string, label: string) {
					const opt = select.ownerDocument.createElement('option');
					opt.value = value;
					opt.textContent = label;
					select.appendChild(opt);
					return api;
				},
				setValue(v: string) {
					select.value = v;
					return api;
				},
				onChange(fn: (val: string) => void) {
					changeHandler = fn;
					select.addEventListener('change', () => changeHandler?.(select.value));
					return api;
				}
			};
			cb(api);
			return this;
		}

		addButton(cb: (button: unknown) => void) {
			const btn = this.controlEl.ownerDocument.createElement('button');
			this.controlEl.appendChild(btn);
			const api = {
				buttonEl: btn,
				setButtonText(text: string) {
					btn.textContent = text;
					return api;
				},
				setCta() {
					btn.classList.add('mod-cta');
					return api;
				},
				setWarning() {
					btn.classList.add('mod-warning');
					return api;
				},
				setDestructive() {
					btn.classList.add('mod-warning');
					return api;
				},
				setDisabled(disabled: boolean) {
					btn.disabled = disabled;
					return api;
				},
				setTooltip(tooltip: string) {
					btn.title = tooltip;
					return api;
				},
				setIcon(icon: string) {
					btn.setAttribute('data-icon', icon);
					return api;
				},
				onClick(fn: () => void) {
					btn.addEventListener('click', fn);
					return api;
				}
			};
			cb(api);
			return this;
		}
	}

	class MockItemView {
		app: unknown;
		leaf: unknown;
		containerEl: HTMLElement;
		actions: Array<{ icon: string; title: string; cb: () => void }> = [];

		constructor(leaf: unknown) {
			this.leaf = leaf;
			this.app = (leaf as { app?: unknown })?.app ?? {};
			this.containerEl = globalThis.document.createElement('div');
			this.containerEl.appendChild(globalThis.document.createElement('div'));
			this.containerEl.appendChild(globalThis.document.createElement('div'));
		}

		addAction(icon: string, title: string, cb: () => void) {
			this.actions.push({ icon, title, cb });
			return globalThis.document.createElement('button');
		}

		registerEvent() {}
		registerDomEvent() {}
	}

	class MockPluginSettingTab {
		app: unknown;
		plugin: unknown;
		containerEl: HTMLElement;

		constructor(app: unknown, plugin: unknown) {
			this.app = app;
			this.plugin = plugin;
			this.containerEl = globalThis.document.createElement('div');
		}

		getSettingDefinitions(): unknown[] {
			return [];
		}

		display(): void {
			(this.containerEl as unknown as { empty: () => void }).empty();
			const defs = this.getSettingDefinitions() as Array<{
				type?: string;
				heading?: string;
				items?: Array<{ render?: (s: MockSetting) => void }>;
				render?: (s: MockSetting) => void;
			}>;
			for (const def of defs) {
				if (def.type === 'group') {
					const groupEl = (this.containerEl as unknown as { createDiv: (o: { cls: string }) => HTMLElement }).createDiv({ cls: 'setting-group' });
					if (def.heading) {
						new MockSetting(groupEl).setName(def.heading).setHeading();
					}
					for (const item of def.items || []) {
						const s = new MockSetting(groupEl);
						item.render?.(s);
					}
				} else if (def.render) {
					const s = new MockSetting(this.containerEl);
					def.render(s);
				}
			}
		}
	}

	class MockModal {
		app: unknown;
		contentEl: HTMLElement;
		constructor(app: unknown) {
			this.app = app;
			this.contentEl = globalThis.document.createElement('div');
		}
		open() {}
		close() {}
	}

	class MockSuggestModal<T> extends MockModal {
		setPlaceholder(_p: string) {}
		getSuggestions(_q: string): T[] { return []; }
	}

	class MockFuzzySuggestModal<T> extends MockSuggestModal<T> {
		getItems(): T[] { return []; }
		getItemText(_item: T): string { return ''; }
		onChooseItem(_item: T, _evt: MouseEvent | KeyboardEvent) {}
	}

	class MockMenu {
		addItem(cb: (item: unknown) => void) {
			const api = {
				setTitle: () => api,
				setIcon: () => api,
				onClick: () => api
			};
			cb(api);
			return this;
		}
		addSeparator() {
			return this;
		}
		showAtMouseEvent() {}
	}

	const obsidianMock = {
		App: class {},
		ItemView: MockItemView,
		WorkspaceLeaf: class {},
		PluginSettingTab: MockPluginSettingTab,
		Setting: MockSetting,
		Notice: MockNotice,
		Modal: MockModal,
		SuggestModal: MockSuggestModal,
		FuzzySuggestModal: MockFuzzySuggestModal,
		Menu: MockMenu,
		MarkdownView: class {},
		FileSystemAdapter: class {},
		Platform: { isWin: false, isMacOS: false, isLinux: true },
		setIcon: (el: HTMLElement, icon: string) => {
			el.setAttribute('data-icon', icon);
		},
		MarkdownRenderer: {
			render: async (_app: unknown, markdown: string, el: HTMLElement) => {
				if (activeMarkdownHook) {
					await activeMarkdownHook(markdown, el);
					return;
				}
				const p = el.ownerDocument.createElement('p');
				p.textContent = markdown;
				el.appendChild(p);
				const codeMatch = markdown.match(/```[\s\S]*?\n([\s\S]*?)```/);
				if (codeMatch) {
					const pre = el.ownerDocument.createElement('pre');
					const code = el.ownerDocument.createElement('code');
					code.textContent = codeMatch[1];
					pre.appendChild(code);
					el.appendChild(pre);
				}
			}
		}
	};

	const mod = Module as unknown as {
		_resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string;
		_cache: Record<string, unknown>;
	};
	const originalResolve = mod._resolveFilename;
	const virtualObsidianId = '__mock_obsidian_module__';

	mod._resolveFilename = function (request: string, parent: unknown, isMain: boolean, options: unknown) {
		if (request === 'obsidian') {
			return virtualObsidianId;
		}
		return originalResolve.call(this, request, parent, isMain, options);
	};

	require.cache[virtualObsidianId] = {
		id: virtualObsidianId,
		filename: virtualObsidianId,
		loaded: true,
		exports: obsidianMock
	} as NodeModule;

	return {
		dom,
		notices,
		setMarkdownRendererHook: (hook: MarkdownRenderHook | null) => {
			activeMarkdownHook = hook;
		},
		cleanup: () => {
			activeMarkdownHook = null;
			mod._resolveFilename = originalResolve;
			delete require.cache[virtualObsidianId];
			for (const [k, v] of Object.entries(prevGlobals)) {
				if (v === undefined) {
					delete (globalThis as Record<string, unknown>)[k];
				} else {
					(globalThis as Record<string, unknown>)[k] = v;
				}
			}
			dom.window.close();
		}
	};
}
