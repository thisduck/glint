function recordingMix(context, output) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -20;
  compressor.knee.value = 12;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.25;

  // Leave normal samples unchanged and round off transients before Opus encoding.
  const guard = context.createWaveShaper();
  guard.curve = Float32Array.from({ length: 2049 }, (_, i) => {
    const x = i / 1024 - 1;
    const excess = Math.abs(x) - 0.6;
    return excess <= 0 ? x : Math.sign(x) * (0.6 + 0.2 * Math.tanh(excess / 0.2));
  });
  guard.oversample = "2x";
  compressor.connect(guard);
  guard.connect(output);
  return compressor;
}

// Keep a single output track in MediaRecorder when an input disappears.
export async function openRecordingAudio(
  devices,
  preferred,
  onFallback,
  onFailure,
  { context = new AudioContext(), playback } = {},
) {
  const output = context.createMediaStreamDestination();
  const mix = recordingMix(context, output);
  let voice;
  let active = true;
  let input, source, systemSource;
  function releaseInput() {
    source?.disconnect();
    for (const track of input?.getTracks() || []) {
      track.onended = null;
      track.stop();
    }
  }
  function close() {
    if (!active) return;
    active = false;
    releaseInput();
    systemSource?.disconnect();
    output.stream.getTracks().forEach((track) => track.stop());
    context.close().catch(() => {});
  }
  async function attach(audio) {
    const stream = await devices.getUserMedia({ audio });
    if (!active) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    releaseInput();
    input = stream;
    const track = stream.getAudioTracks()[0];
    if (track?.readyState !== "live") throw Error("Microphone unavailable.");
    source = context.createMediaStreamSource(stream);
    source.connect(voice);
    track.onended = async () => {
      try {
        await attach(true);
        if (active) onFallback();
      } catch {
        if (active)
          onFailure(
            Error(
              "Recording stopped because the system microphone is unavailable.",
            ),
          );
      }
    };
  }
  try {
    await context.resume();
    if (playback) {
      systemSource = context.createMediaStreamSource(playback);
      systemSource.connect(mix);
    }
    if (preferred === null) return { track: output.stream.getAudioTracks()[0], close };
    voice = context.createBiquadFilter();
    voice.type = "highpass";
    voice.frequency.value = 75;
    voice.Q.value = -3;
    voice.connect(mix);
    if (preferred === "default") await attach(true);
    else {
      try {
        await attach({ deviceId: { exact: preferred } });
      } catch {
        await attach(true);
        onFallback();
      }
    }
    return { track: output.stream.getAudioTracks()[0], close };
  } catch (error) {
    close();
    if (preferred === null) throw error;
    throw Error(
      "Could not open a microphone. Check microphone access or turn the microphone off. " +
        error.message,
    );
  }
}
