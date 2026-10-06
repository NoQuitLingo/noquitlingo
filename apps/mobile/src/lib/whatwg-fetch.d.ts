declare module "whatwg-fetch" {
  // The XHR-based implementation bundled with React Native. Its npm package
  // ships Flow declarations, not TypeScript declarations.
  export const fetch: typeof globalThis.fetch;
}
