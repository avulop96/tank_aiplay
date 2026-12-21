// Security policy: credentials are intentionally never persisted.
export const CredentialPolicy = Object.freeze({
  persistence: "memory-only",
  clearOnPageExit: true,
  neverWriteToLocalStorage: true,
  neverWriteToIndexedDB: true,
  neverIncludeInLogs: true
});
