import { setIcon } from 'obsidian';
import { AiChatPluginSettings } from '../types';
import {
	DictationService,
	insertTextAtCursor,
	isDictationEnabled,
	resolveDictationMode
} from '../services/DictationService';

export type DictationState = 'idle' | 'recording' | 'transcribing';

export interface DictationControllerDeps {
	getSettings: () => AiChatPluginSettings;
	getInputEl: () => HTMLTextAreaElement | undefined;
	getMicBtnEl: () => HTMLButtonElement | undefined;
	notify: (message: string, durationMs?: number) => void;
	dictationService?: DictationService;
}

export class DictationController {
	private dictationService: DictationService;
	private dictationState: DictationState = 'idle';
	private mediaRecorder: MediaRecorder | null = null;
	private mediaStream: MediaStream | null = null;
	private recordedChunks: Blob[] = [];

	constructor(private deps: DictationControllerDeps) {
		this.dictationService = deps.dictationService ?? new DictationService();
	}

	public getState(): DictationState {
		return this.dictationState;
	}

	public updateVisibility(): void {
		const micBtnEl = this.deps.getMicBtnEl();
		if (!micBtnEl) return;
		const enabled = isDictationEnabled(this.deps.getSettings());
		micBtnEl.toggleClass('agy-hidden', !enabled);
	}

	private setMicButtonState(state: DictationState): void {
		this.dictationState = state;
		const micBtnEl = this.deps.getMicBtnEl();
		if (!micBtnEl) return;

		micBtnEl.removeClass('is-recording', 'is-transcribing');
		micBtnEl.removeAttribute('disabled');

		if (state === 'recording') {
			micBtnEl.addClass('is-recording');
			micBtnEl.setAttribute('aria-label', 'Stop recording and transcribe');
			setIcon(micBtnEl, 'square');
		} else if (state === 'transcribing') {
			micBtnEl.addClass('is-transcribing');
			micBtnEl.setAttribute('disabled', 'true');
			micBtnEl.setAttribute('aria-label', 'Transcribing audio...');
			setIcon(micBtnEl, 'loader');
		} else {
			micBtnEl.setAttribute('aria-label', 'Dictate prompt');
			setIcon(micBtnEl, 'mic');
		}
	}

	public cleanupMediaRecorder(): void {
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

	public async handleMicClick(): Promise<void> {
		if (this.dictationState === 'transcribing') {
			return;
		}

		const settings = this.deps.getSettings();
		const mode = resolveDictationMode(settings);
		const inputEl = this.deps.getInputEl();

		if (mode === 'os') {
			if (this.dictationState === 'recording') {
				await this.dictationService.stopOsDictation();
				this.setMicButtonState('idle');
				inputEl?.focus();
				return;
			}

			inputEl?.focus();
			const result = await this.dictationService.triggerOsDictation();
			if (result.triggered) {
				this.setMicButtonState('recording');
			} else if (result.message) {
				this.deps.notify(result.message, 4500);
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
		const settings = this.deps.getSettings();
		if (!settings.sttCliCommand?.trim()) {
			this.deps.notify('Please configure a local STT CLI command in Sidecar AI settings, or switch dictation mode to OS dictation.');
			return;
		}

		if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function' || typeof MediaRecorder === 'undefined') {
			this.deps.notify('Microphone recording is not available in this environment.');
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
			this.deps.notify(`Could not start microphone recording: ${message}`);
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
				this.deps.notify('No audio was captured.');
				return;
			}

			const arrayBuffer = await audioBlob.arrayBuffer();
			const ext = audioBlob.type.includes('wav') ? 'wav' : 'webm';
			const transcript = await this.dictationService.transcribeBuffer(arrayBuffer, ext, this.deps.getSettings());

			if (!transcript) {
				this.deps.notify('Speech-to-text returned empty output.');
				return;
			}

			const inputEl = this.deps.getInputEl();
			if (inputEl) {
				const { nextValue, nextCursorPos } = insertTextAtCursor(inputEl, transcript);
				inputEl.value = nextValue;
				inputEl.selectionStart = nextCursorPos;
				inputEl.selectionEnd = nextCursorPos;
				inputEl.dispatchEvent(new Event('input'));
				inputEl.focus();
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			this.deps.notify(`Transcription failed: ${message}`);
		} finally {
			this.cleanupMediaRecorder();
			this.setMicButtonState('idle');
		}
	}

	public dispose(): void {
		if (this.dictationState === 'recording' && resolveDictationMode(this.deps.getSettings()) === 'os') {
			void this.dictationService.stopOsDictation();
		}
		this.cleanupMediaRecorder();
		this.dictationService.abort();
		this.setMicButtonState('idle');
	}
}
