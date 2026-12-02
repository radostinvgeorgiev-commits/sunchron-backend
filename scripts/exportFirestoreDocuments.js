import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { exportFirestoreDocuments } from "../src/services/firestoreExportService.js";

function argument(name) {
  const prefix = `--${name}=`;
  return process.argv.find((item) => item.startsWith(prefix))?.slice(prefix.length);
}

export async function runExport({
  output,
  collections,
  env = process.env,
  fetchImpl,
  tokenProvider,
} = {}) {
  if (!output) throw new Error("Посочи --output=export.jsonl.");
  const stream = createWriteStream(output, { flags: "wx", encoding: "utf8" });
  try {
    const report = await exportFirestoreDocuments({
      env,
      fetchImpl,
      tokenProvider,
      collections,
      onDocument: async (row) => {
        if (!stream.write(`${JSON.stringify(row)}\n`)) {
          await once(stream, "drain");
        }
      },
    });
    stream.end();
    await finished(stream);
    return report;
  } catch (error) {
    stream.destroy();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await runExport({
      output: argument("output"),
      collections: argument("collections")
        ?.split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
