import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { fmt, Group, Slider, Toggle } from './components/controls'
import { Keyboard } from './components/Keyboard'
import { LayerCard, type SampleOption } from './components/LayerCard'
import { Scope } from './components/Scope'
import { engine } from './engine/engine'
import { useMidi } from './midi'
import { clonePatch, exportBank, exportPatch, importFile, loadUserPatches, normalizePatch, storeUserPatches, upsertPatch } from './engine/library'
import { CATEGORIES, FACTORY } from './engine/presets'
import { analogLayer, fmLayer, MAX_LAYERS, sampleLayer, type Fx, type Layer, type LayerType, type Patch } from './engine/types'

const STORE_KEY = 'virtsyn.patch.v1'
const BEND_RANGE = 2 // semitones at full pitch-bend travel
const KEY_NOTES: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ';': 16,
}

function loadPatch(): Patch {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (raw) {
      const p = normalizePatch(JSON.parse(raw))
      if (p) return p
    }
  } catch {
    // fall through to the default preset
  }
  return clonePatch(FACTORY[0])
}

const sampleOptions = (): SampleOption[] => [...engine.samples.values()].map((s) => ({ id: s.id, name: s.name }))

export default function App() {
  const [patch, setPatch] = useState<Patch>(loadPatch)
  const [samples, setSamples] = useState<SampleOption[]>(sampleOptions)
  const [active, setActive] = useState<Set<number>>(() => new Set())
  const [octave, setOctave] = useState(2)
  const [notice, setNotice] = useState('')
  const [userPatches, setUserPatches] = useState<Patch[]>(loadUserPatches)
  const state = useSyncExternalStore(
    (fn) => engine.subscribe(fn),
    () => engine.state,
  )

  useEffect(() => {
    engine.setPatch(patch)
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(patch))
    } catch {
      // storage unavailable: the patch just won't persist
    }
  }, [patch])

  const noteOn = useCallback((note: number, vel: number) => {
    engine.start()
    engine.noteOn(note, vel)
    setActive((s) => new Set(s).add(note))
  }, [])

  const noteOff = useCallback((note: number) => {
    engine.noteOff(note)
    setActive((s) => {
      const n = new Set(s)
      n.delete(note)
      return n
    })
  }, [])

  // Computer keyboard: A–; row plays, Z/X shift octave.
  const octaveRef = useRef(octave)
  octaveRef.current = octave
  useEffect(() => {
    const held = new Map<string, number>()
    // A dropdown picked with the mouse keeps keyboard focus, so the note keys would
    // type-to-select in it instead of playing. Release focus after a mouse pick;
    // keyboard users (who tabbed to it) keep focus and normal dropdown behaviour.
    let byPointer = false
    const pointer = () => {
      byPointer = true
    }
    const changed = (e: Event) => {
      if (byPointer && e.target instanceof HTMLSelectElement) e.target.blur()
    }
    const down = (e: KeyboardEvent) => {
      const viaPointer = byPointer
      byPointer = false
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target
      const key = e.key.toLowerCase()
      if (t instanceof HTMLSelectElement) {
        // Focus left behind by a mouse click (e.g. the same item was re-picked): hand the key to the synth.
        if (!viaPointer || !(key in KEY_NOTES || key === 'z' || key === 'x')) return
        e.preventDefault()
        t.blur()
      } else if (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox') return
      if (key === 'z') setOctave((o) => Math.max(0, o - 1))
      else if (key === 'x') setOctave((o) => Math.min(5, o + 1))
      else if (key in KEY_NOTES && !held.has(key)) {
        const note = (octaveRef.current + 2) * 12 + KEY_NOTES[key]
        held.set(key, note)
        noteOn(note, 0.8)
      }
    }
    const up = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase()
      const note = held.get(key)
      if (note !== undefined) {
        held.delete(key)
        noteOff(note)
      }
    }
    const blur = () => {
      held.forEach((note) => noteOff(note))
      held.clear()
    }
    window.addEventListener('pointerdown', pointer, true)
    document.addEventListener('change', changed)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('change', changed)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [noteOn, noteOff])

  // Sound can only start from a click or key press, so make sure the first one anywhere does it
  // (a MIDI note on its own isn't allowed to).
  useEffect(() => {
    const wake = () => {
      if (engine.state !== 'on') engine.start()
    }
    window.addEventListener('pointerdown', wake)
    window.addEventListener('keydown', wake)
    return () => {
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('keydown', wake)
    }
  }, [])

  const setLayer = (id: string, p: object) =>
    setPatch((pt) => ({ ...pt, layers: pt.layers.map((l) => (l.id === id ? ({ ...l, ...p } as Layer) : l)) }))

  const addLayer = (type: LayerType) =>
    setPatch((pt) => ({
      ...pt,
      layers: [...pt.layers, type === 'analog' ? analogLayer() : type === 'fm' ? fmLayer() : sampleLayer()],
    }))

  const setFx = <K extends keyof Fx>(k: K, p: Partial<Fx[K]>) =>
    setPatch((pt) => ({ ...pt, fx: { ...pt.fx, [k]: { ...pt.fx[k], ...p } } }))

  const upload = async (layerId: string, file: File) => {
    try {
      const s = await engine.loadFile(file)
      setSamples(sampleOptions())
      setLayer(layerId, { sampleId: s.id, loop: false, loopStart: 0, loopEnd: 1, start: 0 })
      setNotice('')
    } catch {
      setNotice(`Couldn't decode “${file.name}” as audio.`)
    }
  }

  // ---- patch library ----
  // Every patch in browsing order: the user's own first, then the factory bank.
  const all = [...userPatches, ...FACTORY]
  const isUser = (i: number) => i >= 0 && i < userPatches.length
  const currentIndex = (() => {
    const u = userPatches.findIndex((p) => p.name === patch.name)
    if (u >= 0 && patch.category === 'User') return u
    const f = FACTORY.findIndex((p) => p.name === patch.name)
    return f >= 0 ? userPatches.length + f : u
  })()

  const loadPatchAt = (i: number) => {
    const p = all[(i + all.length) % all.length]
    if (!p) return
    engine.panic()
    setActive(new Set())
    setPatch(clonePatch(p))
    setNotice('')
  }

  const commitLibrary = (list: Patch[], message: string) => {
    setUserPatches(list)
    setNotice(storeUserPatches(list) ? message : 'The browser refused to store the patch library (storage full or disabled).')
  }

  const savePatch = () => {
    const name = patch.name.trim()
    if (!name) {
      setNotice('Give the patch a name before saving.')
      return
    }
    const existed = userPatches.some((p) => p.name === name)
    const named = { ...patch, name, category: 'User' }
    setPatch(named)
    commitLibrary(upsertPatch(userPatches, named), existed ? `Updated “${name}”.` : `Saved “${name}” to your patches.`)
  }

  const deletePatch = () => {
    if (!isUser(currentIndex)) return
    const name = userPatches[currentIndex].name
    if (!window.confirm(`Delete your patch “${name}”? This can't be undone.`)) return
    commitLibrary(
      userPatches.filter((p) => p.name !== name),
      `Deleted “${name}”.`,
    )
  }

  const importPatches = async (files: FileList) => {
    let list = userPatches
    let first: Patch | null = null
    const failed: string[] = []
    for (const file of Array.from(files)) {
      try {
        for (const p of await importFile(file)) {
          list = upsertPatch(list, p)
          first ??= p
        }
      } catch {
        failed.push(file.name)
      }
    }
    if (first) {
      engine.panic()
      setPatch({ ...clonePatch(first), category: 'User' })
    }
    const count = list.length - userPatches.length
    const msg = first ? `Imported into your patches (${count} new).` : ''
    commitLibrary(list, [msg, failed.length ? `Not a VirtSyn patch file: ${failed.join(', ')}.` : ''].filter(Boolean).join(' '))
  }

  // External MIDI keyboard. Program change picks a patch by its position in the list.
  const midi = useMidi({
    noteOn,
    noteOff,
    sustain: (on) => engine.sustain(on),
    bend: (v) => engine.bend(v * BEND_RANGE),
    mod: (v) => engine.mod(v),
    program: (n) => {
      if (n < all.length) loadPatchAt(n)
    },
    panic: () => {
      engine.panic()
      setActive(new Set())
    },
  })

  const full = patch.layers.length >= MAX_LAYERS
  const { fx } = patch

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>VirtSyn</h1>
          <p>Stacked stereo synthesizer</p>
        </div>

        <div className="library" role="group" aria-label="Patch library">
          <div className="library-row">
            <button type="button" onClick={() => loadPatchAt(currentIndex - 1)} aria-label="Previous patch">
              ◀
            </button>
            <select aria-label="Load patch" value={currentIndex} onChange={(e) => loadPatchAt(Number(e.target.value))}>
              {currentIndex < 0 && <option value={-1}>(unsaved patch)</option>}
              {userPatches.length > 0 && (
                <optgroup label="Your patches">
                  {userPatches.map((p, i) => (
                    <option key={p.name} value={i}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {CATEGORIES.map((cat) => (
                <optgroup key={cat} label={cat}>
                  {FACTORY.map((p, i) =>
                    p.category === cat ? (
                      <option key={i} value={userPatches.length + i}>
                        {p.name}
                      </option>
                    ) : null,
                  )}
                </optgroup>
              ))}
            </select>
            <button type="button" onClick={() => loadPatchAt(currentIndex + 1)} aria-label="Next patch">
              ▶
            </button>
            <span className="hint">{all.length} patches</span>
          </div>
          <div className="library-row">
            <input
              type="text"
              aria-label="Patch name"
              placeholder="Patch name"
              maxLength={60}
              value={patch.name}
              onChange={(e) => setPatch((pt) => ({ ...pt, name: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') savePatch()
              }}
            />
            <button type="button" onClick={savePatch}>
              Save
            </button>
            <button type="button" onClick={deletePatch} disabled={!isUser(currentIndex)}>
              Delete
            </button>
            <label className="file-button">
              Import…
              <input
                type="file"
                accept=".json,application/json"
                multiple
                onChange={(e) => {
                  if (e.target.files?.length) importPatches(e.target.files)
                  e.target.value = ''
                }}
              />
            </label>
            <button type="button" onClick={() => exportPatch(patch)}>
              Export
            </button>
            <button type="button" onClick={() => exportBank(userPatches)} disabled={userPatches.length === 0} title="Download all of your saved patches as one file">
              Export all
            </button>
          </div>
        </div>

        <div className="master">
          <Slider label="Master" value={patch.master} min={0} max={1} onChange={(master) => setPatch((pt) => ({ ...pt, master }))} />
        </div>

        <Scope />

        <div className={`status ${state}`} role="status">
          {state === 'on' && (
            <>
              <strong>Audio on</strong>
              <span>{((engine.ctx?.sampleRate ?? 0) / 1000).toFixed(1)} kHz · stereo</span>
            </>
          )}
          {state === 'off' && (
            <button type="button" className="primary" onClick={() => engine.start()}>
              Start audio
            </button>
          )}
          {state === 'starting' && <strong>Starting…</strong>}
          {state === 'error' && (
            <>
              <strong>Audio failed to start</strong>
              <span>{engine.error}</span>
            </>
          )}
        </div>
      </header>

      <main>
        <section className="stack" aria-label="Layer stack">
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {patch.layers.map((layer, i) => (
            <LayerCard
              key={layer.id}
              layer={layer}
              index={i}
              samples={samples}
              onChange={(p) => setLayer(layer.id, p)}
              onRemove={() => setPatch((pt) => ({ ...pt, layers: pt.layers.filter((l) => l.id !== layer.id) }))}
              onUpload={(f) => upload(layer.id, f)}
            />
          ))}
          {patch.layers.length === 0 && <p className="empty">The stack is empty. Add a layer to make sound.</p>}
          <div className="add-row">
            <span>Add layer</span>
            <button type="button" className="add analog" disabled={full} onClick={() => addLayer('analog')}>
              Analog
            </button>
            <button type="button" className="add fm" disabled={full} onClick={() => addLayer('fm')}>
              FM
            </button>
            <button type="button" className="add sample" disabled={full} onClick={() => addLayer('sample')}>
              Sample
            </button>
            {full && <span className="hint">Maximum of {MAX_LAYERS} layers</span>}
          </div>
        </section>

        <aside className="fx" aria-label="Stereo effects">
          <h2>Stereo effects</h2>
          <Group title="Chorus">
            <Slider label="Mix" value={fx.chorus.mix} min={0} max={1} onChange={(mix) => setFx('chorus', { mix })} />
            <Slider label="Rate" value={fx.chorus.rate} min={0.05} max={6} exp format={fmt.hz} onChange={(rate) => setFx('chorus', { rate })} />
            <Slider label="Depth" value={fx.chorus.depth} min={0} max={1} onChange={(depth) => setFx('chorus', { depth })} />
          </Group>
          <Group title="Delay">
            <Slider label="Mix" value={fx.delay.mix} min={0} max={1} onChange={(mix) => setFx('delay', { mix })} />
            <Slider label="Time" value={fx.delay.time} min={0.03} max={1.5} exp format={fmt.time} onChange={(time) => setFx('delay', { time })} />
            <Slider label="Feedback" value={fx.delay.feedback} min={0} max={0.95} onChange={(feedback) => setFx('delay', { feedback })} />
            <Toggle label="Ping-pong (left ↔ right)" checked={fx.delay.pingPong} onChange={(pingPong) => setFx('delay', { pingPong })} />
          </Group>
          <Group title="Reverb">
            <Slider label="Mix" value={fx.reverb.mix} min={0} max={1} onChange={(mix) => setFx('reverb', { mix })} />
            <Slider label="Size" value={fx.reverb.size} min={0} max={1} onChange={(size) => setFx('reverb', { size })} />
            <Slider label="Damping" value={fx.reverb.damp} min={0} max={1} onChange={(damp) => setFx('reverb', { damp })} />
          </Group>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              engine.panic()
              setActive(new Set())
            }}
          >
            All notes off
          </button>
        </aside>
      </main>

      <footer className="keys">
        <div className="keys-bar">
          <div className="octave">
            <button type="button" onClick={() => setOctave((o) => Math.max(0, o - 1))} aria-label="Octave down">
              −
            </button>
            <span>
              Octave C{octave}–C{octave + 3}
            </span>
            <button type="button" onClick={() => setOctave((o) => Math.min(5, o + 1))} aria-label="Octave up">
              +
            </button>
          </div>
          <div className="midi">
            <span className="led" ref={midi.ledRef} aria-hidden="true" />
            <strong>MIDI</strong>
            {midi.status === 'unsupported' && <span className="hint">not available in this browser — use Chrome, Edge or Firefox</span>}
            {midi.status === 'pending' && <span className="hint">waiting for permission…</span>}
            {midi.status === 'denied' && (
              <>
                <span className="hint">access was blocked</span>
                <button type="button" onClick={midi.connect}>
                  Retry
                </button>
              </>
            )}
            {midi.status === 'ready' && midi.inputs.length === 0 && <span className="hint">no keyboard detected — plug one in</span>}
            {midi.status === 'ready' && midi.inputs.length > 0 && (
              <>
                <select aria-label="MIDI input" value={midi.inputId} onChange={(e) => midi.setInputId(e.target.value)}>
                  <option value="all">All inputs ({midi.inputs.length})</option>
                  {midi.inputs.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
                <select aria-label="MIDI channel" value={midi.channel} onChange={(e) => midi.setChannel(Number(e.target.value))}>
                  <option value={0}>All channels</option>
                  {Array.from({ length: 16 }, (_, i) => (
                    <option key={i} value={i + 1}>
                      Channel {i + 1}
                    </option>
                  ))}
                </select>
                {state !== 'on' && <span className="hint">click anywhere to enable sound</span>}
              </>
            )}
          </div>
          <span className="hint">
            Play with the mouse, a MIDI keyboard, or keys <kbd>A</kbd>–<kbd>;</kbd> (black keys on <kbd>W</kbd> <kbd>E</kbd> <kbd>T</kbd>{' '}
            <kbd>Y</kbd> <kbd>U</kbd> <kbd>O</kbd> <kbd>P</kbd>). <kbd>Z</kbd>/<kbd>X</kbd> shift octave.
          </span>
        </div>
        <Keyboard octave={octave} active={active} onNoteOn={noteOn} onNoteOff={noteOff} />
      </footer>
    </div>
  )
}
