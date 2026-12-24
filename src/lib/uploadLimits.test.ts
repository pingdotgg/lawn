import test from "node:test";
import assert from "node:assert/strict";
import {
  MEBIBYTE as SERVER_MEBIBYTE,
  assertVideoFileSizeAllowed,
  usesMultipartUpload,
} from "@convex/uploadLimits";
import {
  MEBIBYTE as CLIENT_MEBIBYTE,
  SINGLE_PUT_MAX_BYTES as CLIENT_SINGLE_PUT_MAX_BYTES,
  isFileTooLarge,
} from "@/lib/uploadLimits";

test("videos up to 75 GiB are allowed and larger ones are rejected", () => {
  const limit = 75 * 1024 ** 3;

  assert.equal(isFileTooLarge(limit), false);
  assert.doesNotThrow(() => assertVideoFileSizeAllowed(limit));
  assert.equal(isFileTooLarge(limit + 1), true);
  assert.throws(() => assertVideoFileSizeAllowed(limit + 1), /Maximum size is 75 GiB/);
});

test("client and server switch to multipart above 256 MiB", () => {
  const threshold = 256 * SERVER_MEBIBYTE;

  assert.equal(CLIENT_MEBIBYTE, SERVER_MEBIBYTE);
  assert.equal(CLIENT_SINGLE_PUT_MAX_BYTES, threshold);
  assert.equal(usesMultipartUpload(threshold), false);
  assert.equal(usesMultipartUpload(threshold + 1), true);
});
