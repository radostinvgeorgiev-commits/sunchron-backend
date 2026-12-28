"""Real Chromium tests; run manually, not from a production worker or route."""
import hashlib
import os
import unittest

from playwright.sync_api import sync_playwright
from synthetic_browser_worker import (
    ACCOUNTS, FIXTURE_ID, JobDenied, run_fixture_job,
)


def job(account="fixture-a", action="click_save"):
    return {"fixture": FIXTURE_ID, "account": account, "action": action}


class SyntheticBrowserWorkerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        try:
            # The path is provided by the test operator, never by a job.
            # Do not silently downgrade the browser sandbox.
            cls.browser = cls.playwright.chromium.launch(
                executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None,
                headless=True,
                chromium_sandbox=True,
            )
        except BaseException:
            cls.playwright.stop()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def test_real_click_read_and_screenshot(self):
        result = run_fixture_job(self.browser, job())
        self.assertEqual(result.status, "completed")
        self.assertEqual(result.prior_value, "empty")
        self.assertEqual(result.observed_value, ACCOUNTS["fixture-a"])
        self.assertEqual(result.blocked_requests, 0)
        self.assertEqual(hashlib.sha256(result.screenshot).hexdigest(), result.sha256)
        self.assertTrue(result.screenshot.startswith(b"\x89PNG\r\n\x1a\n"))

    def test_context_isolated_from_other_account_and_previous_run(self):
        a = run_fixture_job(self.browser, job("fixture-a"))
        b = run_fixture_job(self.browser, job("fixture-b", "read"))
        self.assertEqual(b.prior_value, "empty")
        self.assertEqual(b.observed_value, "empty")
        self.assertNotEqual(b.observed_value, a.observed_value)
        b_write = run_fixture_job(self.browser, job("fixture-b"))
        self.assertEqual(b_write.observed_value, ACCOUNTS["fixture-b"])
        a_again = run_fixture_job(self.browser, job("fixture-a", "read"))
        self.assertEqual(a_again.observed_value, "empty")

    def test_unknown_url_and_action_rejected_without_browser_context(self):
        cases = [
            {**job(), "url": "https://forbidden-fixture.invalid/"},
            {**job(), "action": "evaluate"},
            {**job(), "action": "shell"},
            {**job(), "action": []},
            {**job(), "account": "real-account"},
            {**job(), "fixture": "https://forbidden-fixture.invalid/"},
        ]
        for denied in cases:
            with self.subTest(denied=denied), self.assertRaises(JobDenied):
                # If validation creates a context first, this object fails.
                run_fixture_job(None, denied)

    def test_fixed_prohibited_navigation_intercepted_and_no_success_artifact(self):
        result = run_fixture_job(self.browser, job(action="probe_blocked_link"))
        self.assertEqual(result.status, "denied")
        self.assertGreaterEqual(result.blocked_requests, 1)
        self.assertIsNone(result.screenshot)
        self.assertIsNone(result.sha256)
        # A denial closes its context and doesn't contaminate a future job.
        self.assertEqual(run_fixture_job(self.browser, job(action="read")).prior_value, "empty")


if __name__ == "__main__":
    unittest.main()
