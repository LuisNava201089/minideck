import { defineConfig } from "vitest/config";

// npm run test:ataque: ataques y carga con sockets reales. Tardan minutos.
export default defineConfig({
  test: {
    include: ["test/ataque/**/*.test.ts"],
    setupFiles: ["test/setup/puerto-real.ts", "test/setup/proceso-real.ts", "test/setup/teclado-real.ts"],
    testTimeout: 300_000,
  },
});
