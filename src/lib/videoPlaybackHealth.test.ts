import assert from "node:assert/strict";
import test from "node:test";

import {
  createVideoPlaybackHealthState,
  markVideoPlaybackIssueReported,
  observeVideoPlayback,
  resetVideoPlaybackHealthWindow,
} from "./videoPlaybackHealth";

const playingSample = {
  mediaTime: 0,
  presentedFrames: 1,
  playing: true,
  seeking: false,
  buffering: false,
  visible: true,
};

test("allows a five-second opening hold before confirming a startup freeze", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 500, mediaTime: 0.5 }).state;
  const result = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 5_500,
    mediaTime: 5.5,
  });

  assert.equal(result.issueDetected, false);
  assert.equal(result.state.issueReported, false);
});

test("confirms a startup freeze after eight seconds of media-clock-only progress", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 500, mediaTime: 0.5 }).state;
  const result = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 8_500,
    mediaTime: 8.5,
  });

  assert.equal(result.issueDetected, true);
  assert.equal(result.state.issueReported, true);
});

test("healthy frame progress completes startup monitoring", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  const healthy = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 500,
    mediaTime: 0.5,
    presentedFrames: 2,
  });

  assert.equal(healthy.state.monitoringComplete, true);
});

for (const [name, gate] of [
  ["buffering", { buffering: true }],
  ["seeking", { seeking: true }],
  ["paused", { playing: false }],
  ["hidden", { visible: false }],
] as const) {
  test(`${name} playback resets and gates the startup freeze window`, () => {
    let state = createVideoPlaybackHealthState();
    state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
    state = observeVideoPlayback(state, { ...playingSample, nowMs: 500, mediaTime: 0.5 }).state;
    const gated = observeVideoPlayback(state, {
      ...playingSample,
      nowMs: 10_000,
      mediaTime: 10,
      ...gate,
    });

    assert.equal(gated.issueDetected, false);
    assert.equal(gated.state.frozenSinceMs, null);
  });
}

test("reports at most once until a new source state is created", () => {
  const reported = markVideoPlaybackIssueReported(createVideoPlaybackHealthState());
  const reset = resetVideoPlaybackHealthWindow(reported, 1, 1);
  const result = observeVideoPlayback(
    { ...reset, frozenSinceMs: 0 },
    { ...playingSample, nowMs: 10_000, mediaTime: 2 },
  );

  assert.equal(result.issueDetected, false);
  assert.equal(result.state.issueReported, true);
  assert.equal(createVideoPlaybackHealthState().issueReported, false);
});
