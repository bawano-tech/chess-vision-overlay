declare module '*.wasm?url' {
  const src: string;
  export default src;
}

interface ImportMetaEnv {
  readonly VITE_BENCH?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '*.css?inline' {
  const css: string;
  export default css;
}

interface ImportMetaEnv {
  readonly VITE_BENCH_OVERLAY: string;
}
