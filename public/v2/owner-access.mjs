// novariumai.com is the clean site for customers: the owner's tools above
// are shown only on the work center, cloudaicore.com, and on a local copy
// (РАДКО, 14.12.2026).
export function isCustomerSite(hostname = globalThis.location?.hostname) {
  return /^(?:www\.)?novariumai\.com\.?$/iu.test(String(hostname || ""));
}

export function isWorkCenterSite(hostname = globalThis.location?.hostname) {
  return /^(?:(?:www\.)?cloudaicore\.com|localhost|127\.0\.0\.1|\[::1\])\.?$/iu.test(String(hostname || ""));
}

export function ownerAllowed() {
  const button = document.getElementById("projectsMenuBtn");
  return isWorkCenterSite() && document.body.dataset.userRole === "owner"
    && !document.getElementById("appShell")?.hidden && button?.hidden === false;
}

