/// <reference types="vitest/jsdom" />

// Vitest 3 keeps Node's storage globals when present. Use this jsdom window's accessors.
if (typeof jsdom !== "undefined") {
  for (const key of ["localStorage", "sessionStorage"]) {
    Object.defineProperty(globalThis, key, Object.getOwnPropertyDescriptor(jsdom.window, key)!);
  }
}
