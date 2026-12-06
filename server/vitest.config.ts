import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Las pruebas pesadas con sockets reales corren aparte: npm run test:ataque.
    exclude: ["test/ataque/**", "**/node_modules/**"],
    setupFiles: ["test/setup/puerto-real.ts", "test/setup/proceso-real.ts", "test/setup/teclado-real.ts", "test/setup/red-real.ts"],
    testTimeout: 10_000,
  },
});
