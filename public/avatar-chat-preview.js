(() => {
  if (new URLSearchParams(location.search).get("avatar-preview") !== "1") return;
  document.documentElement.dataset.avatarPreview = "true";
  // This link still keeps its simplified layout. Ordinary and preview chat
  // both use the same server-side avatar conversation now.
  globalThis.NovariumAvatarPreview = true;
})();
