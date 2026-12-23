import { useEffect, useRef, useState } from "react"

type Recognition = {
  lang: string
  interimResults: boolean
  start(): void
  stop(): void
  abort(): void
  onstart: () => void
  onend: () => void
  onresult: (e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void
  onerror: (e: { error: string }) => void
}
type Stage = "Starting microphone…" | "Listening…" | "Finishing…"
type Recording = { stop: () => void; cancel: () => void }
const errors: Record<string, string> = {
  "not-allowed": "Microphone blocked. Allow microphone access for this site or type your order.",
  "service-not-allowed": "Voice input is unavailable in this browser. Try typing instead.",
  "audio-capture": "No microphone available. Check your input device and try again.",
  network: "Voice recognition couldn’t connect. Try again or type your order.",
  "no-speech": "No speech detected. Try again or type your order.",
  "language-not-supported": "English (India) voice input isn’t available in this browser.",
}

export function useVoice(onDraft: (text: string) => void, notice: (message: string) => void) {
  const session = useRef<Recording | null>(null)
  const [stage, setStage] = useState<Stage>()
  const [transcript, setTranscript] = useState("")
  const [enabled, setEnabled] = useState(false)
  const wantsAudio = useRef(false)
  const utterance = useRef<SpeechSynthesisUtterance | null>(null)

  function silence() {
    if (!utterance.current) return
    utterance.current = null
    try {
      window.speechSynthesis.cancel()
    } catch {
      /* Some embedded browsers lack audio output. */
    }
  }
  function toggle() {
    silence()
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance)
      return notice("Read aloud isn’t available in this browser.")
    wantsAudio.current = !wantsAudio.current
    setEnabled(wantsAudio.current)
  }
  function read(text: string) {
    if (!wantsAudio.current || session.current || !text) return
    silence()
    function unavailable() {
      utterance.current = null
      wantsAudio.current = false
      setEnabled(false)
      notice("Couldn’t read this reply aloud. You can still read it in chat.")
    }
    try {
      const line = new SpeechSynthesisUtterance(text)
      utterance.current = line
      line.lang = "en-IN"
      line.onend = () => {
        if (utterance.current === line) utterance.current = null
      }
      line.onerror = () => {
        if (utterance.current === line) unavailable()
      }
      window.speechSynthesis.speak(line)
    } catch {
      unavailable()
    }
  }

  function start(draft: string) {
    if (session.current) return
    silence()
    notice("")
    const platform = window as unknown as {
      SpeechRecognition?: new () => Recognition
      webkitSpeechRecognition?: new () => Recognition
    }
    const Speech = platform.SpeechRecognition ?? platform.webkitSpeechRecognition
    if (!Speech) return notice(errors["service-not-allowed"])
    let mic: Recognition
    let timer: number
    let finalText = ""
    let finishing = false
    function finish(error?: string, discard = false) {
      if (session.current !== recording) return
      session.current = null
      window.clearTimeout(timer)
      setStage(undefined)
      setTranscript("")
      if (error || discard) {
        try {
          mic?.abort()
        } catch {
          /* Already closed. */
        }
        if (error) notice(error)
        return
      }
      if (!finalText) return notice(errors["no-speech"])
      const next = [draft.trimEnd(), finalText].filter(Boolean).join(" ")
      if (next.length > 1000)
        return notice("Voice input would exceed 1,000 characters. Try a shorter phrase.")
      onDraft(next)
    }
    function stop() {
      if (finishing || session.current !== recording) return
      finishing = true
      setStage("Finishing…")
      window.clearTimeout(timer)
      timer = window.setTimeout(
        () => finish("Voice input timed out. Try again or type your order."),
        5000,
      )
      try {
        mic.stop()
      } catch {
        finish("Couldn’t finish recording. Please try again.")
      }
    }
    const recording = { stop, cancel: () => finish(undefined, true) }
    session.current = recording
    setStage("Starting microphone…")
    try {
      mic = new Speech()
      mic.lang = "en-IN"
      mic.interimResults = true
      mic.onstart = () => {
        if (session.current !== recording || finishing) return
        setStage("Listening…")
        window.clearTimeout(timer)
        timer = window.setTimeout(stop, 30000)
      }
      mic.onresult = ({ results }) => {
        if (session.current !== recording) return
        const parts = Array.from(results)
        finalText = parts
          .filter((p) => p.isFinal)
          .map((p) => p[0].transcript.trim())
          .join(" ")
          .trim()
        setTranscript(parts.map((p) => p[0].transcript.trim()).join(" "))
      }
      mic.onend = () => finish()
      mic.onerror = (e) => finish(errors[e.error] ?? "Voice input interrupted. Please try again.")
      timer = window.setTimeout(
        () => finish("Microphone didn’t start. Try again or type your order."),
        15000,
      )
      mic.start()
    } catch (e) {
      finish(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? errors["not-allowed"]
          : "Couldn’t start voice input. Try again or type your order.",
      )
    }
  }
  function reset() {
    session.current?.cancel()
    silence()
  }
  useEffect(() => {
    function onHide() {
      if (document.hidden) reset()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") reset()
    }
    document.addEventListener("visibilitychange", onHide)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("visibilitychange", onHide)
      document.removeEventListener("keydown", onKey)
      wantsAudio.current = false
      reset()
    }
  }, [])
  return {
    enabled,
    toggle,
    read,
    start,
    stage,
    transcript,
    stop: () => session.current?.stop(),
    reset,
  }
}
