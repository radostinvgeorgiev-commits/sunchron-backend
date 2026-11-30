(() => {
  // The gateway alone may frame external HTTPS pages. The app itself keeps
  // its existing frame policy. Never share the app's origin with framed JS.
  const frame = document.getElementById("nvWebContent");
  const address = new URLSearchParams(location.hash.slice(1)).get("address");
  if (!address) return;
  try {
    const url = new URL(address);
    if (url.origin === location.origin) {
      if (url.pathname !== "/" || url.search || url.hash) return;
      frame.setAttribute("sandbox", "");
    } else if (url.protocol !== "https:" || url.username || url.password ||
               url.port || !/\.[a-z]{2,}$/i.test(url.hostname) ||
               /\.(?:localhost|local|internal|test|example|invalid|lan|home|arpa)$/i.test(url.hostname)) return;
    frame.src = url.href;
    frame.hidden = false;
  } catch {}
})();
