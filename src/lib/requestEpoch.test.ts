import assert from "node:assert/strict";
import test from "node:test";

import { createRequestEpoch } from "./requestEpoch";

test("context invalidation rejects a delayed mutation token", () => {
  const epoch = createRequestEpoch();
  const context = epoch.current();

  epoch.invalidate();

  assert.equal(epoch.isCurrent(context), false);
});
