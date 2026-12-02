import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import {
  parseMigrationLine,
  verifyDocumentMigration,
} from "../src/services/documentMigrationService.js";
import { createCosmosDocumentStore } from "../src/services/cosmosDocumentStore.js";

async function readRows(file) {
  const rows = [];
  const input = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let number = 0;
  for await (const line of lines) {
    number++;
    if (!line.trim()) continue;
    rows.push(parseMigrationLine(line, number));
  }
  return rows;
}

export async function runImport({
  file,
  apply = false,
  env = process.env,
  store,
} = {}) {
  if (!file) throw new Error("Посочи input JSONL файл.");
  if (apply && env.ALLOW_COSMOS_IMPORT !== "on") {
    throw new Error(
      "Записването изисква изрично ALLOW_COSMOS_IMPORT=on.",
    );
  }
  const rows = await readRows(file);
  const targetStore =
    store ||
    createCosmosDocumentStore({
      env: { ...env, PERSISTENCE_BACKEND: "cosmos" },
    });
  const report = await verifyDocumentMigration({
    rows,
    targetStore,
    apply,
  });
  if (report.mismatched || report.errors.length) {
    throw Object.assign(new Error("Cosmos migration verification failed."), {
      code: "COSMOS_IMPORT_VERIFICATION_FAILED",
      report,
    });
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  const apply = process.argv.includes("--apply");
  try {
    const report = await runImport({ file, apply });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error(error.message);
    if (error.report) console.error(JSON.stringify(error.report, null, 2));
    process.exitCode = 1;
  }
}
