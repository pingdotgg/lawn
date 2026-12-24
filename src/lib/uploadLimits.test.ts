import test from "node:test";
import assert from "node:assert/strict";
import { MEBIBYTE, assertVideoFileSizeAllowed, usesMultipartUpload } from "@convex/uploadLimits";
import { isFileTooLarge } from "@/lib/uploadLimits";

test("videos up to 75 GiB are allowed and larger ones are rejected", () => {
  const limit = 75 * 1024 ** 3;

  assert.equal(isFileTooLarge(limit), false);
  assert.doesNotThrow(() => assertVideoFileSizeAllowed(limit));
  assert.equal(isFileTooLarge(limit + 1), true);
  assert.throws(() => assertVideoFileSizeAllowed(limit + 1), /Maximum size is 75 GiB/);
});

test("uploads switch to multipart above 256 MiB", () => {
  const threshold = 256 * MEBIBYTE;

  assert.equal(usesMultipartUpload(threshold), false);
  assert.equal(usesMultipartUpload(threshold + 1), true);
});
