"""Local-only virtual browser experiment. No production dispatch or network API.

Only fixed synthetic fixture jobs are supported. Playwright interception is a
fixture guard, not a production network sandbox or an OS tenant boundary.
"""
from dataclasses import dataclass
from hashlib import sha256
from html import escape

from playwright.sync_api import Browser, Error

FIXTURE_URL = "https://novarium-fixture.invalid/index.html"
BLOCKED_URL = "https://forbidden-fixture.invalid/not-allowed"
FIXTURE_ID = "task-fixture-v1"
ACCOUNTS = {
    "fixture-a": "Synthetic account A",
    "fixture-b": "Synthetic account B",
}
ACTIONS = frozenset({"read", "click_save", "probe_blocked_link"})


class JobDenied(ValueError):
    """The closed synthetic worker rejects an out-of-contract job."""


@dataclass(frozen=True)
class Evidence:
    status: str
    account: str
    action: str
    prior_value: str
    observed_value: str
    blocked_requests: int
    screenshot: bytes | None
    sha256: str | None


def _validate(job: dict) -> tuple[str, str]:
    if not isinstance(job, dict) or set(job) != {"fixture", "account", "action"}:
        raise JobDenied("Unknown job fields; URLs, scripts, selectors and credentials are denied.")
    if job["fixture"] != FIXTURE_ID:
        raise JobDenied("Unknown fixture.")
    account, action = job["account"], job["action"]
    if not isinstance(account, str) or account not in ACCOUNTS:
        raise JobDenied("Unknown synthetic account.")
    if not isinstance(action, str) or action not in ACTIONS:
        raise JobDenied("Unsupported action.")
    return account, action


def _fixture(account: str) -> str:
    # Only the constant labels above become fixture data; no arbitrary HTML.
    label = escape(ACCOUNTS[account])
    return f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Local fixture</title>
<h1>Virtual workspace fixture</h1>
<p id="account">{label}</p>
<p id="observed"></p><button id="save">Save synthetic label</button>
<a id="blocked" href="{BLOCKED_URL}">Synthetic prohibited navigation probe</a>
<script>
const observed = document.querySelector('#observed');
const render = () => {{ observed.textContent = localStorage.getItem('saved-label') || 'empty'; }};
render();
document.querySelector('#save').addEventListener('click', () => {{
    localStorage.setItem('saved-label', document.querySelector('#account').textContent);
    render();
}});
</script></html>"""


def run_fixture_job(browser: Browser, job: dict) -> Evidence:
    """Strictly bounded local proof: one fixed fixture and at most one action."""
    account, action = _validate(job)
    context = browser.new_context(
        viewport={"width": 720, "height": 400},
        accept_downloads=False,
        service_workers="block",
    )
    blocked = []
    try:
        # No request is continued to the network. The only approved document
        # is fulfilled in-process. Redirects, subresources and every other
        # request are aborted even if initiated by the fixture.
        def intercept(route):
            request = route.request
            if (
                request.method == "GET"
                and request.url == FIXTURE_URL
                and request.is_navigation_request()
                and request.resource_type == "document"
                and request.frame.parent_frame is None
            ):
                route.fulfill(
                    status=200,
                    content_type="text/html; charset=utf-8",
                    headers={
                        "Cache-Control": "no-store",
                        "Content-Security-Policy": (
                            "default-src 'none'; script-src 'unsafe-inline'; "
                            "connect-src 'none'; form-action 'none'; base-uri 'none'"
                        ),
                    },
                    body=_fixture(account),
                )
            else:
                blocked.append(request.url)
                route.abort("blockedbyclient")

        context.route("**/*", intercept)
        # WebSocket traffic has its own Playwright interception. The first
        # fixture has no networking JS but deny attempts independently.
        def deny_socket(socket):
            blocked.append(socket.url)
            socket.close(code=1008, reason="Network denied in fixture")
        context.route_web_socket("**/*", deny_socket)
        page = context.new_page()
        page.set_default_timeout(5000)
        page.set_default_navigation_timeout(5000)
        page.goto(FIXTURE_URL, wait_until="domcontentloaded")
        observed = page.locator("#observed")
        prior = observed.inner_text()
        if prior != "empty":
            raise RuntimeError("Unexpected existing state in a fresh browser context.")
        if action == "probe_blocked_link":
            try:
                page.locator("#blocked").click()
            except Error:
                # A browser-side error alone is not proof of enforcement.
                pass
            if BLOCKED_URL not in blocked:
                raise RuntimeError("Prohibited navigation was not intercepted.")
            return Evidence("denied", account, action, prior, "", len(blocked), None, None)
        if action == "click_save":
            page.locator("#save").click()
        value = observed.inner_text()
        expected = ACCOUNTS[account] if action == "click_save" else "empty"
        if value != expected:
            raise RuntimeError("DOM verification did not match the fixed synthetic action.")
        if blocked:
            raise RuntimeError("Unexpected network attempt in fixture.")
        image = page.screenshot(type="png", timeout=5000)
        if not image.startswith(b"\x89PNG\r\n\x1a\n") or len(image) > 1024 * 1024:
            raise RuntimeError("Invalid fixture evidence artifact.")
        return Evidence("completed", account, action, prior, value, len(blocked), image, sha256(image).hexdigest())
    finally:
        context.close()
