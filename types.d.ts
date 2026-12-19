declare module 'troika-three-text' {
  export * from 'troika-types/packages/troika-three-text/dist/src/index';
}

declare module '*.jpg' {
  const src: string;
  export default src;
}

declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.webp' {
  const src: string;
  export default src;
}

declare module '*.css' {
  const src: string;
  export default src;
}

declare module '*?url' {
  const src: string;
  export default src;
}

declare module 'sql.js/dist/sql-wasm-inline.js' {
  import type { Config, SqlJsStatic } from 'sql.js';
  const initSqlJsInline: (config?: Config) => Promise<SqlJsStatic>;
  export default initSqlJsInline;
}

interface ImportMetaEnv {
  readonly VITE_SUPPORTER_CHECKOUT_URL?: string;
  readonly VITE_SERVER_CHECKOUT_ENABLED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  readonly snakeCityDesktop?: {
    readonly isElectron: boolean;
    readonly nativeWebview: boolean;
    readonly setStudyMode: (enabled: boolean) => Promise<boolean>;
    readonly installExtension: () => Promise<{
      readonly ok: boolean;
      readonly canceled?: boolean;
      readonly name?: string;
      readonly id?: string;
      readonly alreadyLoaded?: boolean;
      readonly error?: string;
    }>;
    readonly installExtensionPackage: () => Promise<{
      readonly ok: boolean;
      readonly canceled?: boolean;
      readonly name?: string;
      readonly id?: string;
      readonly alreadyLoaded?: boolean;
      readonly error?: string;
    }>;
    readonly installExtensionWebStore: (listingUrl: string) => Promise<{
      readonly ok: boolean;
      readonly canceled?: boolean;
      readonly name?: string;
      readonly id?: string;
      readonly alreadyLoaded?: boolean;
      readonly error?: string;
    }>;
    readonly listExtensions: () => Promise<ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly version: string;
    }>>;
    readonly removeExtension: (extensionId: string) => Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  };
}


