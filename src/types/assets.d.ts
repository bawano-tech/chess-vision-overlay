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
