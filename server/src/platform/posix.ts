import { writeFileSync } from "node:fs";

/** macOS y Linux: el archivo nace con modo 0600 (solo el dueño lee y escribe). */
export function writeOwnerOnlyFile(file: string, data: string): void {
  writeFileSync(file, data, { mode: 0o600, flag: "wx" });
}
