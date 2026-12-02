import { createHash } from "node:crypto";

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortValue(item)]),
    );
  }
  return value;
}

export function documentChecksum(data) {
  return createHash("sha256")
    .update(JSON.stringify(sortValue(data)))
    .digest("hex");
}

export function parseMigrationLine(line, lineNumber) {
  let row;
  try {
    row = JSON.parse(String(line || ""));
  } catch {
    throw new Error(`JSONL ред ${lineNumber}: невалиден JSON.`);
  }
  if (
    !row ||
    typeof row.collection !== "string" ||
    !row.collection.trim() ||
    (typeof row.id !== "string" && typeof row.id !== "number") ||
    !Object.hasOwn(row, "data")
  ) {
    throw new Error(
      `JSONL ред ${lineNumber}: изисква collection, id и data.`,
    );
  }
  const normalized = {
    collection: row.collection.trim(),
    id: String(row.id),
    data: row.data,
  };
  if (normalized.id.length > 500 || !normalized.id) {
    throw new Error(`JSONL ред ${lineNumber}: невалиден document id.`);
  }
  const checksum = documentChecksum(normalized.data);
  if (row.checksum && row.checksum !== checksum) {
    throw new Error(`JSONL ред ${lineNumber}: source checksum не съвпада.`);
  }
  return { ...normalized, checksum };
}

export async function verifyDocumentMigration({
  rows,
  sourceStore,
  targetStore,
  apply = false,
}) {
  if (!targetStore?.get || !targetStore?.set) {
    throw new Error("Липсва target document store.");
  }
  const report = {
    inspected: 0,
    imported: 0,
    identical: 0,
    missing: 0,
    mismatched: 0,
    errors: [],
  };
  for (const row of rows) {
    report.inspected++;
    const source =
      sourceStore && (await sourceStore.get(row.collection, row.id))?.data;
    const effective = source === undefined ? row.data : source;
    const target = await targetStore.get(row.collection, row.id);
    if (target) {
      if (documentChecksum(target.data) === documentChecksum(effective)) {
        report.identical++;
      } else {
        report.mismatched++;
        report.errors.push(
          `${row.collection}/${row.id}: target checksum mismatch`,
        );
      }
      continue;
    }
    report.missing++;
    if (!apply) continue;
    try {
      await targetStore.set(row.collection, row.id, effective, {
        createOnly: true,
      });
      report.imported++;
    } catch (error) {
      const afterConflict = await targetStore.get(row.collection, row.id);
      if (
        afterConflict &&
        documentChecksum(afterConflict.data) === documentChecksum(effective)
      ) {
        report.identical++;
      } else {
        report.errors.push(
          `${row.collection}/${row.id}: ${
            error?.code || "TARGET_WRITE_FAILED"
          }`,
        );
      }
    }
  }
  return report;
}
