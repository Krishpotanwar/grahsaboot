import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { config } from '../config.ts'
import { fmtDate } from '../lib/format.ts'
import { useMediaQuery } from '../lib/useMediaQuery.ts'
import { copy } from '../ui/copy.ts'
import { explore } from '../ui/copy-explore.ts'
import { Button } from '../ui/kit.tsx'
import { FrameCanvas } from '../workbench/FrameCanvas.tsx'
import type { TimeLapseFrame } from './load.ts'
import { canPlay, keyAction, MIN_PLAY, PACE_MS, stepIndex, type Step } from './playback.ts'
import { deliverVideo, recordableType, recordTimeLapse, videoFileName } from './video.ts'

/** A frame with the year of its slot. A list of them is oldest year first. */
export interface YearFrame {
  year: number
  frame: TimeLapseFrame
}

/** The site's address as the video shows it: the origin without its scheme. */
const SITE = config.siteOrigin.replace(/^https?:\/\//, '')

/**
 * The player: ONE surface, a plain canvas on every device, so the pictures need no map and no 3D graphics. It shows the year, the
 * date and the satellite, plays a loop at a pace to look at (and not at all for a person who asked for less motion, who steps),
 * and speaks (polite) on a step, a pause and a load, never on a frame of a loop that is playing. Frames that arrive while it is on
 * join it. The pictures are display only: nothing here keeps, hashes or reports one. Under the year strip a line makes them a short
 * video for sharing (src/explore/video.ts): where the browser can record one, once the load has ended.
 */
export function Player({
  frames,
  width,
  height,
  name,
  lat,
  lon,
  done,
  say,
  strip,
}: {
  /** At least one, oldest year first. */
  frames: readonly YearFrame[]
  /** The display grid every frame is drawn on. */
  width: number
  height: number
  name: string
  /** Where the place is: the name of a saved video's file carries it. */
  lat: number
  lon: number
  /** The load has ended: a loop that can play starts by itself, once. */
  done: boolean
  say: (text: string) => void
  /** The year strip, given the year on show. */
  strip: (current: number) => ReactNode
}) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const play = canPlay(frames.length, reduced)
  // The year on show is the cursor, not an index, so a frame that arrives before it does not change the picture under the eye.
  const [at, setAt] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const hint = useId()
  const found = frames.findIndex((f) => f.year === at)
  const i = found >= 0 ? found : frames.length - 1 // until a choice is made: the newest
  const shown = frames[i]!
  const describe = (k: number) =>
    explore.frameStatus(k + 1, frames.length, fmtDate(frames[k]!.frame.date), frames[k]!.frame.clearPct)

  // The loop: one frame every PACE_MS while playing, round to the first after the last.
  useEffect(() => {
    if (!playing || !play) return
    const t = setInterval(
      () =>
        setAt((a) => {
          const k = frames.findIndex((f) => f.year === a)
          return frames[stepIndex(k < 0 ? frames.length - 1 : k, frames.length, 'next')]!.year
        }),
      PACE_MS,
    )
    return () => clearInterval(t)
  }, [playing, play, frames])

  // Once the load has ended, a loop that can play starts at the oldest year. Never under reduced motion.
  const began = useRef(false)
  useEffect(() => {
    if (!done) began.current = false
    else if (play && !began.current) {
      began.current = true
      setAt(frames[0]!.year)
      setPlaying(true)
    }
  }, [done, play, frames])

  // A hidden tab pauses; so does a change to reduced motion while it plays.
  useEffect(() => {
    const hide = () => document.hidden && setPlaying(false)
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])
  useEffect(() => {
    if (!play) setPlaying(false)
  }, [play])

  // Save as video: one recording at a time; `making` is the picture it is on. Recording does not depend on reduced motion: the
  // person asked for it, and the page itself does not move.
  const [videoType] = useState(recordableType)
  const [making, setMaking] = useState<{ n: number; total: number } | null>(null)
  const [videoProblem, setVideoProblem] = useState('')
  const recording = useRef<AbortController | null>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const busy = making !== null
  const wasBusy = useRef(false)
  // The button that was pressed is gone while the video is made: focus goes to Cancel, and back to the button when it ends.
  useEffect(() => {
    if (busy) cancelButton.current?.focus()
    else if (wasBusy.current) saveButton.current?.focus()
    wasBusy.current = busy
  }, [busy])
  useEffect(() => () => recording.current?.abort(), []) // leaving the page ends a recording

  const saveVideo = async () => {
    if (!videoType) return
    const ac = new AbortController()
    recording.current = ac
    setVideoProblem('')
    try {
      const blob = await recordTimeLapse(frames, {
        width,
        height,
        type: videoType,
        name,
        credit: copy.attribution.sentinelYears(frames.map((f) => Number(f.frame.date.slice(0, 4)))),
        site: SITE,
        signal: ac.signal,
        hidden: () => document.hidden,
        onProgress: (n, total) => {
          setMaking({ n, total })
          if (n === 1) say(copy.video.making(n, total)) // spoken when it starts, never for each picture
        },
      })
      const out = await deliverVideo(blob, {
        fileName: videoFileName(lat, lon, videoType),
        title: copy.video.shareTitle(name),
      })
      say(out === 'cancelled' ? copy.video.notSaved : copy.video.saved)
    } catch (e) {
      if (ac.signal.aborted) say(copy.video.notSaved)
      else {
        // Spoken, and shown too: the polite line is not on screen, and a person who looks away would see only the button back.
        const line = e instanceof Error && e.message === 'HIDDEN' ? copy.video.hidden : copy.video.failed
        say(line)
        setVideoProblem(line)
      }
    } finally {
      recording.current = null
      setMaking(null)
    }
  }

  const go = (to: Step | number) => {
    const k = typeof to === 'number' ? to : stepIndex(i, frames.length, to)
    setPlaying(false) // a person who steps has taken over
    setAt(frames[k]!.year)
    say(describe(k))
  }
  const toggle = () => {
    if (playing) {
      setPlaying(false)
      say(explore.paused(describe(i)))
    } else if (play) setPlaying(true)
  }
  // On the picture only, so a key typed anywhere else is the page's; a shortcut with a modifier (Alt+Left is Back) is the browser's.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const action = keyAction(e.key)
    if (!action || e.altKey || e.ctrlKey || e.metaKey) return
    if (action === 'toggle') {
      if (!play) return
      toggle()
    } else go(action)
    e.preventDefault()
  }

  return (
    <div className="grid gap-4">
      <div className="grid max-w-[40rem] gap-4">
        <div
          role="group"
          aria-label={explore.stageLabel}
          aria-describedby={hint}
          tabIndex={0}
          onKeyDown={onKeyDown}
          className="overflow-hidden rounded-[6px] border border-line bg-panel"
        >
          <FrameCanvas
            rgba={shown.frame.rgba}
            width={width}
            height={height}
            label={explore.pictureLabel(name, fmtDate(shown.frame.date))}
            className="h-auto w-full"
          />
        </div>
        <div className="grid gap-1">
          <p className="num text-[2rem] font-bold leading-none tracking-[-0.03em]">{shown.year}</p>
          <p className="text-sm text-fg-2">
            {explore.caption(fmtDate(shown.frame.date), shown.frame.sceneId, shown.frame.clearPct)}
          </p>
          {i === frames.length - 1 && shown.frame.ageDays > 75 && (
            <p className="text-sm text-fg-2">{explore.age(shown.frame.ageDays)}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {play && (
            <Button variant="primary" onClick={toggle}>
              {playing ? explore.pause : explore.play}
            </Button>
          )}
          <Button onClick={() => go('prev')} disabled={frames.length < 2}>
            {explore.previous}
          </Button>
          <Button onClick={() => go('next')} disabled={frames.length < 2}>
            {explore.next}
          </Button>
          <input
            type="range"
            min={0}
            max={frames.length - 1}
            step={1}
            value={i}
            disabled={frames.length < 2}
            aria-label={explore.slider}
            aria-valuetext={`${shown.year}, ${fmtDate(shown.frame.date)}`}
            // A slider that has focus is read out as its value changes: the loop stops for it, as it does for a step.
            onFocus={() => setPlaying(false)}
            onChange={(e) => go(Number(e.currentTarget.value))}
            className="h-11 min-w-40 flex-1 cursor-pointer accent-accent disabled:cursor-default disabled:opacity-40"
          />
        </div>
      </div>
      {strip(shown.year)}
      <p id={hint} className="text-sm text-fg-2 pointer-coarse:hidden">
        {play ? explore.keysHint : explore.keysHintStill}
      </p>
      {done && videoType && frames.length >= MIN_PLAY && (
        <div className="grid gap-2">
          {/* A flex column, not a grid: WebKit kept a grid's row one line high when a resize made the label wrap, until a repaint. */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            {making ? (
              <div className="flex items-center gap-3">
                <p className="num">{copy.video.making(making.n, making.total)}</p>
                <Button ref={cancelButton} variant="ghost" onClick={() => recording.current?.abort()}>
                  {copy.common.cancel}
                </Button>
              </div>
            ) : (
              // The WebM label (Firefox) is long and may need two lines: this button, and only this one, grows to fit them (never
              // under 44 px) instead of clipping its text. One line is the same 44 px as the kit's.
              <Button
                ref={saveButton}
                onClick={saveVideo}
                className="h-auto min-h-11 w-full py-2 text-balance sm:w-auto"
              >
                {videoType.startsWith('video/webm') ? copy.video.saveWebm : copy.video.save}
              </Button>
            )}
            <p className="text-sm text-fg-2">{copy.video.note}</p>
          </div>
          {videoProblem && <p className="text-sm text-bad">{videoProblem}</p>}
        </div>
      )}
    </div>
  )
}
