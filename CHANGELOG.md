# Changelog

All notable changes to the **Sidecar AI** Obsidian plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.3.0] - 2026-12-18

### Added
- **Persistent Chat History**: Chat messages are now automatically saved across Obsidian restarts and view reloads until you click **New session** (`restartSession()`).

## [4.2.1] - 2026-12-06

### Fixed
- **Popout Window Timer Compatibility**: Switched `setTimeout` and `clearTimeout` in `AgyCliService.abort()` to `window.setTimeout` and `window.clearTimeout` per Obsidian plugin review guidelines.
- **Settings CSS Specificity**: Replaced `!important` declarations on `.agy-provider-setting-container` in `styles.css` with higher-specificity selectors.

## [4.2.0] - 2026-12-06

### Security
- **CLI Execution & Windows/WSL Hardening**: Hardened CLI execution, argument tokenization (`cliArgs`), and Windows `cmd.exe` / WSL command safety.
- **Permission Gating & Executable Link Confirmation**: Gated CLI auto-approval flags behind explicit user consent (`allowAutoApprove`) and added confirmation before opening external executable/script `file://` links.
- **Model Discovery & Cache Hardening**: Audited CLI model discovery and hardened cache file fallbacks (`models_cache.json`, `copilot-user-cache.json`, auth files).
- **Dev Dependency Updates**: Bumped `cross-spawn` (`7.1.2`) and `minimatch` (`11.0.10`).

### Changed
- **Modular Architecture Refactor**:
  - Split `AgyCliService` into dedicated provider adapters under `src/providers/` (`antigravity`, `copilot`, `pi`, `claude`, `codex`).
  - Split `AntigravityChatView` into modular UI components (`ChatContextMenu`, `DictationController`, `MessageRenderer`).
- **Path A History Reconciliation**: Removed `conversationId` tracking and the session badge to align with client-managed conversation history, stripping any legacy persisted `conversationId` fields on load.

### Fixed
- **CLI Process Lifecycle & Streaming Performance**:
  - Fixed `AgyCliService.abort()` dead `SIGTERM` fallback (synchronously captures/clears `activeProcess` before timeout and uses Node `setTimeout`).
  - Updated `AgyCliService.sendPrompt()` to return a `Promise` that resolves/rejects on child process close/error.
  - Throttled/debounced streaming `MarkdownRenderer.render()` in `AntigravityChatView` with a render sequence guard to prevent O(N²) re-renders and out-of-order overwrites.
  - Resolved 9 `eslint` `obsidianmd/ui/sentence-case` warnings.
- **Unsupported Active Provider Feedback**: Added an error notice on plugin load when the persisted active provider is unsupported.

### Removed
- **Custom CLI Dead Code & Docs**: Removed leftover Custom CLI references and dead code from manifests, docs, and source files.
- **Ollama Probe**: Removed the unused Ollama probe from model discovery.

### Testing
- Added real DOM/integration tests (`DomIntegration.test.ts`), `cliArgs` unit tests (`CliArgs.test.ts`), provider adapter tests (`Providers.test.ts`), and view component tests (`ViewComponents.test.ts`) for a total of 184 passing tests across 43 suites.

## [4.1.0] - 2026-11-27

### Added
- **Experimental Voice Dictation**:
  - Added an off-by-default **Enable dictation** toggle under **Dictation (experimental)** in plugin settings, with a warning note explaining Obsidian architectural limitations.
  - Added a microphone button to the left of the Send button in the chat input bar when dictation is enabled.
  - **System Dictation (Default)**: Clicking the microphone button focuses the input box and toggles native OS dictation on/off (Windows Voice Typing via `Win + H` / `Esc`, macOS Dictation via `Edit → Start/Stop Dictation` with `Fn × 2` / `Esc` fallback).
  - **Local Speech-to-Text CLI (Optional)**: Supports user-installed local STT CLIs (such as `whisper-cli` or `whisper`, with optional WSL support) by capturing microphone audio, transcribing via the configured CLI, inserting text at the cursor, and cleaning up temporary audio files.
- **Automated Tests**:
  - Added unit, mocked-process, and real child-process E2E tests in `tests/DictationService.test.ts` (148 total passing tests), plus settings migration and Playwright visual layout assertions.

## [4.0.0] - 2026-11-16

### Added
- **Simultaneous Multi-Provider Architecture**:
  - Configure and maintain independent settings for all 5 CLI providers (`Google Antigravity`, `GitHub Copilot`, `Pi Coding Agent`, `Claude Code`, and `OpenAI Codex`) simultaneously.
  - Native collapsible cards for each provider with full-width Obsidian list styling, individual enable toggles, custom CLI paths, WSL toggles, extra CLI flags, and cached model counts with status badges (`Enabled` / `Disabled`).
  - Unified dynamic model selector in the chat view: switch between any enabled provider, model, and reasoning effort in a single click in `Provider - Model (Effort)` format.
  - 5-minute TTL model caching with parallel discovery and automatic refresh on settings update, plus targeted user feedback for the provider currently being edited.
  - Send guard preventing message dispatch when no model is selected or the active provider is disabled, prompting the user with an actionable selector.
- **Client-Managed Multi-Turn Conversation History**:
  - Full client-side conversation memory management eliminating dependency on external CLI session files.
  - Robust multi-turn prompt delivery using standard input piping and streaming.
- **Support & Disclaimer Sections**:
  - Prominent "Support development" section at the top of plugin settings with a Ko-fi "Buy me a coffee" badge.
  - Transparent "Disclaimer" section at the end of settings and in documentation detailing provider non-affiliation and as-is warranty.
  - Grouped local process execution consent toggle cleanly within the Disclaimer section.

### Improved
- **Platform-Aware Settings**:
  - "Run in WSL" configuration toggle is shown exclusively on Windows environments, keeping macOS and Linux settings clean.
- **Enhanced Copilot & Codex Model Discovery**:
  - Automatic filtering of unavailable plan models in GitHub Copilot CLI.
  - Deduplicated reasoning effort entries in model selectors.
- **E2E & Automated Screenshot Testing**:
  - Comprehensive multi-provider end-to-end test suite (130 automated tests).
  - Playwright visual regression and screenshot testing suite covering light, dark, settings, and modal states.

## [3.12.0] - 2026-11-15

### Added
- **OpenAI Codex CLI Integration (`codex`)**:
  - Full native support for OpenAI Codex CLI running locally on Windows, macOS, and Linux/WSL.
  - Dynamic model discovery parsed directly from `~/.codex/models_cache.json`, displaying only genuine visible models (`GPT-6-Luna`, `GPT-5.6-Luna`, `GPT-5.6-Terra`) and their supported reasoning levels (`Low`, `Medium`, `High`, `Xhigh`, `Max`).
  - Automatically respects user configuration in `~/.codex/config.toml` (e.g. `model`, `model_reasoning_effort`).
  - Stdin prompt piping (`codex exec -`) preventing Windows `cmd.exe` newline truncation and the 8,191-character command line limit.
- **Claude Code CLI Integration (`claude`)**:
  - Full native support for Anthropic Claude Code CLI.
  - Dual executable resolution detecting both standalone native binaries (`~/.local/bin/claude.exe`) and npm global wrappers (`claude.cmd`).
  - Reasoning effort control (`--effort low|medium|high`) for extended thinking models.
  - Stdin prompt streaming (`claude -p`) for robust multi-paragraph prompt delivery.
- **Proactive Authentication Verification**:
  - Pre-flight login checks across all providers (`antigravity`, `copilot`, `pi`, `claude`, `codex`).
  - Surfaces friendly, actionable terminal commands (e.g. `codex login`, `copilot login`, `agy`) directly in chat if a tool is not authenticated.

### Security & Dependencies
- **Resolved Dependabot `minimatch` Vulnerability**:
  - Pinned `minimatch` to `^11.0.1` (`11.0.8`) via npm `overrides` to resolve pattern amplification ReDoS vulnerability.
  - Reduced `npm audit` vulnerabilities to 0.

### Improved
- **Settings & UI Refinements**:
  - Removed redundant "Reset active session" setting in favor of the dedicated sidebar header icon.
  - Sentence-case UI labels complying with Obsidian Community Plugin guidelines.
  - Comprehensive end-to-end test suite covering all providers, model discovery, authentication checks, and prompt formatting (115 passing tests).

## [3.11.1] - 2026-10-29

### Security & Dependencies
- **Resolved Transitive Dependency Vulnerabilities**:
  - Pinned `moment` to `^2.31.0` via npm `overrides` to resolve Dependabot advisory GHSA-4p3w-j4w9-5jqw (path traversal vulnerability in `moment.locale()`).
  - Updated `fast-uri` to remediate GHSA-hrr3-gc8f-f4qj and related URI normalization advisories.
  - Reduced audit vulnerabilities to 0.

## [3.11.0] - 2026-10-29

### Added
- **Pi Coding Agent Standalone & Universal Support**:
  - Full cross-platform support for standalone Pi installations (`~/.pi/agent/bin/pi` on Linux/macOS, `%USERPROFILE%\.pi\agent\bin\pi.cmd` on Windows) without requiring global npm.
  - Automatic `PATH` injection for GUI Electron launch environments on macOS/Linux (`/opt/homebrew/bin`, `~/.local/bin`, `~/.cargo/bin`) and Windows (`AppData`, `WinGet`, etc.).
  - Stdin streaming for prompts in print mode (`-p`), completely eliminating Windows `cmd.exe` newline truncation and the 8,191-character command line limit.
  - Native note context attachment via Pi's `@file` argument syntax (`-- @<path>`), enabling reliable summarization and analysis even on lightweight local models (e.g. Ollama `qwen2.5-coder:1.5b`).
- **GitHub Copilot CLI Dynamic Model Discovery & Recovery**:
  - Model catalog discovery via modern `copilot help config`, replacing legacy help syntax.
  - Added **Copilot Fusion (`auto`)** as the default recommended model accessible to all plan tiers.
  - Explicit `(Paid plan)` labeling for non-auto models in the model selector modal.
  - Automatic fallback recovery: automatically recovers when an unavailable paid model is requested on a Free tier plan by switching to Copilot Fusion without failing the prompt.
- **Cross-Platform Test Suite**:
  - Added comprehensive test coverage across Windows, macOS, and Linux for command resolution, argument construction, WSL path conversions, and model parsing (84 tests passing).

## [3.10.1] - 2026-10-21

### Security & Compliance
- **Eliminated Direct Filesystem Access (`fs` Module)**:
  - Replaced low-level Node.js `fs` file checks in link resolution with Obsidian's native Vault and Electron Shell APIs (`app.workspace`, `shell.openPath`, `openWithDefaultApp`).
  - Completely removed `fs` imports to fully conform to Obsidian Community Plugin security guidelines while maintaining seamless file opening and line navigation.

## [3.10.0] - 2026-10-21

### Added
- **Persistent Thinking & Tool Execution Indicators**:
  - Real-time visual feedback remains visible throughout long-running assistant generations, even after introductory text has streamed in and background tools or subagents (such as file creation, web browsing, or image synthesis) are executing.
  - **Ongoing Working Indicator**: An animated bubble (`Thinking & working...`) remains rendered beneath partially streamed content as long as the CLI process is active, preventing ambiguity during multi-step tool calls.
  - **Header Status Badge**: An animated pulsating badge (`Thinking & working...`) is displayed in the assistant message header during generation and automatically clears when the turn finishes.
  - **Generating Input State**: The input container displays a subtle accent glow (`is-generating`) and dynamically updates the placeholder (`Sidecar AI is generating a response... (Click ■ to stop)`).

### Improved
- **Accidental Cancellation Safeguards**:
  - Pressing `Enter` in the chat input while a generation is running preserves your typed text and displays an informative notice rather than prematurely aborting the active turn.
  - Quick action chips are similarly protected against interrupting active generations.
  - Generation cancellation is strictly reserved for clicking the dedicated Stop button (■) or resetting the session.

## [3.9.1] - 2026-10-16

### Fixed
- **Obsidian Community Plugin CSS Compliance**:
  - Eliminated all `!important` flags across message containers, message rows, and code toolbars. Replaced them with scoped selectors (`.agy-chat-root`) to adhere to official Obsidian theme and community plugin guidelines while ensuring seamless text selection and copying.

## [3.9.0] - 2026-10-16

### Added
- **Clickable File Links in Chat**:
  - `file://` URLs produced by AI assistants are now fully interactive and clickable inside the chat sidebar.
  - **Smart File & Vault Navigation**:
    - **Vault Notes**: Clicking a link to any file inside your vault opens the note directly in an active Obsidian leaf (or a new tab when `Ctrl`/`Cmd` or middle-clicked).
    - **Line & Range Navigation**: Links containing line numbers or ranges (e.g., `#L42`, `#L42-L55`, `#line=42`) automatically focus the editor and scroll the referenced line into view.
    - **External Files**: Links to files outside your vault seamlessly open in your operating system's default application (such as VS Code or text editor).
    - **Heading & Block Anchors**: Obsidian heading anchors and block references inside vault file links are resolved and navigated to natively.
  - **File Link Context Menu**:
    - Right-clicking any file link in chat provides quick actions: **Open file**, **Open in new tab**, **Reveal in system folder**, **Copy file path**, and **Copy link address**.
  - **Hover Tooltips & Visual Cues**:
    - File links display informative hover tooltips showing the resolved path and target line number.
  - **Bare URL Detection**:
    - Bare `file://` links in assistant responses are automatically detected and converted into interactive links.

## [3.8.0] - 2026-09-20

### Added
- **Additional Context Attachment (File or Folder)**:
  - Attach a link/path to an additional context document or entire folder directly to chat prompts.
  - **Context Pill Controls**: Displays an interactive context pill next to the active note pill in the chat sidebar. Easily toggle attachment state on or off with a single click (`x` to detach, click to re-link).
  - **Smart Session Deduplication**: When attached, the context reference is sent on the first message of a chat session. Subsequent turns in the conversation remember the context through conversation history without repeating the prefix in new prompts, keeping prompt requests clean and concise.
  - **Session Reset Support**: Clicking *New session* or resetting chat messages re-arms the context link for the next conversation.
  - **Customizable Context Settings**:
    - Master toggle to enable or disable the context attachment feature.
    - Setting to automatically attach context by default on new sessions.
    - Scope selector choosing between **Single file** and **Whole folder**.
    - Configurable context path (e.g., `docs/context.md` or `notes/`). Defaults to the active note or active note's directory when left blank.
  - **Visual Message Attribution**: Sent user messages display a dedicated `Context: <title>` badge indicating the context file or folder that was attached.

## [3.7.0] - 2026-09-15

### Added
- **Text Selection & Native Copying**:
  - Full text selection enabled across all chat messages, paragraphs, and code blocks in the sidebar. Any text can now be highlighted with the mouse and copied via standard keyboard shortcuts (`Ctrl+C` / `Cmd+C`).
- **Right-Click Context Menu**:
  - Right-clicking highlighted text opens a native context menu with options to **Copy** or **Insert into note** at the current editor cursor.
  - Right-clicking any message without an active selection provides quick actions to **Copy full response** / **Copy message** (preserving original Markdown formatting) or **Insert into note**.
- **Message Action Toolbars**:
  - Added 1-click **Copy response** / **Copy message** buttons in each message's header bar with visual checkmark confirmation.
  - Added 1-click **Insert into note** buttons on assistant messages to immediately insert responses into the active note.

## [3.6.0] - 2026-09-08

### Added
- **Custom CLI Provider**:
  - Added support for arbitrary, custom AI coding agent CLIs (e.g. `super-ai tell "<prompt>"`).
  - Configurable command argument templates using `{prompt}` placeholder (e.g. `tell {prompt}`, `run --query {prompt}`, or `{prompt}`).
  - Streamlined UI for custom agents: automatically hides model selectors and displays a clean custom agent indicator badge in the chat sidebar and status bar.
  - Seamless execution compatibility across Windows, WSL, and macOS/Linux.

## [3.5.2] - 2026-09-08

### Added
- **Multi-Turn Conversation Memory**:
  - Subsequent messages within a chat session now retain full context from prior user requests, attached note paths, and assistant responses across all supported providers (Google Antigravity, GitHub Copilot, and Pi Coding Agent).
  - Enables multi-turn workflows such as reviewing or revising note content in one turn and instructing the AI to write the output directly back to the active file in the next.

### Changed
- **Direct Note Context Framing**:
  - Updated note attachment prompt framing to concise syntax (`The context: "<path>":`), improving clarity and reducing token overhead.

## [3.5.1] - 2026-09-07

### Fixed
- **macOS GUI PATH Environment**:
  - Automatically resolved Homebrew and user binary search paths (`/opt/homebrew/bin`, `/usr/local/bin`, etc.) when Obsidian runs as a macOS GUI application, enabling seamless detection of `pi`, `node`, and other local AI CLI tools.
- **Dynamic Model Retrieval & Diagnostics**:
  - Replaced silent fallback responses with explicit status reporting; CLI discovery errors or missing tools now surface descriptive notice messages.
  - Resolved model selection resetting by validating existing selections against dynamically discovered models.
- **Pi Coding Agent Provider Support**:
  - Maintained provider-scoped model identifiers (`<provider>/<model>`) to eliminate namespace conflicts when querying or prompting Pi models.
  - Adjusted reasoning effort levels to match Pi CLI's supported thinking modes (`Off`, `Low`, `Medium`, `High`).

## [3.5.0] - 2026-09-06

### Added
- **Process Execution Disclaimer Modal & Setting**:
  - Added an interactive first-launch acknowledgement modal (`ProcessExecutionNoticeModal`) explicitly notifying users about local CLI process execution (`shell: false`) with zero third-party proxies.
  - Added a dedicated "Local process execution permission" toggle in plugin settings.

### Security
- **CLI Shell Metacharacter Sanitization & Validation**:
  - Added strict metacharacter rejection (`/[;&|`$<>]/.test(...)`) in `AgyCliService.sanitizeCliCommand` to guard against command injection or command chaining.
  - Added real-time input validation in settings to prevent saving commands with shell metacharacters.

### Fixed
- **Obsidian Linter Compliance (`obsidianmd/prefer-create-el`)**:
  - Replaced `createEl('div')` calls with Obsidian's dedicated `createDiv()` helper in empty state rendering.

## [3.4.0] - 2026-09-06

### Added
- **Native Obsidian View Actions**:
  - Registered view actions (`New session`, `Sidecar AI settings`) directly into Obsidian's native pane header bar.
- **Marketplace Visual Assets**:
  - Embedded hero interface screenshot into `README.md` for in-app Obsidian Marketplace discovery.

### Changed
- **Native Obsidian UI Polish**:
  - Refactored model switcher, quick action suggestion chips, and view components to strictly use native Obsidian design system tokens (`--background-modifier-form-field`, `--tag-radius`, `--interactive-accent`, `--font-ui-smaller`).
  - Replaced generic AI-style `sparkles` icon with Obsidian's native `sliders-horizontal` configuration icon.
  - Replaced status bar emoji with native `bot` Lucide icon.
  - Streamlined empty state to match native Obsidian sidebars (Backlinks / Search).
  - Stabilized settings section heading to "CLI configuration" across all AI providers.
- **Documentation Overhaul**:
  - Streamlined `README.md` for the Obsidian Marketplace directory and extracted manual/BRAT developer setup into `docs/DEVELOPMENT.md`.
  - Unified all AI provider documentation across repository manifests to strictly feature Google Antigravity, GitHub Copilot, and Pi Coding Agent.

### Fixed
- **Attached Note Context Badge**:
  - Formatted attached document badge to display the clean file basename instead of long absolute/vault paths.
  - Added native tooltip (`aria-label`) displaying the full path and enabled smooth ellipsis text truncation (`...`).
- **Settings Dropdown Text Clipping**:
  - Resolved baseline clipping of dropdown text across Obsidian themes by adjusting vertical padding and minimum height.

## [3.3.1] - 2026-09-06

### Changed
- **Obsidian 1.13+ Declarative Settings API**:
  - Implemented `getSettingDefinitions()` on `AntigravitySettingTab` to enable full settings search indexing in Obsidian 1.13.0+.
  - Migrated settings to declarative items and grouped controls.
- **Security & Permissions Disclosures**:
  - Added comprehensive security disclosures in `README.md` clarifying that `child_process.spawn` is used exclusively for executing local AI CLI binaries (`agy`, `copilot`, `pi`) and clipboard access is strictly write-only for user-initiated code copying.

## [3.3.0] - 2026-09-06

### Added
- **Pi Coding Agent (`pi`) Provider Support**:
  - Full native support for Pi Coding Agent CLI (`pi` / `@earendil-works/pi-coding-agent`).
  - Searchable model selection with reasoning thinking controls (`Off`, `Low`, `Medium`, `High`, `Max`).
  - Dynamic model discovery from local Pi CLI (`pi --list-models`).
  - Multi-platform execution support on Windows (`pi.cmd`), macOS, Linux, and WSL (`wsl pi`).
  - Closed-stdin stream handling to avoid waiting on piped input in CLI non-interactive mode.
  - Automated release descriptions extracting changelog entries directly into GitHub releases.

## [3.2.1] - 2026-09-06

### Changed
- **Obsidian 1.13+ Settings & UI Compliance**:
  - Replaced imperative `this.display()` refreshes with `this.update()` in settings tab.
  - Ensured all button callback handlers return `void` to eliminate unhandled promise warnings.
  - Formatted command titles and UI labels to sentence case.
  - Added `--generate-notes` to GitHub release workflow for automated release descriptions.

## [3.2.0] - 2026-09-06

### Changed
- **Linter & Style Polish**:
  - Set `minAppVersion` to `1.13.0` to fully support modern Obsidian APIs (including `ButtonComponent.setDestructive()`).
  - Removed redundant plugin title and "settings" from settings tab headings.
  - Renamed general settings heading to "Vault integration and display" to avoid generic "General" naming.
  - Replaced `createEl('span')` with `createSpan()`.
  - Replaced all `!important` in CSS with increased selector specificity.
  - Handled asynchronous operations in event handlers to avoid returning promises to void signatures.
  - Automated release pipeline with GitHub Artifact Attestations (`actions/attest@v4`).

## [3.1.0] - 2026-09-06

### Changed
- **Obsidian Community Review Compliance**:
  - Replaced direct style assignments with Obsidian's `setCssStyles`.
  - Upgraded settings headings to `Setting.setHeading()`.
  - Updated command names to remove redundant plugin name prefix.
  - Resolved all unhandled promises and popout-compatible `window.setTimeout()` calls.
  - Replaced `builtin-modules` with native Node.js `node:module` import.
  - Bumped `minAppVersion` to `1.0.0` for modern Obsidian API compatibility.

## [3.0.0] - 2026-09-06

### Changed
- **Official Rebranding to Sidecar AI**:
  - Plugin ID established as `sidecar-ai` and display name set to **Sidecar AI**, fully compliant with Obsidian Community Plugin guidelines.
  - Upgraded release version to `3.0.0`.

## [2.0.0] - 2026-09-04

### Added
- **Multi-Provider Architecture**:
  - Support for **Google Antigravity** (`agy`) and **GitHub Copilot** (`copilot`) side-by-side with zero API tokens needed.
  - Independent CLI configurations, WSL settings, extra flags, and active models per provider.
  - Built-in GitHub Copilot model catalog: `gpt-5.2`, `gpt-5`, `claude-3.7-sonnet` (with reasoning effort), `claude-3.5-sonnet`, `o1`, and `o3-mini`.
- **Unified Model & Effort Switcher**:
  - Replaced static select dropdowns with a unified, searchable fuzzy modal.
  - Seamless switch provider, model, and reasoning effort (`Low`, `Medium`, `High`) from the **Chat Toolbar**, the **Bottom Status Bar Widget**, or **Settings**.
  - All three UI locations stay synchronized in real time.
- **Provider & Model Attribution**:
  - Each assistant response displays the exact provider and model/effort used to generate that response.
- **Renamed to Obsichat**:
  - Renamed the plugin to **Obsichat** for a clean, provider-agnostic, and safe community presence.
- **Auto-Migration**:
  - Automatically migrates existing v1.0 user configurations to the multi-provider system upon upgrade.
