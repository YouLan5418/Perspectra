import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import { disposeObject, group } from './craft.js'

function findHooks(root) {
  return {
    face: root.getObjectByName('Face') ?? null,
    doorAnchor: root.getObjectByName('DoorAnchor') ?? null,
    headTopSocket: root.getObjectByName('HeadTopSocket') ?? null,
  }
}

export function normalizeGlbScene(gltfScene, slotConfig = {}) {
  const { scale = 1, yOffset = 0, rotationY = 0, stylize } = slotConfig
  const scene = gltfScene
  scene.scale.multiplyScalar(scale)
  scene.position.y += yOffset
  scene.rotation.y += rotationY
  const converted = new Map()
  function lambert(mat) {
    if (!mat || mat.isMeshLambertMaterial) return mat
    if (converted.has(mat)) return converted.get(mat)
    const next = new T.MeshLambertMaterial()
    // Copy the shared Material properties, including blending, alpha test and depth flags.
    T.Material.prototype.copy.call(next, mat)
    if (mat.color) next.color.copy(mat.color)
    if (mat.emissive) next.emissive.copy(mat.emissive)
    for (const key of [
      'map',
      'alphaMap',
      'emissiveMap',
      'emissiveIntensity',
      'normalMap',
      'aoMap',
      'aoMapIntensity',
      'flatShading',
    ]) {
      if (mat[key] != null) next[key] = mat[key]
    }
    converted.set(mat, next)
    return next
  }
  scene.traverse(node => {
    if (!node.isMesh) return
    node.castShadow = node.receiveShadow = true
    if (stylize === 'lambert') {
      node.material = Array.isArray(node.material) ? node.material.map(lambert) : lambert(node.material)
    }
  })
  // Keep node references out of userData: Object3D.clone serializes it as JSON.
  scene.hooks = findHooks(scene)
  return scene
}

function parse(buffer, path) {
  return new Promise((resolve, reject) => new GLTFLoader().parse(buffer, path, resolve, reject))
}

function show(handle, model, source) {
  handle.current?.removeFromParent()
  handle.wrapper.add(model)
  handle.current = model
  handle.source = source
  handle.hooks = findHooks(model)
}

export class AssetRegistry {
  constructor(manifest, { baseUrl = './', enableRemoteGlb } = {}) {
    this.baseUrl = baseUrl
    const http = /^https?:$/.test(globalThis.location?.protocol ?? '')
    this.enableRemoteGlb = typeof globalThis.fetch === 'function' && (enableRemoteGlb ?? http)
    this.slots = new Map(
      Object.entries(manifest.slots).map(([id, config]) => [
        id,
        {
          config,
          handles: new Set(),
          source: 'procedural',
          template: null,
          version: 0,
        },
      ]),
    )
  }

  slot(slotId) {
    const slot = this.slots.get(slotId)
    if (!slot) throw new RangeError('Unknown asset slot: ' + slotId)
    return slot
  }

  mount(slotId, parent, fallbackFactory, { onUpgrade } = {}) {
    const slot = this.slot(slotId)
    let fallback = fallbackFactory()
    const handle = {
      slotId,
      wrapper: group(parent),
      current: null,
      source: 'procedural',
      hooks: {},
      onUpgrade,
      setFallback(g) {
        fallback = g
        if (handle.source === 'procedural') show(handle, fallback, 'procedural')
      },
      restore() {
        show(handle, fallback, 'procedural')
      },
    }
    handle.restore()
    slot.handles.add(handle)
    if (slot.template) {
      show(handle, clone(slot.template), slot.source)
      onUpgrade?.(handle)
    } else if (this.enableRemoteGlb && slot.config.glbUrl && !slot.version) {
      void this.probe(slot)
    }
    return handle
  }

  async probe(slot) {
    const version = ++slot.version
    let gltf
    try {
      const base = new URL(this.baseUrl, globalThis.location?.href)
      const url = new URL(slot.config.glbUrl, base)
      const response = await fetch(url)
      if (!response.ok || version !== slot.version) return
      const data = await response.arrayBuffer()
      if (version !== slot.version) return
      gltf = await parse(data, new URL('.', url).href)
    } catch (error) {
      // Optional assets can be absent/offline. Manual imports still report parse errors to the caller.
      if (version === slot.version) slot.probeError = error
      return
    }
    this.install(slot, version, gltf.scene, 'glb')
  }

  install(slot, version, scene, source) {
    if (version !== slot.version) {
      disposeObject(scene)
      return false
    }
    const template = normalizeGlbScene(scene, slot.config)
    // Instances share geometry and textures. Only the registry disposes the old template.
    const instances = Array.from(slot.handles, handle => [handle, clone(template)])
    const previous = slot.template
    slot.template = template
    slot.source = source
    for (const [handle, model] of instances) show(handle, model, source)
    if (previous) disposeObject(previous)
    for (const [handle] of instances) handle.onUpgrade?.(handle)
    return true
  }

  async swapFromFile(slotId, file) {
    const slot = this.slot(slotId)
    const version = ++slot.version
    const gltf = await parse(await file.arrayBuffer(), '')
    if (!this.install(slot, version, gltf.scene, 'file')) {
      return { ok: false, slotId, count: 0, reason: 'superseded' }
    }
    const first = slot.handles.values().next().value
    return { ok: true, slotId, count: slot.handles.size, hooks: first?.hooks ?? slot.template.hooks }
  }

  resetSlot(slotId) {
    const slot = this.slot(slotId)
    ++slot.version
    for (const handle of slot.handles) handle.restore()
    if (slot.template) disposeObject(slot.template)
    slot.template = null
    slot.source = 'procedural'
  }

  getStatus() {
    return Array.from(this.slots, ([slotId, { config, source, handles }]) => ({
      slotId,
      kind: config.kind,
      source,
      glbUrl: config.glbUrl,
      mountedCount: handles.size,
    }))
  }
}
