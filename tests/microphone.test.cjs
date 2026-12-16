const test = require("node:test");
const assert = require("node:assert/strict");
const { Store } = require("../src/store.cjs");

test("profiles remember independent microphone and mute settings after reopening", (t) => {
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "glint-mic-"),
  );
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, "library.sqlite");
  const store = new Store(file);
  store.setMicrophone(1, "headset", false);
  store.db.close();
  const reopened = new Store(file);
  assert.deepEqual(
    reopened.profiles().map((p) => [p.microphoneId, p.micEnabled]),
    [
      ["headset", 0],
      ["default", 1],
    ],
  );
  reopened.db.close();
});

for (const mode of ["unplugged", "missing", "system only"]) {
  const missing = mode === "missing";
  const systemOnly = mode === "system only";
  test(
    "recording audio with microphone " + mode,
    async () => {
      const { openRecordingAudio } = await import("../src/microphone.mjs");
      const calls = [];
      const makeStream = () => {
        const track = {
          readyState: "live",
          stop() {
            this.readyState = "ended";
          },
        };
        return { getAudioTracks: () => [track], getTracks: () => [track] };
      };
      const output = makeStream();
      const playback = makeStream();
      const connected = new Map();
      const node = (...params) => ({
        ...Object.fromEntries(params.map((key) => [key, {}])),
        connect(target) { this.target = target; },
      });
      const filter = node("frequency", "Q");
      const compressor = node("threshold", "knee", "ratio", "attack", "release");
      const guard = node();
      let input,
        closed = false,
        fallback = 0;
      const devices = {
        async getUserMedia({ audio }) {
          calls.push(audio);
          if (missing && audio !== true) throw Error("absent");
          return (input = makeStream());
        },
      };
      const context = {
        createMediaStreamDestination: () => ({ stream: output }),
        createBiquadFilter: () => filter,
        createDynamicsCompressor: () => compressor,
        createWaveShaper: () => guard,
        async resume() {},
        async close() {
          closed = true;
        },
        createMediaStreamSource: (stream) => ({
          connect(target) { connected.set(stream, target); },
          disconnect() { connected.delete(stream); },
        }),
      };
      const mic = await openRecordingAudio(
        devices,
        systemOnly ? null : "usb",
        () => fallback++,
        assert.fail,
        { context, playback },
      );
      if (systemOnly) {
        assert.deepEqual(calls, []);
        assert.equal(fallback, 0);
      } else {
        if (!missing) await input.getTracks()[0].onended();
        assert.deepEqual(calls, [{ deviceId: { exact: "usb" } }, true]);
        assert.equal(fallback, 1);
        assert.equal(connected.get(input), filter);
        assert.equal(filter.type, "highpass");
        assert.equal(filter.target, compressor);
      }
      assert.equal(mic.track, output.getTracks()[0]);
      assert.equal(connected.get(playback), compressor);
      assert.equal(compressor.target, guard);
      assert.equal(guard.target.stream, output);
      const curve = guard.curve;
      assert.ok(Math.max(...curve) < 0.8 && Math.min(...curve) > -0.8);
      assert.equal(curve[(curve.length - 1) / 4], -0.5);
      assert.equal(curve[3 * (curve.length - 1) / 4], 0.5);
      mic.close();
      assert.equal(connected.size, 0);
      assert.equal(playback.getAudioTracks()[0].readyState, "live");
      if (!systemOnly) assert.equal(input.getTracks()[0].readyState, "ended");
      assert.equal(closed, true);
    },
  );
}
