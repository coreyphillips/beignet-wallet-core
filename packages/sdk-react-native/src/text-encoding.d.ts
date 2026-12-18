declare module "text-encoding" {
  const encoding: {
    TextDecoder: typeof globalThis.TextDecoder;
    TextEncoder: typeof globalThis.TextEncoder;
  };
  export default encoding;
}
