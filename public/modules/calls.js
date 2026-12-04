/**
 * Чист модул за WebRTC видео/аудио разговори с превод.
 * Субтитри първо, TTS по избор, fallback към само аудио.
 */
export async function getIceServers(fetchImpl = fetch) {
  const res = await fetchImpl("/api/dm/ice-servers", { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) return [{ urls: "stun:stun.l.google.com:19302" }];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.iceServers) ? data.iceServers : [{ urls: "stun:stun.l.google.com:19302" }];
}

export function createPeerConnection(iceServers, { onTrack, onIceCandidate } = {}) {
  if (typeof RTCPeerConnection === "undefined") {
    throw new Error("WebRTC not available");
  }
  const pc = new RTCPeerConnection({ iceServers });
  if (typeof onTrack === "function") pc.ontrack = onTrack;
  if (typeof onIceCandidate === "function") pc.onicecandidate = onIceCandidate;
  return pc;
}

export async function startCall({ roomId, peer, audioOnly = false, fetchImpl = fetch } = {}) {
  if (!roomId) throw new Error("roomId required");
  const iceServers = await getIceServers(fetchImpl);
  const pc = createPeerConnection(iceServers);
  return {
    roomId,
    peer: peer || null,
    audioOnly: Boolean(audioOnly),
    pc,
    captionsEnabled: true,
    ttsEnabled: false,
  };
}

export function renderCaption(text) {
  const safe = String(text || "").replace(/[<>&]/g, (c) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;"
  }[c]));
  return `<div class="caption" aria-live="polite">${safe}</div>`;
}
