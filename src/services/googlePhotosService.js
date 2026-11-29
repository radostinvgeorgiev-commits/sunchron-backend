import { GoogleDriveError, googleFetch } from "./googleDriveService.js";

// Google Photos Picker API (photospicker.googleapis.com — already enabled):
// Lets the person pick specific photos from their own Google Photos library
// without granting broad access to all photos.

const PHOTOS_PICKER_API = "https://photospicker.googleapis.com/v1";

export async function createPhotosPickerSession(id, fetchImpl = fetch) {
  const response = await googleFetch(
    id,
    `${PHOTOS_PICKER_API}/sessions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
    fetchImpl,
    "Google Photos",
  );
  const data = await response.json();
  if (!data?.id || !data?.pickerUri) {
    throw new GoogleDriveError("Google Photos Picker не върна сесия.", 502, "GOOGLE_PHOTOS_SESSION_FAILED");
  }
  return {
    id: data.id,
    pickerUri: data.pickerUri,
    pollingConfig: data.pollingConfig || null,
  };
}

export async function listPhotosPickerItems(id, sessionId, fetchImpl = fetch) {
  const cleanId = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!cleanId || cleanId.length > 160) {
    throw new GoogleDriveError("Липсва сесия за Google Photos.", 400, "GOOGLE_PHOTOS_SESSION_INVALID");
  }
  const response = await googleFetch(
    id,
    `${PHOTOS_PICKER_API}/mediaItems?sessionId=${encodeURIComponent(cleanId)}&pageSize=25`,
    {},
    fetchImpl,
    "Google Photos",
  );
  const data = await response.json();
  return Array.isArray(data?.mediaItems)
    ? data.mediaItems.map((item) => ({
        id: item.id || "",
        type: item.type || "PHOTO",
        mimeType: item.mediaFile?.mimeType || "",
        filename: item.mediaFile?.filename || "",
        baseUrl: item.mediaFile?.baseUrl || "",
      }))
    : [];
}
