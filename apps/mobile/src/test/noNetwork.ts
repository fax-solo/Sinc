/** Tests never reach real services; a test that needs an answer stubs fetch. */
globalThis.fetch = ((input: unknown) =>
  Promise.reject(new Error(`No network in tests: ${String(input)}`))) as typeof fetch;
