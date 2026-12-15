import test from "node:test";
import assert from "node:assert/strict";
import { extractPullRequestNumber } from "../src/tools/capabilityEngine.js";

test("the avatar finds the PR number in his plain words, Latin letters too", () => {
  for (const [typed, number] of [
    ["slei PR 885", 885],
    ["sliv pr 12", 12],
    ["слей PR #885", 885],
    ["слеи пр 885", 885],
    ["merge #7", 7],
    ["slei 885", 885],
    ["Слей pull request 44", 44],
  ]) {
    assert.equal(extractPullRequestNumber(typed), number, typed);
  }
  for (const typed of ["kakvo e PR 885", "покажи PR 885", ""]) {
    assert.equal(extractPullRequestNumber(typed), null, typed);
  }
});
