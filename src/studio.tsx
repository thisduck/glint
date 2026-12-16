import React, { useEffect, useState, useRef } from "react";
import { ChoiceSelect } from "./components/ui/controls";

import { SetupSwitch } from "./components/ui/setup-switch";
import {
  AppWindow,
  Camera,
  ChevronDown,
  ChevronRight,
  Circle,
  Folder,
  HardDrive,
  Mic,
  Monitor,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import { RecordingLibrary } from "./recording-library";
import { RecordingPage } from "./recording-page";
import {
  saveCaptureSwitch,
  loadCameraFrame,
  saveCameraFrame,
} from "./capture-preferences.mjs";
import { bubbleBounds, cameraComposition } from "./camera.mjs";
import { qualityPresets, saveCaptureQuality, cameraConstraints, readCaptureQuality, recorderOptions, screenConstraints } from "./capture-quality.mjs";
import { openRecordingAudio } from "./microphone.mjs";
import { SourcePicker, qualityLabels, type CaptureSource, type CaptureQuality, type QualityKey } from "./source-picker";
const api = window.desk;
export function Studio({ profile, profiles, onProfile, refreshProfile, lock, fail, error = "" }) {
  const [source, choose] = useState<CaptureSource | null>(null);
  const [audioRetry, setAudioRetry] = useState<CaptureSource | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const audioKey = "glint.profile." + profile.id + ".systemAudio";
  const [systemAudio, setAudio] = useState(() => localStorage.getItem(audioKey) === "true");
  function setSystemAudio(enabled: boolean) {
    localStorage.setItem(audioKey, String(enabled));
    setAudio(enabled);
  }
  const [quality, setQuality] = useState<CaptureQuality>(() => readCaptureQuality(localStorage, profile.id));
  function updateQuality(kind: "screen" | "camera", value: QualityKey) {
    const next = { ...quality, [kind]: value };
    setQuality(next);
    saveCaptureQuality(localStorage, profile.id, next);
  }
  const showToolbar = Boolean(profile.toolbarEnabled);
  const cameraEnabled = Boolean(profile.cameraEnabled);
  const mic = Boolean(profile.micEnabled);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const deviceRevision = useRef(0);
  async function listInputs() {
    const revision = ++deviceRevision.current;
    const list = await navigator.mediaDevices.enumerateDevices();
    if (revision === deviceRevision.current)
      setDevices(
        list.filter(
          (d) =>
            d.kind === "audioinput" &&
            d.deviceId &&
            !["default", "communications"].includes(d.deviceId),
        ),
      );
  }
  useEffect(() => {
    const update = () => listInputs().catch(() => {});
    update();
    navigator.mediaDevices.addEventListener("devicechange", update);
    return () => {
      deviceRevision.current++;
      navigator.mediaDevices.removeEventListener("devicechange", update);
    };
  }, []);
  function saveMic(device, enabled) {
    return action("Saving microphone…", async () => {
      await api.setMicrophone(profile.id, device, enabled);
      await refreshProfile();
    });
  }
  function chooseMic(id) {
    if (id !== "show-inputs") return saveMic(id, mic);
    return action("Finding microphones…", async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      try {
        await listInputs();
      } finally {
        stream.getTracks().forEach((t) => t.stop());
      }
    });
  }
  const [phase, setPhase] = useState("idle"),
    [videos, setVideos] = useState([]),
    [preview, setPreview] = useState(
      () => sessionStorage.getItem("glint.openRecording." + profile.id) || "",
    );
  function play(id: string) {
    sessionStorage.setItem("glint.openRecording." + profile.id, id);
    setPreview(id);
  }
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [destinationOpen, setDestinationOpen] = useState(false);
  const [managing, manage] = useState(false);
  const [removing, remove] = useState("");
  const [destinationMessage, setDestinationMessage] = useState("");
  const [destinationError, setDestinationError] = useState("");
  const [accounts, setAccounts] = useState([]),
    [busy, setBusy] = useState(""),
    [notice, setNotice] = useState("");
  useEffect(() => {
    Promise.all([api.driveConfigured(), api.accounts()])
      .then(([ready, rows]) => {
        setAccounts(rows);
        setConfigured(ready);
      })
      .catch((e) => setDestinationError(e.message));
  }, []);
  async function action(label, fn) {
    setBusy(label);
    lock(true);
    fail("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      await leaveSetup();
      fail(e.message);
    } finally {
      setBusy("");
      lock(false);
    }
  }
  async function saveDestination(label, fn, confirmation) {
    setDestinationMessage(label);
    setDestinationError("");
    await action(label, async () => {
      try {
        await fn();
        await refreshProfile();
        setDestinationMessage(confirmation);
      } catch (e) {
        setDestinationMessage("");
        setDestinationError(e.message);
      }
    });
  }
  function useAccount(id) {
    const connect = id === "add-account";
    return saveDestination(
      connect ? "Connecting to Google…" : "Saving Drive destination…",
      async () => {
        if (connect) {
          id = await api.connect();
          setAccounts(await api.accounts());
        }
        if (id !== profile.account || !profile.folder)
          await api.recordingsFolder(profile.id, id);
      },
      "Drive destination saved for " + profile.name + ".",
    );
  }
  const driveSaved = Boolean(profile.account && profile.folder);
  const savedEmail = accounts.find((a) => a.id === profile.account)?.email;
  const recorder = useRef(null);
  const elapsedTime = useRef(() => 0);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (phase !== "recording" && phase !== "paused") return;
    const update = () => setSeconds(Math.floor(elapsedTime.current() / 1000));
    update();
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(
    () =>
      api.onStopRecording(() => {
        if (recorder.current && recorder.current.state !== "inactive")
          recorder.current.stop();
      }),
    [],
  );
  const restartRequested = useRef(false);
  useEffect(
    () =>
      api.onRestartRecording?.(() => {
        if (recorder.current && recorder.current.state !== "inactive") {
          restartRequested.current = true;
          recorder.current.stop();
        }
      }),
    [],
  );
  useEffect(
    () =>
      api.onRecordingToggle?.(() => {
        const r = recorder.current;
        if (r?.state === "recording") r.pause();
        else if (r?.state === "paused") r.resume();
      }),
    [],
  );
  async function refresh() {
    setVideos(await api.list(profile.id));
  }
  useEffect(() => {
    refresh().catch((e) => fail(e.message));
  }, []);
  const pendingUploads = videos.some((v) => v.uploadState === "pending");
  useEffect(() => {
    if (!pendingUploads) return;
    let active = true;
    let timer;
    const poll = async () => {
      try {
        const rows = await api.list(profile.id);
        if (active) setVideos(rows);
      } catch (e) {
        if (active) fail(e.message);
      }
      if (active) timer = setTimeout(poll, 1500);
    };
    timer = setTimeout(poll, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pendingUploads, profile.id]);
  const setupActive = useRef<symbol | null>(null);
  const [setupVisible, setSetupVisible] = useState(false);
  const startPending = useRef(false);
  const handleSetup = useRef<(action: string | { profileId: number; key: string; value: any }) => void>();
  useEffect(
    () => api.onSetupCommand?.((action) => handleSetup.current?.(action)),
    [],
  );
  async function leaveSetup(restore = true) {
    if (!setupActive.current) return;
    setupActive.current = null;
    setSetupVisible(false);
    await api.closeSetup(restore);
  }
  async function showSetup(item: CaptureSource) {
    if (!api.openSetup || setupActive.current) return;
    const session = Symbol();
    setupActive.current = session;
    try {
      const opened = await api.openSetup(item.id, {
        cameraOn: !!composition.current,
        systemAudio: !!capture.current?.getAudioTracks().length,
        frameSize: capture.current?.getVideoTracks()[0]?.getSettings(),
        micOn: mic,
        position: cameraPosition.current,
        busy: false,
      });
      if (setupActive.current === session) {
        setSetupVisible(Boolean(opened));
        if (!opened) setupActive.current = null;
      }
    } catch (error) {
      if (setupActive.current !== session) return;
      setupActive.current = null;
      setSetupVisible(false);
      fail(
        "On-screen setup could not open. You can still start here. " +
          error.message,
      );
    }
  }
  const capture = useRef<MediaStream | null>(null);
  const composition = useRef(null);
  const captureQuality = useRef(readCaptureQuality(localStorage, profile.id));
  const [initialFrame] = useState(() =>
    loadCameraFrame(localStorage, profile.id),
  );
  const cameraPosition = useRef(initialFrame);
  const [cameraScale, setCameraScale] = useState(initialFrame.scale);
  const controlsKey = "glint.profile." + profile.id + ".controlsOpen";
  const [controlsOpen, setControlsOpen] = useState(
    () => localStorage.getItem(controlsKey) === "true",
  );
  function updateCameraFrame(changes) {
    cameraPosition.current = { ...cameraPosition.current, ...changes };
    setCameraScale(cameraPosition.current.scale);
    saveCameraFrame(localStorage, profile.id, cameraPosition.current);
  }
  const [cameraLive, setCameraLive] = useState(false);
  const cameraOn = source ? cameraLive : cameraEnabled;
  useEffect(
    () =>
      api.onCameraPosition?.((point) => {
        updateCameraFrame(point);
      }),
    [],
  );
  useEffect(
    () =>
      api.onPortraitRequest?.(() => {
        const frame = composition.current?.portrait();
        if (frame) api.sendPortrait(frame);
      }),
    [],
  );
  useEffect(() => {
    if (setupActive.current)
      api
        .updateSetup({
          cameraOn,
          micOn: mic,
          position: cameraPosition.current,
          busy: !!busy || phase !== "idle",
        })
        .catch((e) => fail(e.message));
  }, [cameraOn, cameraScale, mic, busy, phase]);
  function resizeCamera(scale) {
    updateCameraFrame({ scale });
  }
  async function toggleCamera(enabled) {
    await action(
      enabled && capture.current
        ? "Opening camera…"
        : "Saving camera preference…",
      async () => {
        await saveCaptureSwitch(
          api,
          localStorage,
          profile,
          "cameraEnabled",
          enabled,
        );
        await refreshProfile();
        if (!enabled) {
          composition.current?.close();
          composition.current = null;
          setCameraLive(false);
        } else if (capture.current) {
          await attachCamera(capture.current);
        }
      },
    );
  }
  function setToolbar(enabled) {
    return action("Saving toolbar preference…", async () => {
      await saveCaptureSwitch(
        api,
        localStorage,
        profile,
        "toolbarEnabled",
        enabled,
      );
      await refreshProfile();
    });
  }
  async function attachCamera(display: MediaStream) {
    const webcam = await navigator.mediaDevices.getUserMedia({
      video: cameraConstraints(captureQuality.current.camera),
      audio: false,
    });
    const result = await cameraComposition(
      display, webcam, cameraPosition,
      () => setNotice("Camera disconnected. Screen recording continues."),
    );
    if (capture.current !== display) {
      result.close();
      return;
    }
    composition.current = result;
    setCameraLive(true);
  }
  const previewVideo = useRef<HTMLVideoElement>(null);
  const mounted = useRef(true);
  function releaseCapture() {
    leaveSetup().catch((e) => fail(e.message));
    composition.current?.close();
    composition.current = null;
    setCameraLive(false);
    const stream = capture.current;
    capture.current = null;
    stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseCapture();
    };
  }, []);
  useEffect(() => {
    if (previewVideo.current)
      previewVideo.current.srcObject =
        composition.current?.stream || capture.current;
  }, [source, phase, cameraOn]);
  async function selectSource(item: CaptureSource, systemAudio: boolean, quality: CaptureQuality) {
    setPickerOpen(false);
    setPhase("previewing");
    lock(true);
    setNotice("");
    fail("");
    try {
      await api.source(item.id);
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: screenConstraints(quality.screen), audio: systemAudio });
      } catch (error) {
        if (!systemAudio) throw error;
        setAudioRetry(item);
        setPickerOpen(true);
        return;
      }
      const track = stream.getVideoTracks()[0];
      if (!mounted.current || !track || track.readyState === "ended") {
        stream.getTracks().forEach((t) => t.stop());
        if (mounted.current)
          throw Error(
            "No video arrived from this source. Choose it again or check Screen Recording access.",
          );
        return;
      }
      if (systemAudio && stream.getAudioTracks()[0]?.readyState !== "live") {
        stream.getTracks().forEach((t) => t.stop());
        setAudioRetry(item);
        setPickerOpen(true);
        return;
      }
      setAudioRetry(null);
      releaseCapture();
      captureQuality.current = quality;
      capture.current = stream;
      track.onended = () => {
        releaseCapture();
        choose(null);
        setNotice("Screen sharing ended. Choose another screen or window.");
        if (recorder.current && recorder.current.state !== "inactive")
          recorder.current.stop();
      };
      choose(item);
      if (cameraEnabled) {
        try {
          await attachCamera(stream);
        } catch (error) {
          fail("Could not open the camera. " + error.message);
          return;
        }
      }
      if (capture.current === stream) await showSetup(item);
    } catch (e) {
      fail("Could not preview this source. " + e.message);
    } finally {
      if (mounted.current) {
        setPhase("idle");
        lock(false);
      }
    }
  }
  function placeCamera(event) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (n) => Math.max(0, Math.min(1, n));
    const inset =
      Math.min(bounds.width, bounds.height) *
      (0.025 + cameraPosition.current.scale / 2);
    updateCameraFrame({
      x: clamp(
        (event.clientX - bounds.left - inset) / (bounds.width - 2 * inset),
      ),
      y: clamp(
        (event.clientY - bounds.top - inset) / (bounds.height - 2 * inset),
      ),
    });
  }
  async function start() {
    if (startPending.current || recorder.current || phase !== "idle") return;
    if (quality.screen !== captureQuality.current.screen || quality.camera !== captureQuality.current.camera ||
        systemAudio !== Boolean(capture.current?.getAudioTracks().length)) {
      await leaveSetup();
      setPickerOpen(true);
      return;
    }
    startPending.current = true;
    const fromSetup = setupActive.current;
    let activeMs = 0,
      startedAt,
      recordingAudio,
      writeFailed = false;
    let tracks = [],
      id = null,
      pending = Promise.resolve(),
      failure = null;
    setPhase("starting");
    lock(true);
    fail("");
    function reset() {
      api.showStudio().catch((e) => fail(e.message));
      recordingAudio?.close();
      releaseCapture();
      choose(null);
      tracks.forEach((t) => t.stop());
      recorder.current = null;
      setPhase("idle");
      lock(false);
    }
    try {
      const display = capture.current;
      if (!display || display.getVideoTracks()[0]?.readyState !== "live")
        throw Error(
          "The selected source is no longer sharing. Choose a screen or window again.",
        );
      tracks.push(...(composition.current?.stream || display).getVideoTracks());
      const playback = display.getAudioTracks()[0];
      if (playback && playback.readyState !== "live")
        throw Error("System audio disconnected. Choose your screen or window again.");
      if (mic || playback) {
        recordingAudio = await openRecordingAudio(
          navigator.mediaDevices,
          mic ? profile.microphoneId : null,
          () => setNotice("Using the system default microphone."),
          (error) => {
            failure = error;
            if (recorder.current && recorder.current.state !== "inactive")
              recorder.current.stop();
          },
          { playback: playback ? display : undefined },
        );
        tracks.push(recordingAudio.track);
        if (mic) listInputs().catch(() => {});
      }
      if (fromSetup && setupActive.current !== fromSetup) {
        recordingAudio?.close();
        setPhase("idle");
        lock(false);
        return;
      }
      const stream = new MediaStream(tracks);
      const r = new MediaRecorder(stream, recorderOptions(captureQuality.current.screen, stream.getVideoTracks()[0].getSettings()));
      await leaveSetup(false);
      if (!(await api.countdown(source.id))) {
        recordingAudio?.close();
        await api.showStudio();
        setPhase("idle");
        lock(false);
        if (fromSetup && capture.current === display) await showSetup(source);
        return;
      }
      id = await api.begin(profile.id);
      recorder.current = r;
      r.ondataavailable = (e) => {
        if (e.data.size)
          pending = pending
            .then(async () => {
              if (!writeFailed)
                await api.append(
                  id,
                  new Uint8Array(await e.data.arrayBuffer()),
                );
            })
            .catch((err) => {
              writeFailed = true;
              failure = err;
              if (r.state !== "inactive") r.stop();
            });
      };
      r.onerror = (e) => {
        failure = e.error || Error("Capture interrupted");
        if (r.state !== "inactive") r.stop();
      };
      function elapsed() {
        return Math.round(
          activeMs + (startedAt == null ? 0 : performance.now() - startedAt),
        );
      }
      elapsedTime.current = elapsed;
      r.onpause = () => {
        activeMs = elapsed();
        startedAt = null;
        setPhase("paused");
        api.recordingStatus(true, activeMs).catch((e) => fail(e.message));
      };
      r.onresume = () => {
        startedAt = performance.now();
        setPhase("recording");
        api.recordingStatus(false, activeMs).catch((e) => fail(e.message));
      };
      r.onstop = async () => {
        const duration = elapsed();
        const restart = restartRequested.current;
        restartRequested.current = false;
        // A take that already failed is kept like any other stop: the source
        // may be gone, so starting over could lose the only copy.
        if (restart && !failure) {
          // Only the audio mix is per-take; the video and system-audio tracks
          // belong to the live capture the next take reuses.
          recordingAudio?.close();
          recorder.current = null;
          try {
            await pending;
            await api.discardRecording(id);
          } catch (e) {
            fail(e.message);
            reset();
            return;
          }
          start();
          return;
        }
        setPhase("saving");
        tracks.forEach((t) => t.stop());
        try {
          await pending;
          await api.end(id, !failure, duration, failure?.message);
          await refresh();
          play(id);
        } catch (e) {
          fail(e.message);
        } finally {
          reset();
        }
      };
      const videoTrack = display.getVideoTracks()[0];
      if (!videoTrack || videoTrack.readyState === "ended")
        throw Error(
          "Capture ended before recording started. Choose a capture source again.",
        );
      await api.recordingMenu(
        showToolbar,
        cameraOn,
        cameraPosition.current,
        source.id.startsWith("window:"),
        display.getVideoTracks()[0].getSettings(),
      );
      if (failure) throw failure;
      startedAt = performance.now();
      r.start(1000);
      setPhase("recording");
    } catch (e) {
      if (id) await api.end(id, false).catch(() => {});
      fail(e.message);
      reset();
    } finally {
      startPending.current = false;
    }
  }
  useEffect(() => {
    if (!api.configureStudioMenu) return;
    const inputs = [["default", "System default"], ...devices.map((d, i) =>
      [d.deviceId, d.label || "Microphone " + (i + 1)])];
    if (!inputs.some(([id]) => id === profile.microphoneId))
      inputs.push([profile.microphoneId, "Unavailable · using system default"]);
    api.configureStudioMenu({
      profileId: profile.id, profileName: profile.name,
      profiles: profiles.map((p) => [p.id, p.name]),
      inputs, microphoneId: profile.microphoneId, mic, camera: cameraOn, cameraScale,
      systemAudio, toolbar: showToolbar, screenQuality: quality.screen, cameraQuality: quality.camera,
      locked: !!busy || phase !== "idle", previewing: setupVisible,
    }).catch((e) => fail(e.message));
  }, [profile, profiles, devices, mic, cameraOn, cameraScale, systemAudio, showToolbar, quality, busy, phase, setupVisible]);

  handleSetup.current = async (command) => {
    if (typeof command === "object") {
      if (command.profileId !== profile.id || busy || phase !== "idle") return;
      const { key, value } = command;
      switch (key) {
        case "profileId":
          if (value !== profile.id) { await leaveSetup(false); onProfile(value); }
          break;
        case "camera": await toggleCamera(value); break;
        case "mic": await saveMic(profile.microphoneId, value); break;
        case "microphoneId": await saveMic(value, mic); break;
        case "toolbar": await setToolbar(value); break;
        case "cameraScale":
          resizeCamera(value);
          break;
        case "screenQuality":
        case "cameraQuality":
        case "systemAudio":
          if (key === "systemAudio") setSystemAudio(value);
          else updateQuality(key === "screenQuality" ? "screen" : "camera", value);
          break;
      }
      return;
    }
    if (command === "newRecording") {
      if (busy || phase !== "idle") return;
      play("");
      setAudioRetry(null);
      setPickerOpen(true);
      return;
    }
    if (command === "studioHidden" && phase === "idle" && !setupActive.current) {
      releaseCapture();
      choose(null);
      setPickerOpen(false);
      return;
    }
    if (command === "sourceLost") {
      releaseCapture();
      choose(null);
      setNotice("The selected window closed. Choose another source.");
      return;
    }
    if (!setupActive.current) return;
    if (command === "cancel") {
      await leaveSetup();
      return;
    }
    if (busy || phase !== "idle") return;
    if (command === "start") await start();
    if (command === "toggleMic") await saveMic(profile.microphoneId, !mic);
    if (command === "toggleCamera") await toggleCamera(!cameraOn);
  };
  const finished = videos.find((v) => v.id === preview);
  if (finished)
    return (
      <RecordingPage
        key={finished.id}
        video={finished}
        onOpen={play}
        profile={profile}
        onBack={() => play("")}
        refresh={refresh}
      />
    );
  const setupLocked = !!busy || phase !== "idle";
  const capturing = phase === "recording" || phase === "paused";
  const settings = capture.current?.getVideoTracks()[0]?.getSettings?.();
  const sample = bubbleBounds(160, 90, cameraPosition.current);
  const bubblePixels = Math.round(
    Math.min(settings?.width || 0, settings?.height || 0) * cameraScale,
  );
  return (
    <>
      <h2 className="sr-only">
        Recording studio
      </h2>
      {pickerOpen && (
        <SourcePicker
          current={audioRetry || source}
          systemAudio={systemAudio}
          setSystemAudio={setSystemAudio}
          mic={mic} cameraOn={cameraOn} showToolbar={showToolbar} busy={!!busy}
          onMic={(value) => saveMic(profile.microphoneId, value)}
          onCamera={toggleCamera} onToolbar={setToolbar}
          quality={quality}
          updateQuality={updateQuality}
          audioIssue={
            audioRetry
              ? "Couldn’t preview with system audio."
              : ""
          }
          onCancel={() => {
            setAudioRetry(null);
            setPickerOpen(false);
          }}
          onChoose={selectSource}
        />
      )}
      {busy && busy !== destinationMessage && <p role="status">{busy}</p>}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <div role="alert" className="mb-3 flex items-start gap-3 rounded-xl border border-line bg-paper p-3 text-sm">
          <p className="m-0 flex-1">{error}</p>
          <button type="button" className="quiet" aria-label="Dismiss error" onClick={() => fail("")}>
            Dismiss
          </button>
        </div>
      )}
      <section className="studio-setup" data-phase={phase} aria-label="Set up a recording">
        <div className="capture-panel">
          {source ? (
            <>
              <div className="capture-view">
                <video
                  aria-label="Selected capture source preview"
                  ref={previewVideo}
                  muted
                  autoPlay
                  playsInline
                  poster={source.thumbnail ?? undefined}
                  className="capture-video"
                  title={cameraOn ? "Drag to position your camera" : undefined}
                  tabIndex={cameraOn && !setupLocked ? 0 : undefined}
                  onKeyDown={(e) => {
                    if (!cameraOn || setupLocked) return;
                    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
                    if (!step) return;
                    e.preventDefault();
                    const { x, y } = cameraPosition.current;
                    updateCameraFrame({ x: Math.max(0, Math.min(1, x + step[0] * 0.05)), y: Math.max(0, Math.min(1, y + step[1] * 0.05)) });
                  }}
                  onPointerDown={(e) => {
                    if (cameraOn && !setupLocked) {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      placeCamera(e);
                    }
                  }}
                  onPointerMove={(e) => {
                    if (
                      cameraOn &&
                      e.currentTarget.hasPointerCapture(e.pointerId)
                    )
                      placeCamera(e);
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                <div className="mr-auto min-w-0 flex-1">
                  <p className="text-xs text-muted">
                    {capturing
                      ? phase === "paused"
                        ? "Paused"
                        : "Recording"
                      : "Live preview"}
                    {capturing && <span className="ml-2 tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>}
                  </p>
                  <p className="truncate font-medium" title={source.name}>
                    {source.name}
                  </p>
                </div>
                <button
                  className="quiet"
                  disabled={setupLocked}
                  onClick={() => setPickerOpen(true)}
                >
                  Change source
                </button>
                <button
                  className="quiet"
                  disabled={setupLocked}
                  onClick={() => {
                    releaseCapture();
                    choose(null);
                  }}
                >
                  Stop preview
                </button>
              </div>
            </>
          ) : (
            <div className="source-empty">
              <div className="source-glyph" aria-hidden="true">
                <Monitor size={34} strokeWidth={1.45} />
                <AppWindow size={22} />
              </div>
              <div>
                <h3>Choose your recording area</h3>
                <p className="mt-1.5 text-sm text-white/80">Preview your framing before you start.</p>
              </div>
              <button
                className="studio-primary"
                disabled={setupLocked}
                onClick={() => setPickerOpen(true)}
              >
                <Monitor size={16} />
                {phase === "previewing"
                  ? "Opening preview…"
                  : "Choose screen or window"}
              </button>
            </div>
          )}
        </div>
        <div className="setup-options">
          <section className="setup-option" aria-label="Microphone setup">
            <div className="option-title">
              <Mic size={17} />
              <h3>Microphone</h3>
              <SetupSwitch
                label="Microphone"
                checked={mic}
                disabled={setupLocked}
                onChange={(enabled) => saveMic(profile.microphoneId, enabled)}
              />
            </div>
            {mic ? (
              <ChoiceSelect
                label="Recording microphone"
                value={profile.microphoneId}
                disabled={!!busy || phase !== "idle"}
                onChange={chooseMic}
                options={[
                  { value: "default", label: "System default" },
                  ...devices.map((d, i) => ({
                    value: d.deviceId,
                    label: d.label || "Microphone " + (i + 1),
                  })),
                  ...(profile.microphoneId !== "default" &&
                  !devices.some((d) => d.deviceId === profile.microphoneId)
                    ? [
                        {
                          value: profile.microphoneId,
                          label: "Unavailable · use system default",
                        },
                      ]
                    : []),
                  ...(!devices.some((d) => d.label)
                    ? [{ value: "show-inputs", label: "Find microphones…" }]
                    : []),
                ]}
              />
            ) : (
              <p className="option-note">Record without narration</p>
            )}
          </section>
          <section className="setup-option" aria-label="Camera setup">
            <div className="option-title">
              <Camera size={17} />
              <h3>Camera bubble</h3>
              <SetupSwitch
                label="Camera bubble"
                checked={cameraOn}
                disabled={setupLocked}
                onChange={toggleCamera}
              />
            </div>
            {cameraOn ? (
              <>
                {!source && (
                  <svg viewBox="0 0 160 90" aria-label="Example camera framing" role="img"
                    className="mt-2 h-14 rounded-md border border-line bg-rail text-accent">
                    <path d="M0 12h160" stroke="currentColor" opacity=".15" />
                    <circle cx={sample.x + sample.size / 2} cy={sample.y + sample.size / 2}
                      r={sample.size / 2} fill="currentColor" />
                  </svg>
                )}
                <label
                  className="mt-2 flex items-center justify-between gap-2 text-xs"
                  htmlFor="bubble-size"
                >
                  Bubble size
                  <output
                    htmlFor="bubble-size"
                    className="font-medium tabular-nums"
                  >
                    {Math.round(cameraScale * 100)}%
                    {bubblePixels > 0 && (
                      <span className="ml-1 text-muted">· {bubblePixels}px</span>
                    )}
                  </output>
                </label>
                <input
                  id="bubble-size"
                  type="range"
                  min="10"
                  max="48"
                  value={Math.round(cameraScale * 100)}
                  disabled={setupLocked}
                  aria-valuetext={
                    Math.round(cameraScale * 100) +
                    " percent of the shorter side"
                  }
                  onChange={(e) => resizeCamera(Number(e.target.value) / 100)}
                />
                <div className="mt-1 grid grid-cols-3 gap-1" role="group" aria-label="Bubble size presets">
                  {([["Small", 0.15], ["Medium", 0.23], ["Large", 0.36]] as const).map(([label, value]) => (
                    <button
                      key={label}
                      title={Math.round(value * 100) + "% of the shorter side"}
                      type="button"
                      className="rounded-md border-transparent bg-transparent px-2 py-1 text-xs aria-pressed:border-line aria-pressed:bg-tint"
                      disabled={setupLocked}
                      aria-pressed={Math.abs(cameraScale - value) < 0.005}
                      onClick={() => resizeCamera(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="option-note">
                  {source ? "Drag on the preview or use the arrow keys to move your camera." : "Example framing. Choose a source to see your live camera."}
                </p>
              </>
            ) : (
              <p className="option-note">
                Your camera is off.
              </p>
            )}
          </section>
          <section className="setup-option" aria-label="Recording quality">
            <div className="option-title">
              <SlidersHorizontal size={17} />
              <h3>Recording quality</h3>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(["screen", "camera"] as const).map((kind) => (
                <div key={kind} className="min-w-0">
                  <span className="text-xs text-muted">{kind === "screen" ? "Screen" : "Camera"}</span>
                  <ChoiceSelect label={kind === "screen" ? "Screen quality" : "Camera quality"}
                    value={quality[kind]} disabled={setupLocked}
                    options={(Object.keys(qualityLabels) as QualityKey[]).map((key) => ({
                      value: key,
                      label: qualityLabels[key],
                    }))}
                    onChange={(value) => updateQuality(kind, value as QualityKey)}
                  />
                </div>
              ))}
            </div>
            <p className="option-note">
              {source && (quality.screen !== captureQuality.current.screen || quality.camera !== captureQuality.current.camera)
                ? "Choose your source again to apply these settings."
                : `Up to ${qualityPresets[quality.screen].longEdge} px screen · ${qualityPresets[quality.camera].cameraHeight}p camera`}
            </p>
          </section>
          <details
            className="setup-option setup-more"
            open={controlsOpen}
            onToggle={(event) => {
              const open = event.currentTarget.open;
              setControlsOpen(open);
              localStorage.setItem(controlsKey, String(open));
            }}
          >
            <summary>
              <SlidersHorizontal size={15} />
              Floating controls
              <ChevronDown size={14} />
            </summary>
            <div className="option-title mt-3">
              <span>Floating toolbar</span>
              <SetupSwitch
                label="Floating controls"
                disabled={setupLocked}
                checked={showToolbar}
                onChange={setToolbar}
              />
            </div>
            <p className="option-note">
              {showToolbar
                ? "Pause or stop from a movable toolbar."
                : "Pause or stop from the glint menu bar icon."}
              {showToolbar &&
                source?.id.startsWith("screen:") &&
                " The toolbar can appear in a full-screen recording."}
            </p>
          </details>
        </div>
        {source && (
          <div className="setup-footer">
            <span className="text-sm text-muted">
              {phase === "idle"
                ? setupVisible ? "Start from the controls on your selected source." : "Recording starts after a 3-second countdown."
                : phase === "paused"
                  ? "Recording paused"
                  : phase === "recording"
                    ? "Recording in progress"
                    : phase === "saving"
                      ? "Saving recording…"
                      : "Preparing recording…"}
            </span>
            {phase === "idle" && !setupVisible && (
              <button disabled={!!busy} onClick={() => showSetup(source)}>
                Show setup on screen
              </button>
            )}
            {capturing && (
              <button
                onClick={() =>
                  phase === "paused"
                    ? recorder.current.resume()
                    : recorder.current.pause()
                }
              >
                {phase === "paused" ? "Resume" : "Pause"}
              </button>
            )}
            <button
              className="studio-primary"
              disabled={!!busy || (!capturing && phase !== "idle")}
              onClick={() => (capturing ? recorder.current.stop() : start())}
            >
              {capturing ? (
                <Square size={14} />
              ) : (
                <Circle size={14} fill="currentColor" />
              )}
              {capturing ? "Stop recording" : "Start recording"}
            </button>
          </div>
        )}
      </section>
      <section aria-label="Recording destination" className="destination">
        <button
          className="destination-summary"
          aria-expanded={destinationOpen}
          onClick={() => setDestinationOpen(!destinationOpen)}
        >
          <span className="destination-icon">
            {driveSaved && profile.autoUpload ? (
              <Folder size={20} />
            ) : (
              <HardDrive size={20} />
            )}
          </span>
          <span className="min-w-0 flex-1 text-left">
            <span className="block font-medium">
              {driveSaved && profile.autoUpload
                ? "Auto-upload to " + profile.folderName
                : "Save on this Mac"}
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted">
              {driveSaved
                ? profile.autoUpload
                  ? "Google Drive · " +
                    ({
                      private: "Only me",
                      folder: "Same as Drive folder",
                      link: "Anyone with the link",
                    }[profile.privacy] || "Same as Drive folder")
                  : "Manual upload to " + profile.folderName
                : "Google Drive is optional"}
            </span>
          </span>
          <span className="text-xs text-muted">Settings</span>
          <ChevronDown
            className={destinationOpen ? "rotate-180" : ""}
            size={16}
          />
        </button>
        {destinationOpen && (
          <div className="border-t border-line px-4 pb-4 pt-3">
            {driveSaved && (
              <p className="text-sm text-muted">
                Profile <strong>{profile.name}</strong> saves to{" "}
                <strong>{profile.folderName}</strong> in{" "}
                {savedEmail || "Google Drive"}. Recordings always stay on this
                Mac too.
              </p>
            )}
            {configured === false && (
              <p className="mt-3 text-sm text-muted">
                Google Drive is unavailable in this build.
              </p>
            )}
            {configured && (
              <fieldset
                disabled={!!busy || phase !== "idle"}
                className="mt-2 flex flex-wrap items-center gap-3"
              >
                {!driveSaved && (
                  <p className="w-full text-sm text-muted">
                    Choose an account to save uploads in its{" "}
                    <strong>glint – {profile.name}</strong> folder.
                  </p>
                )}
                {accounts.length ? (
                  <ChoiceSelect
                    label="Choose Google account"
                    value={driveSaved ? profile.account : ""}
                    disabled={!!busy || phase !== "idle"}
                    onChange={useAccount}
                    options={[
                      ...accounts.map((a) => ({ value: a.id, label: a.email })),
                      { value: "add-account", label: "Sign in with Google…" },
                    ]}
                  />
                ) : (
                  <button onClick={() => useAccount("add-account")}>
                    Connect Google Drive
                  </button>
                )}
                {driveSaved && (
                  <button
                    onClick={() =>
                      saveDestination(
                        "Choosing folder…",
                        () => api.folder(profile.id, profile.account),
                        "Drive folder updated.",
                      )
                    }
                  >
                    Change folder…
                  </button>
                )}
              </fieldset>
            )}
            {accounts.length > 0 && (
              <details
                className="mt-3 text-sm"
                open={managing}
                onToggle={(e) => manage(e.currentTarget.open)}
              >
                <summary className="cursor-pointer text-muted">
                  Manage accounts
                </summary>
                {accounts.map((account) => (
                  <fieldset
                    key={account.id}
                    disabled={!!busy || phase !== "idle"}
                    className="mt-3 flex flex-wrap items-center gap-2"
                  >
                    <span className="mr-auto break-all">{account.email}</span>
                    {removing === account.id ? (
                      <>
                        <p className="w-full">
                          Disconnecting this account turns off Drive uploads for
                          every profile using it. Your recordings stay on this
                          Mac and in Drive.
                        </p>
                        <button
                          onClick={() =>
                            saveDestination(
                              "Disconnecting…",
                              async () => {
                                await api.disconnect(account.id);
                                setAccounts(await api.accounts());
                                remove("");
                              },
                              "Account disconnected from glint.",
                            )
                          }
                        >
                          Disconnect from glint
                        </button>
                        <button onClick={() => remove("")}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() =>
                            saveDestination(
                              "Reconnecting…",
                              () => api.connect(account.id),
                              "Account reconnected.",
                            )
                          }
                        >
                          Reconnect
                        </button>
                        <button onClick={() => remove(account.id)}>
                          Disconnect…
                        </button>
                      </>
                    )}
                  </fieldset>
                ))}
              </details>
            )}
            {driveSaved && (
              <label className="mt-4 flex cursor-pointer items-center gap-2 border-t border-line pt-3">
                <input
                  type="checkbox"
                  role="switch"
                  className="accent-accent"
                  disabled={!configured || !!busy || phase !== "idle"}
                  checked={Boolean(profile.autoUpload)}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    saveDestination(
                      "Saving preference…",
                      () => api.setAutoUpload(profile.id, enabled),
                      enabled
                        ? "Auto-upload enabled."
                        : "Auto-upload turned off.",
                    );
                  }}
                />{" "}
                Auto-upload new recordings
              </label>
            )}
            {driveSaved && (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <span className="text-sm font-medium">
                  Sharing for new uploads
                </span>
                <ChoiceSelect
                  label="Sharing for new uploads"
                  value={profile.privacy || ""}
                  disabled={
                    !profile.canSetPrivacy ||
                    !api.setPrivacy ||
                    !!busy ||
                    phase !== "idle"
                  }
                  options={[
                    { value: "private", label: "Private · only me" },
                    { value: "folder", label: "Same as Drive folder" },
                    { value: "link", label: "Anyone with the link" },
                  ]}
                  onChange={(value) =>
                    saveDestination(
                      "Saving sharing preference…",
                      () => api.setPrivacy(profile.id, value),
                      "Sharing preference saved for new recordings.",
                    )
                  }
                />
                {(!profile.canSetPrivacy || !api.setPrivacy) && (
                  <p className="w-full text-sm text-muted">
                    Quit glint with ⌘Q and reopen it to enable sharing settings.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        <div aria-live="polite" className="text-sm text-muted">
          {destinationMessage && (
            <p className="px-4 pb-3">{destinationMessage}</p>
          )}
        </div>
        {destinationError && <p role="alert">{destinationError}</p>}
      </section>
      <RecordingLibrary
        videos={videos}
        profile={profile}
        disabled={!!busy || phase !== "idle"}
        onOpen={(id) => {
          releaseCapture();
          choose(null);
          play(id);
        }}
        onCopy={(id) => api.share(id, true)}
        onViewDrive={(id) => api.share(id, false).catch((e) => fail(e.message))}
        onUpload={(id) =>
          action("Uploading…", async () => {
            await api.upload(id);
            await refresh();
          })
        }
      />
    </>
  );
}
