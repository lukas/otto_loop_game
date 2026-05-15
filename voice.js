(() => {
  "use strict";

  const dock = /** @type {HTMLElement} */ (document.getElementById("voice-dock"));
  const micBtn = /** @type {HTMLButtonElement} */ (document.getElementById("voice-mic"));
  const micLabel = /** @type {HTMLElement} */ (document.getElementById("voice-mic-label"));
  const transcriptEl = /** @type {HTMLElement} */ (document.getElementById("voice-last"));

  /** @typedef {{ stopTimer: ReturnType<typeof setTimeout>|null, recorder: MediaRecorder|null }} Cap */
  const cap = /** @type {Cap} */ ({
    stopTimer: null,
    recorder: null,
  });

  /** Distinguishes overlapping mic attempts — increments on each new press-down. */
  let voiceEpoch = 0;

  let elevenlabs = false;
  /** @type {HTMLAudioElement|null} */
  let currentSpeak = null;
  let lastTapSpeakAt = 0;

  /** @typedef {{ transcript: RegExp[], reply?: string[]} } ReplyRule */

  /** @type {readonly ReplyRule[]} */
  const REPLY_RULES = [
    { transcript: [/woo|whoo/i], reply: ["Wheee!", "Big loop!", "Around we gooo!"] },
    { transcript: [/zoom|fast|quick|rocket|race/i], reply: ["Zoom zoom!", "So speedy!", "Faster wagon!"] },
    { transcript: [/stop|slow|easy|quiet/i], reply: ["Gentle roll.", "Tiny train time.", "Soft and slow now."] },
    { transcript: [/hello|hi\b|hey/i], reply: ["Hello friend!", "Hi sunshine!", "Hi hi hi!"] },
    { transcript: [/again|more|another/i], reply: ["One more loop!", "Again again!", "Here we roll!"] },
    { transcript: [/sparkle|star|pretty|beautiful/i], reply: ["Sparkle party!", "Shiny sparkly ride!", "So pretty!"] },
    { transcript: [/happy|yay|hooray|yeah|\byes\b/i], reply: ["So happy!", "Yay yay!", "Happy looping!"] },
    { transcript: [/loop|circle|train|wagon|wheel/i], reply: ["Around the rails!", "Choo loop choo!", "Circle time!"] },
  ];

  const TAP_PHRASES = [
    "Wheee!",
    "Around the loop!",
    "Zoom wagon!",
    "Big circle ride!",
    "So fun!",
    "Loopity loop!",
    "Round and round!",
  ];

  function prefersReducedMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  /** @returns {Promise<void>} */
  function speakViaElevenLabs(text) {
    return fetch("/api/voice/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.slice(0, 460) }),
    }).then(async (r) => {
      if (!r.ok) throw new Error("speak_failed");
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      try {
        if (currentSpeak) {
          currentSpeak.pause();
          currentSpeak.removeAttribute("src");
        }
      } catch {
        /* noop */
      }
      const au = new Audio(url);
      currentSpeak = au;
      au.addEventListener(
        "ended",
        () => {
          URL.revokeObjectURL(url);
          currentSpeak = null;
        },
        { once: true }
      );
      /** @type {Promise<void>} */
      const played = au.play().then(() => undefined);
      return played;
    });
  }

  function maybeSpeakOnSpark() {
    if (!elevenlabs) return;
    const gap = prefersReducedMotion() ? 6200 : 4800;
    const now = Date.now();
    if (now - lastTapSpeakAt < gap) return;
    lastTapSpeakAt = now;
    const phrase = TAP_PHRASES[Math.floor(Math.random() * TAP_PHRASES.length)];
    speakViaElevenLabs(phrase).catch(() => {});
  }

  /** @param {Blob} blob */
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onloadend = () => {
        const s = /** @type {string} */ (r.result);
        const parts = s.split(",");
        resolve(parts[parts.length - 1]);
      };
      r.onerror = () => reject(new Error("read_failed"));
      r.readAsDataURL(blob);
    });
  }

  function pickRecorderMime() {
    const prefs = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/mp4;codecs=mp4a.40.2"];
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
    for (const t of prefs) {
      if (MediaRecorder.isTypeSupported(t)) return t;
    }
    return "";
  }

  /** @param {string} m */
  function extForMime(m) {
    if (m.includes("mp4")) return "recording.m4a";
    return "recording.webm";
  }

  function setListeningUi(active, subtitle) {
    micBtn.classList.toggle("listening", !!active);
    micBtn.setAttribute("aria-pressed", active ? "true" : "false");
    if (subtitle) micLabel.textContent = subtitle;
  }

  /** @param {string} raw */
  function normalizeTranscript(raw) {
    return raw.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  }

  /** @param {string} text */
  function replyForUtterance(text) {
    const t = normalizeTranscript(text);
    const low = t.toLowerCase();
    if (!low) return { clean: "", line: "", trigger: false };
    for (const rule of REPLY_RULES) {
      if (!rule.reply) continue;
      for (const re of rule.transcript) {
        if (re.test(low)) {
          const replies = rule.reply;
          const line = replies[Math.floor(Math.random() * replies.length)];
          return { clean: t, line, trigger: true };
        }
      }
    }
    if (low.replace(/[^a-z]+/gi, "").length >= 6) {
      return { clean: t, line: "", trigger: false };
    }
    return { clean: t, line: "", trigger: false };
  }

  function stopMicRecording() {
    if (cap.stopTimer) {
      clearTimeout(cap.stopTimer);
      cap.stopTimer = null;
    }
    const live = cap.recorder;
    if (!live) return;
    try {
      live.stop();
    } catch {
      /* noop */
    }
  }

  async function processRecording(audioBlob, mimeGuess) {
    try {
      setListeningUi(false, "Sending…");
      const b64 = await blobToBase64(audioBlob);
      const mime = mimeGuess || audioBlob.type || "audio/webm";
      const fname = extForMime(mime);
      const res = await fetch("/api/voice/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mime_type: mime,
          filename: fname,
          audio_base64: b64,
        }),
      });

      const data = /** @type {{ text?: string, error?: string }} */ (await res.json().catch(() => ({})));
      if (!res.ok) {
        throw new Error(data?.error || "stt_http");
      }

      micLabel.textContent = elevenlabs ? "Hold to talk" : "Voice off";
      transcriptEl.textContent = data.text?.trim() || "(no speech found)";

      if (!data.text || !elevenlabs) return;

      const { clean, line, trigger } = replyForUtterance(data.text);
      transcriptEl.textContent = clean || data.text.trim();

      const game = /** @type {{ pulseJoyOnWagon?: () => void }}|undefined} */ (
        typeof window.loopGameExports === "object" && window.loopGameExports ? window.loopGameExports : undefined
      );

      if (trigger && line && game?.pulseJoyOnWagon) {
        game.pulseJoyOnWagon();
      }

      if (line && elevenlabs) {
        await speakViaElevenLabs(line);
      }
    } catch {
      micLabel.textContent = elevenlabs ? "Mic did not send — try again" : "Voice off";
      transcriptEl.textContent = "";
      setTimeout(() => {
        if (elevenlabs) micLabel.textContent = "Hold to talk";
      }, 2400);
    }
  }

  async function ensureRecorderStream() {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
      video: false,
    });
  }

  /** @returns {Promise<void>} */
  async function beginMicHold(stamp) {
    if (!elevenlabs || stamp !== voiceEpoch || typeof MediaRecorder === "undefined") return;
    transcriptEl.textContent = "";
    setListeningUi(true, "Listening…");

    const mimeChosen = pickRecorderMime();

    /** @type {MediaStream|null} */
    let stream = null;

    try {
      stream = await ensureRecorderStream();
    } catch {
      if (stamp !== voiceEpoch) return;
      setListeningUi(false, "Mic blocked");
      transcriptEl.textContent = "Allow the microphone when your browser asks.";
      return;
    }

    if (stamp !== voiceEpoch) {
      stream.getTracks().forEach((tk) => tk.stop());
      return;
    }

    /** @type {BlobPart[]} */
    const chunks = [];

    /** @type {MediaRecorderOptions} */
    const opts = mimeChosen ? { mimeType: mimeChosen } : {};
    /** @type {MediaRecorder} */
    const mr = mimeChosen ? new MediaRecorder(stream, opts) : new MediaRecorder(stream);
    cap.recorder = mr;

    mr.addEventListener(
      "dataavailable",
      (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      },
      false
    );

    mr.addEventListener(
      "stop",
      async () => {
        stream?.getTracks().forEach((tk) => tk.stop());
        const blob = new Blob(chunks, { type: mimeChosen || mr.mimeType || "audio/webm" });

        if (cap.recorder === mr) {
          cap.recorder = null;
        }

        /* Ignore superseded presses so concurrent sessions never clobber mic state */
        if (stamp !== voiceEpoch) {
          return;
        }

        setListeningUi(false, elevenlabs ? "Hold to talk" : "Voice off");

        if (blob.size < 760) {
          micLabel.textContent = "Hold a little longer!";
          transcriptEl.textContent = "";
          return;
        }
        await processRecording(blob, mr.mimeType || mimeChosen || blob.type || "");
      },
      false
    );

    try {
      mr.start();
    } catch {
      cap.recorder = null;
      stream.getTracks().forEach((tk) => tk.stop());
      if (stamp !== voiceEpoch) return;
      setListeningUi(false, elevenlabs ? "Hold to talk" : "Voice off");
      transcriptEl.textContent = "Mic was not supported in this browser.";
      return;
    }

    /** Cap clip length ~4s for kid-friendly bursts */
    cap.stopTimer = setTimeout(() => {
      stopMicRecording();
    }, 4000);
  }

  fetch("/api/voice/status")
    .then((r) => r.json())
    .then((data) => {
      elevenlabs = Boolean(data?.elevenlabs);

      dock.hidden = false;

      micBtn.disabled = !elevenlabs;
      micBtn.title = elevenlabs ? "Hold to speak to the wagon" : "Needs server + ElevenLabs key";

      if (!elevenlabs) {
        micLabel.textContent = "Voice off";
        transcriptEl.textContent = data?.hints ?? "Run npm start with ELEVEN_LABS_API_KEY.";
      } else {
        micLabel.textContent = "Hold to talk";
        transcriptEl.textContent = "Say “woo!” or “zoom!”";
      }

      window.addEventListener("loopgame:spark", maybeSpeakOnSpark);
    })
    .catch(() => {
      dock.hidden = false;
      micBtn.disabled = true;
      transcriptEl.textContent =
        typeof window.location !== "undefined" && window.location.protocol === "file:"
          ? 'Open via http — run "npm start" and browse localhost.'
          : "Voice needs this page served through npm start.";
    });

  micBtn.addEventListener(
    "pointerdown",
    (ev) => {
      if (!elevenlabs) return;
      ev.preventDefault();
      voiceEpoch++;
      const stamp = voiceEpoch;
      stopMicRecording();
      beginMicHold(stamp).catch(() => {
        /* MediaStreams already cleaned up inline; swallow late rejections safely. */
      });
    },
    { passive: false }
  );

  micBtn.addEventListener(
    "pointerleave",
    (ev) => {
      const r = micBtn.getBoundingClientRect();
      const inside =
        ev.clientX >= r.left &&
        ev.clientX <= r.right &&
        ev.clientY >= r.top &&
        ev.clientY <= r.bottom;
      if (!inside && cap.recorder?.state === "recording") stopMicRecording();
    },
    false
  );

  function releaseMic() {
    stopMicRecording();
  }

  micBtn.addEventListener("pointerup", releaseMic);
  micBtn.addEventListener("pointercancel", releaseMic);
})();
