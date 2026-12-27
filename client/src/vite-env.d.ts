/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_WS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize(config: Record<string, unknown>): void;
          renderButton(parent: HTMLElement, options: Record<string, unknown>): void;
        };
      };
    };
    SpeechRecognition?: any;
    webkitSpeechRecognition?: any;
  }
}

export {};
