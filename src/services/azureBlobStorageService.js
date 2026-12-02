import { createHash } from "node:crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";

const DEFAULT_CONTAINER = "novarium-files";
const MAX_OBJECT_BYTES = 50 * 1024 * 1024;

function configurationError(message, code = "AZURE_BLOB_NOT_CONFIGURED") {
  const error = new Error(message);
  error.code = code;
  error.status = 503;
  return error;
}

export function isAzureBlobStorageConfigured(env = process.env) {
  try {
    const url = new URL(String(env.AZURE_STORAGE_ACCOUNT_URL || ""));
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(".blob.core.windows.net")
    );
  } catch {
    return false;
  }
}

function ownerSegment(ownerId) {
  const owner = String(ownerId || "").trim();
  if (!owner) throw configurationError("Липсва собственик на файла.", "AZURE_BLOB_OWNER_REQUIRED");
  return createHash("sha256").update(owner).digest("hex");
}

function safeObjectId(value) {
  const id = String(value || "").trim();
  if (
    !id ||
    id.length > 500 ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(id) ||
    id.split("/").some((part) => part === ".." || part === ".")
  ) {
    throw configurationError("Невалиден идентификатор на файл.", "AZURE_BLOB_ID_INVALID");
  }
  return id;
}

function bodyBytes(body) {
  const bytes =
    Buffer.isBuffer(body)
      ? body
      : typeof body === "string"
        ? Buffer.from(body)
        : body instanceof Uint8Array
          ? Buffer.from(body)
          : null;
  if (!bytes?.length || bytes.length > MAX_OBJECT_BYTES) {
    throw configurationError(
      "Файлът е празен или е по-голям от 50 MB.",
      "AZURE_BLOB_SIZE_INVALID",
    );
  }
  return bytes;
}

export function createAzureBlobStorageService({
  env = process.env,
  credential,
  client,
  containerName = env.AZURE_STORAGE_CONTAINER || DEFAULT_CONTAINER,
} = {}) {
  if (!client && !isAzureBlobStorageConfigured(env)) {
    throw configurationError();
  }
  const accountUrl = String(env.AZURE_STORAGE_ACCOUNT_URL || "").replace(
    /\/+$/u,
    "",
  );
  const safeContainer = String(containerName || "").trim();
  if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/u.test(safeContainer)) {
    throw configurationError("Невалиден Azure Blob container.");
  }
  const blobClient =
    client ||
    new BlobServiceClient(
      accountUrl,
      credential || new DefaultAzureCredential(),
    );
  const container = blobClient.getContainerClient(safeContainer);
  const blobName = (ownerId, objectId) =>
    `${ownerSegment(ownerId)}/${safeObjectId(objectId)}`;

  async function put(ownerId, objectId, body, options = {}) {
    const bytes = bodyBytes(body);
    const blob = container.getBlockBlobClient(blobName(ownerId, objectId));
    try {
      const response = await blob.uploadData(bytes, {
        blobHTTPHeaders: {
          blobContentType:
            String(options.contentType || "application/octet-stream").slice(
              0,
              200,
            ),
        },
        metadata: {
          owner: ownerSegment(ownerId),
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      });
      return {
        objectId: safeObjectId(objectId),
        bytes: bytes.length,
        etag: response.etag || "",
      };
    } catch (cause) {
      const error = configurationError(
        "Файлът не може да бъде записан в Azure Blob Storage.",
        "AZURE_BLOB_WRITE_FAILED",
      );
      error.cause = cause;
      throw error;
    }
  }

  async function get(ownerId, objectId) {
    try {
      const response = await container
        .getBlockBlobClient(blobName(ownerId, objectId))
        .downloadToBuffer();
      return Buffer.from(response);
    } catch (cause) {
      if (Number(cause?.statusCode) === 404) return null;
      const error = configurationError(
        "Файлът не може да бъде прочетен от Azure Blob Storage.",
        "AZURE_BLOB_READ_FAILED",
      );
      error.cause = cause;
      throw error;
    }
  }

  async function remove(ownerId, objectId) {
    try {
      await container
        .getBlockBlobClient(blobName(ownerId, objectId))
        .deleteIfExists();
      return true;
    } catch (cause) {
      const error = configurationError(
        "Файлът не може да бъде изтрит от Azure Blob Storage.",
        "AZURE_BLOB_DELETE_FAILED",
      );
      error.cause = cause;
      throw error;
    }
  }

  return { put, get, remove };
}

let defaultService;
export function getAzureBlobStorageService() {
  return (defaultService ||= createAzureBlobStorageService());
}
