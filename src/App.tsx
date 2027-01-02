import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { fmt, Group, Segmented, Slider, Toggle } from './components/controls'
import { Keyboard } from './components/Keyboard'
import { LayerCard } from './components/LayerCard'
import { PART_COLORS, PerformancePanel } from './components/PerformancePanel'
import { RecordButton, type Recorded } from './components/RecordButton'
import { Scope } from './components/Scope'
import { engine } from './engine/engine'
import { useMidi } from './midi'
import {
  clonePatch,
  clonePerformance,
  copyMissing,
  exportBank,
  exportPatch,
  freeName,
  importFile,
  loadUserPatches,
  loadUserPerformances,
  normalizePatch,
  normalizePerformance,
  resetToFactory,
  singlePerformance,
  storeUserPatches,
  storeUserPerformances,
  upsertPatch,
  upsertPerformance,
} from './engine/library'
import { FACTORY, FACTORY_GROUPS, FACTORY_PERFORMANCES, userGroups } from './engine/presets'
import { noteName } from './engine/recording'
import { analogLayer, ARP_BEATS, ARP_MODES, defaultArp, defaultFx, defaultPlay, fmLayer, MAX_LAYERS, newPart, sampleLayer, type ArpMode, type ArpParams, type ArpRate, type Fx, type Layer, type LayerType, type Part, type Patch, type Performance, type PlayParams } from './engine/types'

const PERF_KEY = 'virtsyn.perf.v1'
const LEGACY_PATCH_KEY = 'virtsyn.patch.v1' // the single patch stored before performances existed
const ARP_HOLD_KEY = 'virtsyn.arpHold.v1'
const BEND_RANGE = 2 // semitones at full pitch-bend travel
const KEY_NOTES: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ';': 16,
}

function loadPerformance(): Performance {
  try {
    const raw = localStorage.getItem(PERF_KEY)
    if (raw) {
      const p = normalizePerformance(JSON.parse(raw))
      if (p) return p
    }
    const legacy = localStorage.getItem(LEGACY_PATCH_KEY)
    if (legacy) {
      const p = normalizePatch(JSON.parse(legacy))
      if (p) return singlePerformance(p)
    }
  } catch {
    // fall through to the default preset
  }
  return singlePerformance(clonePatch(FACTORY[0]))
}

function loadArpHold(): boolean {
  try {
    return localStorage.getItem(ARP_HOLD_KEY) === '1'
  } catch {
    return false
  }
}

export default function App() {
  const [perf, setPerf] = useState<Performance>(loadPerformance)
  const [selected, setSelected] = useState('')
  const [userPerfs, setUserPerfs] = useState<Performance[]>(loadUserPerformances)
  const samples = useSyncExternalStore(
    (fn) => engine.subscribe(fn),
    () => engine.sampleList,
  )
  const [active, setActive] = useState<Set<number>>(() => new Set())
  const [octave, setOctave] = useState(2)
  const [notice, setNotice] = useState('')
  const [arpHold, setArpHold] = useState(loadArpHold) // keep the arpeggiator's settings when changing patches
  const [userPatches, setUserPatches] = useState<Patch[]>(loadUserPatches)
  const state = useSyncExternalStore(
    (fn) => engine.subscribe(fn),
    () => engine.state,
  )

  useEffect(() => {
    engine.setPerformance(perf)
    try {
      localStorage.setItem(PERF_KEY, JSON.stringify(perf))
    } catch {
      // storage unavailable: the performance just won't persist
    }
  }, [perf])

  useEffect(() => {
    try {
      localStorage.setItem(ARP_HOLD_KEY, arpHold ? '1' : '0')
    } catch {
      // storage unavailable: the switch just won't be remembered
    }
  }, [arpHold])

  // The part being edited: the patch menu, layer stack and effects all belong to it.
  const part = perf.parts.find((p) => p.id === selected) ?? perf.parts[0]
  const partIndex = perf.parts.indexOf(part)
  const partId = part.id
  const patch = part.patch
  const setPatch = (u: Patch | ((p: Patch) => Patch)) =>
    setPerf((pf) => ({ ...pf, parts: pf.parts.map((p) => (p.id === partId ? { ...p, patch: typeof u === 'function' ? u(p.patch) : u } : p)) }))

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

  const setPlay = (p: Partial<PlayParams>) => setPatch((pt) => ({ ...pt, play: { ...pt.play, ...p } }))

  const setArp = (p: Partial<ArpParams>) => setPatch((pt) => ({ ...pt, arp: { ...pt.arp, ...p } }))

  const upload = async (layerId: string, file: File) => {
    try {
      const s = await engine.loadFile(file)
      setLayer(layerId, { sampleId: s.id, loop: false, loopStart: 0, loopEnd: 1, start: 0 })
      setNotice('')
    } catch {
      setNotice(`Couldn't decode “${file.name}” as audio.`)
    }
  }

  // ---- patch library ----
  // Every patch by number (what MIDI program changes use): the user's own first, then the factory bank.
  const all = [...userPatches, ...FACTORY]
  const isUser = (i: number) => i >= 0 && i < userPatches.length
  const currentIndex = (() => {
    const u = userPatches.findIndex((p) => p.name === patch.name)
    if (patch.category === 'User') return u
    const f = FACTORY.findIndex((p) => p.name === patch.name)
    return f >= 0 ? userPatches.length + f : u
  })()

  // A factory patch can be tweaked while playing, but only a copy of it in the User set can be saved.
  const readOnly = patch.category !== 'User' && currentIndex >= userPatches.length

  const loadPatchAt = (i: number) => {
    const p = all[(i + all.length) % all.length]
    if (!p) return
    // A held arpeggio that is running plays on through the change; anything else stops.
    if (!(arpHold && patch.arp.on)) {
      engine.panic()
      setActive(new Set())
    }
    const next = clonePatch(p)
    setPatch((pt) => (arpHold ? { ...next, arp: pt.arp } : next))
    setNotice('')
  }

  // ◀ ▶ follow the order of the menu, which groups the factory bank by type.
  const userMenu = userGroups(userPatches)
  const menuOrder = [...userMenu.flatMap((g) => g.items), ...FACTORY_GROUPS.flatMap((g) => g.items.map((i) => userPatches.length + i))]
  const stepPatch = (by: 1 | -1) => {
    const at = menuOrder.indexOf(currentIndex)
    const next = at < 0 ? (by > 0 ? 0 : menuOrder.length - 1) : (at + by + menuOrder.length) % menuOrder.length
    loadPatchAt(menuOrder[next])
  }

  const commitLibrary = (list: Patch[], message: string) => {
    setUserPatches(list)
    setNotice(storeUserPatches(list) ? message : 'The browser refused to store the patch library (storage full or disabled).')
  }

  const copyToUser = () => {
    const copy = { ...patch, name: freeName(userPatches, patch.name.trim() || 'Untitled'), category: 'User' }
    setPatch(copy)
    commitLibrary(upsertPatch(userPatches, copy), `Copied to your User set as “${copy.name}”. You can edit and save this one.`)
  }

  const copyAllToUser = () => {
    const list = copyMissing(userPatches, FACTORY)
    const added = list.length - userPatches.length
    commitLibrary(list, added ? `Copied ${added} factory patches to your User set. Patches you already had weren't changed.` : 'Your User set already has every factory patch.')
  }

  const resetUser = () => {
    const names = new Set(FACTORY.map((p) => p.name))
    const back = userPatches.filter((p) => names.has(p.name)).length
    const kept = userPatches.length - back
    const message = `Reset the User set to factory?\n\n${back} User patches with a factory name go back to the original sound, losing your changes. ${FACTORY.length - back} missing factory patches are added. ${kept} patches of your own stay as they are.\n\nThis can't be undone.`
    if (!window.confirm(message)) return
    const original = patch.category === 'User' ? FACTORY.find((p) => p.name === patch.name) : undefined
    if (original) {
      engine.panic()
      setActive(new Set())
      setPatch({ ...clonePatch(original), category: 'User' })
    }
    commitLibrary(resetToFactory(userPatches, FACTORY), `The User set is back to factory. ${kept} patches of your own were kept.`)
  }

  const savePatch = () => {
    if (readOnly) {
      setNotice('Factory patches are read only. Use “Copy to User” to keep your version.')
      return
    }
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

  // A microphone take becomes a one-layer sample patch, kept in the user's patches.
  const recordedPatch = (r: Recorded) => {
    const p: Patch = {
      name: r.sample.name,
      category: 'User',
      master: 0.8,
      play: defaultPlay(),
      arp: defaultArp(),
      layers: [sampleLayer({ sampleId: r.sample.id, loop: false, velSens: 0.6, amp: { a: 0.003, d: 0.3, s: 1, r: 0.25 } })],
      fx: { ...defaultFx(), reverb: { mix: 0.15, size: 0.5, damp: 0.4 } },
    }
    engine.panic()
    setActive(new Set())
    setPatch(p)
    const tuning = r.pitch ? `It was tuned from its detected pitch (${r.pitch}), so it plays in tune across the keys.` : 'No clear pitch was found, so middle C plays it as recorded.'
    commitLibrary(upsertPatch(userPatches, p), `Recorded ${fmt.time(r.seconds)} and saved it as the patch “${p.name}”. ${tuning}`)
  }

  // ---- performances ----
  const allPerfs = [...userPerfs, ...FACTORY_PERFORMANCES]
  const perfIndex = (() => {
    const u = userPerfs.findIndex((p) => p.name === perf.name)
    if (u >= 0 && perf.category === 'User') return u
    const f = FACTORY_PERFORMANCES.findIndex((p) => p.name === perf.name)
    return f >= 0 && perf.category === 'Factory' ? userPerfs.length + f : -1
  })()

  const loadPerfAt = (i: number) => {
    const p = allPerfs[i]
    if (!p) return
    engine.panic()
    setActive(new Set())
    const next = clonePerformance(p)
    setPerf(next)
    setSelected(next.parts[0].id)
    setNotice('')
  }

  const commitPerfs = (list: Performance[], message: string) => {
    setUserPerfs(list)
    setNotice(storeUserPerformances(list) ? message : 'The browser refused to store the performance (storage full or disabled).')
  }

  const savePerf = () => {
    const name = perf.name.trim()
    if (!name) {
      setNotice('Give the performance a name before saving.')
      return
    }
    const existed = userPerfs.some((p) => p.name === name)
    const named = { ...perf, name, category: 'User' }
    setPerf(named)
    commitPerfs(upsertPerformance(userPerfs, named), existed ? `Updated the performance “${name}”.` : `Saved the performance “${name}”.`)
  }

  const deletePerf = () => {
    const p = userPerfs[perfIndex]
    if (!p || !window.confirm(`Delete your performance “${p.name}”? This can't be undone.`)) return
    commitPerfs(
      userPerfs.filter((x) => x.name !== p.name),
      `Deleted the performance “${p.name}”.`,
    )
  }

  const setPart = (id: string, p: Partial<Part>) => setPerf((pf) => ({ ...pf, parts: pf.parts.map((x) => (x.id === id ? { ...x, ...p } : x)) }))

  // A new part starts as a copy of the one being edited; the patch menu then swaps in something else.
  const addPart = () => {
    const added = newPart(clonePatch(patch))
    setPerf((pf) => ({ ...pf, parts: [...pf.parts, added] }))
    setSelected(added.id)
    setNotice(`Part ${perf.parts.length + 1} added and selected. Pick its patch from the patch menu.`)
  }

  const removePart = (id: string) => setPerf((pf) => (pf.parts.length > 1 ? { ...pf, parts: pf.parts.filter((p) => p.id !== id) } : pf))

  // Split the keyboard between the first two parts (adding the second if there is only one).
  const split = (note: number) => {
    const added = perf.parts.length < 2 ? newPart(clonePatch(patch)) : null
    setPerf((pf) => ({
      ...pf,
      parts: [...pf.parts, ...(added ? [added] : [])].map((p, i) => (i === 0 ? { ...p, lo: 0, hi: note - 1 } : i === 1 ? { ...p, lo: note, hi: 127 } : p)),
    }))
    if (added) setSelected(added.id)
    setNotice(
      `Split at ${noteName(note)}: part 1 plays below it, part 2 from ${noteName(note)} up.${added ? ' Part 2 is new and selected. Pick its patch from the patch menu.' : ''}`,
    )
  }

  const zones = perf.parts.length > 1 ? perf.parts.map((p, i) => ({ p, i })).filter(({ p }) => p.enabled).map(({ p, i }) => ({
    lo: p.lo,
    hi: p.hi,
    color: PART_COLORS[i % PART_COLORS.length],
    label: `Part ${i + 1} (${p.patch.name}): ${noteName(p.lo)} to ${noteName(p.hi)}`,
  })) : []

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
  const { fx, play, arp } = patch

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>VirtSyn</h1>
          <p>Stacked stereo synthesizer</p>
        </div>

        <div className="library" role="group" aria-label={perf.parts.length > 1 ? `Patch library for part ${partIndex + 1}` : 'Patch library'}>
          <div className="library-row">
            <button type="button" onClick={() => stepPatch(-1)} aria-label="Previous patch">
              ◀
            </button>
            <select aria-label="Load patch" value={currentIndex} onChange={(e) => loadPatchAt(Number(e.target.value))}>
              {currentIndex < 0 && <option value={-1}>(unsaved patch)</option>}
              {userMenu.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.items.map((i) => (
                    <option key={i} value={i}>
                      {userPatches[i].name}
                    </option>
                  ))}
                </optgroup>
              ))}
              {FACTORY_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.items.map((i) => (
                    <option key={i} value={userPatches.length + i}>
                      {FACTORY[i].name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button type="button" onClick={() => stepPatch(1)} aria-label="Next patch">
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
              readOnly={readOnly}
              onChange={(e) => setPatch((pt) => ({ ...pt, name: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') savePatch()
              }}
            />
            <button type="button" onClick={savePatch} disabled={readOnly}>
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
          <div className="library-row">
            <span className={readOnly ? 'bank factory' : 'bank'}>{readOnly ? 'Factory · read only' : 'User · editable'}</span>
            <button type="button" onClick={copyToUser} disabled={!readOnly} title="Put this patch, with any changes you've made, in your User set">
              Copy to User
            </button>
            <button type="button" onClick={copyAllToUser} title="Add every factory patch your User set doesn't have yet">
              Copy all
            </button>
            <button type="button" onClick={resetUser} title="Put the factory patches in your User set back to their original sound">
              Reset User to factory…
            </button>
          </div>
        </div>

        <div className="master">
          <Slider label="Master" value={perf.master} min={0} max={1} onChange={(master) => setPerf((pf) => ({ ...pf, master }))} />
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
          <PerformancePanel
            perf={perf}
            selected={partId}
            user={userPerfs}
            factory={FACTORY_PERFORMANCES}
            currentIndex={perfIndex}
            onLoad={loadPerfAt}
            onName={(name) => setPerf((pf) => ({ ...pf, name }))}
            onSave={savePerf}
            onDelete={deletePerf}
            onSelect={setSelected}
            onPart={setPart}
            onAdd={addPart}
            onRemove={removePart}
            onSplit={split}
            onLayerAll={() => setPerf((pf) => ({ ...pf, parts: pf.parts.map((p) => ({ ...p, lo: 0, hi: 127 })) }))}
          />
          {perf.parts.length > 1 && (
            <h2 className="editing" style={{ '--part': PART_COLORS[partIndex % PART_COLORS.length] } as React.CSSProperties}>
              Part {partIndex + 1} · {patch.name || 'Untitled'}
              <span className="hint">The patch menu, layers and effects edit this part.</span>
            </h2>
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
              onNotice={setNotice}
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
            <span className="add-sep">or</span>
            <RecordButton label="Record mic → new sample patch" onRecorded={recordedPatch} onError={setNotice} />
          </div>
        </section>

        <aside className="fx" aria-label="Stereo effects">
          <h2>{perf.parts.length > 1 ? `Part ${partIndex + 1} effects` : 'Stereo effects'}</h2>
          <Slider label="Patch volume" value={patch.master} min={0} max={1} onChange={(master) => setPatch((pt) => ({ ...pt, master }))} />
          <Group title="Voice">
            <Segmented
              label="Voices"
              value={play.mono ? 'mono' : 'poly'}
              options={[
                { value: 'poly', label: 'Poly' },
                { value: 'mono', label: 'Mono' },
              ]}
              onChange={(v) => setPlay({ mono: v === 'mono' })}
            />
            <Segmented
              label="Glide"
              value={play.glide}
              options={[
                { value: 'off', label: 'Off' },
                { value: 'portamento', label: 'Porta' },
                { value: 'glissando', label: 'Gliss' },
              ]}
              onChange={(glide) => setPlay({ glide })}
            />
            {play.glide !== 'off' && <Slider label="Glide time" value={play.time} min={0.01} max={2} exp format={fmt.time} onChange={(time) => setPlay({ time })} />}
            {play.mono && <Toggle label="Legato (only overlapping notes glide)" checked={play.legato} onChange={(legato) => setPlay({ legato })} />}
          </Group>
          <Group title="Arpeggiator">
            <Toggle label="On" checked={arp.on} onChange={(on) => setArp({ on })} />
            <label className="pick">
              <span>Mode</span>
              <select value={arp.mode} onChange={(e) => setArp({ mode: e.target.value as ArpMode })}>
                {ARP_MODES.map(([mode, label]) => (
                  <option key={mode} value={mode}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="pick">
              <span>Rate</span>
              <select value={arp.rate} onChange={(e) => setArp({ rate: e.target.value as ArpRate })}>
                {Object.keys(ARP_BEATS).map((r) => (
                  <option key={r} value={r}>
                    {r.replace('T', ' triplet')}
                  </option>
                ))}
              </select>
            </label>
            <Slider label="Tempo" value={arp.bpm} min={40} max={240} step={1} format={(v) => `${Math.round(v)} BPM`} onChange={(bpm) => setArp({ bpm })} />
            <Slider label="Octaves" value={arp.octaves} min={1} max={4} step={1} format={fmt.int} onChange={(octaves) => setArp({ octaves })} />
            <Slider label="Gate" value={arp.gate} min={0.05} max={1} step={0.05} onChange={(gate) => setArp({ gate })} />
            <Slider label="Swing" value={arp.swing} min={0.5} max={0.75} step={0.01} onChange={(swing) => setArp({ swing })} />
            <Toggle label="Latch (keep playing after release)" checked={arp.latch} onChange={(latch) => setArp({ latch })} />
            <Toggle label="Hold (keep when changing patches)" checked={arpHold} onChange={setArpHold} />
          </Group>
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
        <Keyboard octave={octave} active={active} onNoteOn={noteOn} onNoteOff={noteOff} zones={zones} />
      </footer>
    </div>
  )
}
