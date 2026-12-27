import * as T from 'three'
import manifest from '../../assets/manifest.json' with { type: 'json' }
import roster from '../../assets/roster.json' with { type: 'json' }
import { AssetRegistry } from '../core/asset-loader.js'
import { clamp } from '../core/navigation.js'
import { createTeleportBeam } from '../world/beacons.js'
import { createTuanzi } from '../tuanzi/builder.js'
import { EXPRESSIONS } from '../tuanzi/face-texture.js'

export const characters = roster.characters
export const displayName = spec =>
  spec.playable ? spec.name + (spec.id === 'rover-m' ? '（男）' : '（女）') : spec.name
export const $ = selector => document.querySelector(selector)
export const damp = (speed, dt) => 1 - Math.exp(-speed * dt)
export const pressed = (node, on) => node.setAttribute('aria-pressed', String(on))

const paths = {
  mark: 'M2 16Q7 12 12 16T22 16M3 20Q7 16 12 20T21 20M5 12a7 7 0 0 1 14 0M12 1v2M2 5l2 2M22 5l-2 2M12 7l1 2 2 1-2 1-1 2-1-2-2-1 2-1Z',
  map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15',
  group: 'M4 14a5 5 0 1 0 10 0 5 5 0 1 0-10 0M10 9a5.5 5.5 0 1 1 4 5M6 13v1m4-1v1M3 20h17',
  sun: 'M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  eve: 'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14ZM17 2v6m-3-3h6',
  rain: 'M5 15a4 4 0 0 1 0-8 6 6 0 0 1 12-.1 4 4 0 0 1 2 8M9 14l-2 5m6-4-2 6m6-7-2 5',
  cube: 'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M8 5l9 5',
  eye: 'M2 12q10-15 20 0-10 15-20 0ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 3l18 18',
  beacon: 'M12 2l4 7-4 7-4-7ZM5 6q-3 7 7 15 10-8 7-15M3 20q1 2 9 2t9-2',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  users: 'M4 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M15 4a4 4 0 0 1 0 8M2 20a6 6 0 0 1 12 0m2-6q6 0 6 6',
  close: 'M5 5l14 14M5 19 19 5',
  door: 'M3 21h18M5 21V4l13-2v19M14 12h.4',
  upload: 'M12 16V2M7 7l5-5 5 5M3 15v5h18v-5',
}
export function icon(name) {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[name] +
    '"/></svg>'
  )
}

function toolbar(showcase) {
  const bar = $('#toolbar')
  const controls = document.createElement('div')
  controls.className = 'tools paper'
  controls.append(...bar.children)
  controls.insertAdjacentHTML(
    'beforeend',
    `
    <button id="weather" title="切换天气 (T)"></button>
    <button id="asset-open" title="模型替换 (G)" aria-label="模型替换" data-icon="cube"><span>模型</span></button>
    <button id="hide" title="隐藏界面 (H)" aria-label="隐藏界面" data-icon="eye"></button>`,
  )
  bar.innerHTML = `
    <div class="brand paper">${icon('mark')}<div><small>第二索拉</small><strong>未名之梦</strong></div></div>
    <nav class="paper switcher" aria-label="切换预览页">
      <a href="./index.html" ${showcase ? '' : 'aria-current="page"'}>${icon('map')}箱庭大地图</a>
      <a href="./showcase.html" ${showcase ? 'aria-current="page"' : ''}>${icon('group')}团子展台</a>
    </nav>`
  bar.append(controls)
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <button id="recover" class="paper" title="恢复界面 (H)" aria-label="恢复界面" hidden>显示界面</button>
    <aside class="paper drawer hud" id="assets" aria-label="模型替换" hidden>
      <div class="section-head"><h2>模型替换</h2><button class="close" data-icon="close" aria-label="关闭模型替换"></button></div>
      <label for="slots">当前槽位</label>
      <select id="slots"></select>
      <small id="source"></small>
      <label class="drop">${icon('upload')}拖入或选择模型文件
        <small>GLB / 单文件 glTF</small>
        <input type="file" id="file" accept=".glb,.gltf" />
      </label>
      <button class="wide" id="restore">恢复程序化</button>
      <p>替换只对本页有效。刷新后重新读取本地模型。</p>
      <output id="import-result"></output>
    </aside>
    <div id="toast" class="paper hud" role="status" hidden></div>`,
  )
  for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon))
}

function modelPanel(registry, slots, onDrawer) {
  const panel = $('#assets'),
    select = $('#slots'),
    result = $('#import-result')
  for (const [id, title] of slots) select.add(new Option(title, id))
  const sourceLabels = { procedural: '程序化', glb: '本地 GLB', file: '自定义 GLB' }
  function refresh() {
    const status = registry.slot(select.value)
    const label = sourceLabels[status.source]
    $('#source').textContent = label + ' · ' + select.value
    $('#restore').disabled = status.source === 'procedural'
    if ($('#model-source')) $('#model-source').textContent = '模型来源 · ' + label + '  ↗'
    if (status.probeError && status.source === 'procedural') result.textContent = '本地模型读取失败，已保留程序化模型。'
  }
  function choose(id) {
    select.value = id
    result.textContent = ''
    refresh()
  }
  function open(visible = true) {
    if (visible) onDrawer()
    panel.hidden = !visible
    if (visible) refresh()
  }
  select.onchange = () => choose(select.value)
  $('#asset-open').onclick = () => open(panel.hidden)
  $('#assets .close').onclick = () => open(false)
  $('#restore').onclick = () => {
    registry.resetSlot(select.value)
    result.textContent = '已恢复程序化模型'
    refresh()
  }
  async function replace(file) {
    if (!file) return
    const id = select.value
    open()
    result.textContent = '正在导入…'
    try {
      if (!/\.(glb|gltf)$/i.test(file.name)) throw Error('请选择 .glb 或 .gltf 文件')
      if (/\.gltf$/i.test(file.name)) {
        const { buffers = [], images = [] } = JSON.parse(await file.text())
        if ([...buffers, ...images].some(item => item.uri && !item.uri.startsWith('data:'))) {
          throw Error('请在 Blender 中导出内嵌贴图和缓冲区的单文件 GLB。')
        }
      }
      const swap = await registry.swapFromFile(id, file)
      if (swap.ok && id === select.value) result.textContent = file.name + ' 已载入'
    } catch (error) {
      if (id === select.value) result.textContent = '导入失败 · ' + error.message
    }
    refresh()
  }
  $('#file').onchange = event => {
    void replace(event.target.files[0])
    event.target.value = ''
  }
  window.addEventListener('dragover', event => {
    event.preventDefault()
    if (event.dataTransfer.types.includes('Files')) open()
  })
  window.addEventListener('drop', event => {
    event.preventDefault()
    void replace(event.dataTransfer.files[0])
  })
  refresh()
  return { open, choose, refresh }
}

// Both entry points use the same lighting, camera conventions and asset controls.
// No network probe is made when opened from disk or for a slot the server did not find.
export function createStage({ showcase = false, slots, onDrawer = () => {} }) {
  toolbar(showcase)
  const canvas = $('#stage')
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true })
  if (!gl) {
    $('#loading').textContent = '此浏览器未启用 WebGL 2，请开启图形加速后重新打开。'
    return
  }
  const renderer = new T.WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true })
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(28, 1, 0.08, 1000)
  const registry = new AssetRegistry(manifest, { enableRemoteGlb: false })
  const models = modelPanel(registry, slots, onDrawer)
  if (/^https?:$/.test(location.protocol)) {
    const found = new Set((document.documentElement.dataset.models || '').split(' ').map(decodeURIComponent))
    for (const id of slots.keys()) {
      const slot = registry.slot(id)
      if (found.has(slot.config.glbUrl)) void registry.probe(slot).then(models.refresh)
    }
  }
  const light = new T.HemisphereLight(0xffffff, 0xffdfc7, 1.95)
  const sun = new T.DirectionalLight(0xfff2d8, 1.9)
  const rim = new T.DirectionalLight(0xc6f6ff, 0.75)
  sun.position.set(-5, 10, 6)
  rim.position.set(3, 4, -5)
  scene.add(light, sun, rim)
  const themes = [
    ['sun', '晴日', 0xf8ffff, 0xffe2cf, 1.9, 0xfff2d9, 1.95],
    ['eve', '暮色', 0xc0bdff, 0xffb694, 1.58, 0xffb675, 2.05],
    ['rain', '细雨', 0xd3e7ff, 0xb7c4d1, 2.22, 0xe1efff, 0.9],
  ]
  let index = 0
  function weather(next) {
    index = next % themes.length
    const [id, title, sky, ground, intensity, tint, power] = themes[index]
    document.body.dataset.weather = id
    light.color.set(sky)
    light.groundColor.set(ground)
    light.intensity = intensity
    sun.color.set(tint)
    sun.intensity = power
    $('#weather').innerHTML = icon(id) + '<span>' + title + '</span>'
    $('#weather').setAttribute('aria-label', title + '，切换天气')
  }
  weather(0)
  $('#weather').onclick = () => weather(index + 1)
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  function hide() {
    const hidden = document.body.classList.toggle('clean')
    $('#recover').hidden = !hidden
    if (hidden) {
      models.open(false)
      onDrawer()
      $('#atlas')?.close()
    }
    window.dispatchEvent(new Event('resize'))
  }
  $('#hide').onclick = hide
  $('#recover').onclick = hide
  window.addEventListener('keydown', event => {
    if (event.repeat || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return
    if (
      document.body.classList.contains('clean') &&
      (event.code === 'KeyG' || (!showcase && ['KeyM', 'KeyJ'].includes(event.code)))
    )
      hide()
    if (event.code === 'KeyH') hide()
    if (event.code === 'KeyT') weather(index + 1)
    if (event.code === 'Escape') models.open(false)
    if (event.code === 'KeyG' && !document.body.classList.contains('clean')) models.open($('#assets').hidden)
  })
  let toastTimeout
  function toast(message, duration = 2600) {
    const notice = $('#toast')
    clearTimeout(toastTimeout)
    notice.textContent = message
    notice.hidden = false
    toastTimeout = setTimeout(() => {
      notice.hidden = true
    }, duration)
  }
  const resize = () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio, showcase ? 2 : 1.5))
    renderer.setSize(innerWidth, innerHeight, false)
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
  }
  resize()
  window.addEventListener('resize', resize)
  const ray = new T.Raycaster()
  function cast(event) {
    ray.setFromCamera({ x: (event.clientX / innerWidth) * 2 - 1, y: 1 - (event.clientY / innerHeight) * 2 }, camera)
    return ray
  }
  function animate(tick) {
    let last,
      elapsed = 0
    const loading = $('#loading')
    renderer.setAnimationLoop(time => {
      const dt = last === undefined ? 0 : clamp((time - last) / 1000, 0, 0.12)
      last = time
      elapsed += dt
      tick(elapsed, dt, themes[index][0], motion.matches)
      renderer.render(scene, camera)
      if (!loading.hidden) loading.hidden = true
    })
  }
  return { scene, camera, canvas, renderer, registry, models, cast, animate, toast, motion }
}

function turntable(scene) {
  const base = new T.Group()
  scene.add(base)
  function layer(radius, top, thickness, color) {
    const mesh = new T.Mesh(
      new T.CylinderGeometry(radius, radius * 0.99, thickness, 112),
      new T.MeshStandardMaterial({
        color,
        roughness: 0.72,
        metalness: 0.06,
      }),
    )
    mesh.position.y = top - thickness / 2
    base.add(mesh)
  }
  layer(0.97, -0.183, 0.082, 0x517b7a)
  layer(0.994, -0.15, 0.035, 0xf1b653)
  layer(1, -0.035, 0.117, 0xeac697)
  layer(0.996, 0, 0.045, 0xfff1d3)
  layer(0.83, 0.001, 0.004, 0xefe5c9)
  const gold = new T.MeshBasicMaterial({ color: 0xe7b652 })
  for (const radius of [0.81, 0.84, 0.973]) {
    const ring = new T.Mesh(new T.TorusGeometry(radius, 0.005, 6, 112), gold)
    ring.rotation.x = Math.PI * 0.5
    ring.position.y = 0.004
    base.add(ring)
  }
  const marks = new T.InstancedMesh(new T.OctahedronGeometry(1), new T.MeshLambertMaterial({ color: 0x43a6ab }), 48)
  const pin = new T.Object3D()
  for (let i = 0; i < marks.count; i++) {
    const a = (Math.PI * i) / 24
    pin.position.set(Math.sin(a) * 0.905, 0.007, Math.cos(a) * 0.905)
    pin.rotation.y = a
    pin.scale.set(i % 4 ? 0.009 : 0.028, 0.006, i % 4 ? 0.017 : 0.052)
    pin.updateMatrix()
    marks.setMatrixAt(i, pin.matrix)
  }
  base.add(marks)
  // Each back-row character stands on its own stone riser.
  const steps = Array.from({ length: 7 }, () => {
    const step = new T.Mesh(new T.CylinderGeometry(0.72, 0.8, 0.52, 48), new T.MeshLambertMaterial({ color: 0xffebc8 }))
    scene.add(step)
    return step
  })
  const dust = new T.BufferGeometry()
  const points = []
  for (let i = 0; i < 96; i++) {
    const radius = 1.35 + (i % 23) * 0.052
    points.push(Math.cos(i * 2.4) * radius, (i % 17) * 0.16 - 0.25, Math.sin(i * 2.4) * radius)
  }
  dust.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  const motes = new T.Points(
    dust,
    new T.PointsMaterial({ color: 0xfffbe0, size: 0.019, transparent: true, opacity: 0.88, depthWrite: false }),
  )
  scene.add(motes)
  return { base, steps, motes }
}

// Render the actual procedural models once into the local roster thumbnails.
const portraitFraming = {
  abu: { x: 0, y: 0.48, z: 4.25 },
  roccia: { x: -0.11, y: 0.56, z: 3.55 },
  summer: { x: 0, y: 0.54, z: 3.25 },
  cart: { x: 0, y: 0.52, z: 3.15 },
  changli: { x: 0, y: 0.52, z: 3.15 },
  chisa: { x: 0, y: 0.52, z: 3.1 },
  phoebe: { x: 0, y: 0.52, z: 3.15 },
  buling: { x: 0, y: 0.52, z: 3.1 },
  verina: { x: 0, y: 0.52, z: 3.05 },
}

function portrait(renderer, scene, model, index) {
  const card = document.createElement('button')
  card.dataset.character = model.id
  card.setAttribute('aria-label', displayName(model.spec))
  card.title = displayName(model.spec) + ' · ' + model.spec.role
  card.style.setProperty('--hair', model.spec.hairColor)
  card.style.setProperty('--outfit', model.spec.outfitColor)
  const preview = document.createElement('canvas')
  preview.width = preview.height = 116
  const frameCfg = portraitFraming[model.id] ?? { x: 0, y: 0.48, z: 2.95 }
  const lens = new T.PerspectiveCamera(28, 1, 0.1, 15)
  lens.position.set(frameCfg.x + 0.12, frameCfg.y + 0.34, frameCfg.z)
  lens.lookAt(frameCfg.x, frameCfg.y, 0)
  scene.add(model.root)
  renderer.render(scene, lens)
  preview.getContext('2d').drawImage(renderer.domElement, 0, 0, 116, 116)
  model.root.removeFromParent()
  const caption = document.createElement('span')
  caption.textContent = model.spec.playable ? model.spec.shortName : model.spec.name
  card.append(preview, caption)
  card.dataset.index = index
  $('#roster').append(card)
  return card
}

const expressions = { idle: '待机', happy: '开心', surprised: '惊讶', focus: '专注', sleepy: '犯困' }
const emotes = ['◕‿◕', '^ ▽ ^', '◉ o ◉', '•̀ ᵕ •́', '－ ᴗ －']

const groupRadius = 6.7
export function groupPose(index) {
  const back = index < 7
  const column = back ? index - 3 : index - 9.5
  return {
    x: column * (back ? 1.82 : 1.74),
    y: back ? 0.52 : 0,
    z: (back ? -1.06 : 1.48) - column * column * 0.055,
    yaw: -column * 0.067,
  }
}

export function start() {
  const slots = new Map(characters.map(spec => ['tuanzi:' + spec.id, displayName(spec)]))
  const stage = createStage({ showcase: true, slots })
  if (!stage) return
  const { scene, camera, canvas, renderer, registry, models, cast, animate, toast, motion } = stage
  const actors = characters.map(spec => createTuanzi(spec, { assetRegistry: registry }))
  const byId = new Map(actors.map(actor => [actor.id, actor]))
  const ratio = renderer.getPixelRatio()
  renderer.setPixelRatio(1)
  renderer.setSize(116, 116, false)
  const cards = actors.map((actor, i) => portrait(renderer, scene, actor, i))
  renderer.setPixelRatio(ratio)
  renderer.setSize(innerWidth, innerHeight, false)
  // These reference cards identify the base character even after importing a replacement.
  const outlines = []
  for (const actor of actors) {
    scene.add(actor.root)
    actor.root.traverse(node => {
      if (node.userData.isOutline) outlines.push(node)
    })
  }
  const { base, steps, motes } = turntable(scene)
  const beams = createTeleportBeam(scene)
  let selected = byId.get('abu'),
    mode = 'solo',
    action = 'idle'
  let tower = [selected, byId.get('summer'), byId.get('cart')]
  let zoom = 1,
    yaw = 0,
    pitch = 0.23,
    playing = 0,
    greeting = 0,
    focused = false
  const target = new T.Vector3(0, 0.46, 0),
    aim = target.clone()
  let distance = 0,
    middleWidth = 0,
    availableHeight = 0
  const spin = $('#spin')
  const groupButton = $('#all')
  const cheerLabel = groupButton.textContent

  function frame() {
    const clean = document.body.classList.contains('clean')
    const narrow = matchMedia(
      '(max-width:850px) and (min-height:561px), (max-width:850px) and (orientation:portrait)',
    ).matches
    const right = $('.inspector').getBoundingClientRect()
    const left = $('.collection').getBoundingClientRect()
    const bounds = {
      left: !clean && !narrow ? left.right + 6 : 0,
      right: !clean && !narrow ? right.left - 6 : innerWidth,
      top: !clean ? $('#modes').getBoundingClientRect().bottom + 8 : 0,
      bottom: clean ? innerHeight : narrow ? left.top - 4 : $('.camera-hint').getBoundingClientRect().top - 8,
    }
    middleWidth = Math.max(100, bounds.right - bounds.left)
    availableHeight = Math.max(100, bounds.bottom - bounds.top)
    camera.setViewOffset(
      innerWidth,
      innerHeight,
      (innerWidth - bounds.left - bounds.right) / 2,
      (innerHeight - bounds.top - bounds.bottom) / 2,
      innerWidth,
      innerHeight,
    )
  }
  window.addEventListener('resize', frame)
  new ResizeObserver(frame).observe($('.inspector'))
  function selectExpression(expr) {
    selected.setExpression(expr)
    for (const button of $('#expressions').children) pressed(button, button.dataset.expression === expr)
  }
  function setAction(kind) {
    action = kind
    playing = 0
    selected.setTeleportProgress('in', 1)
    if (kind === 'warp') beams.spawn(selected.root.position)
    for (const button of $('#actions').children) pressed(button, button.dataset.action === kind)
  }
  function profile() {
    const { spec } = selected
    for (const card of cards) pressed(card, card.dataset.character === spec.id)
    $('#name').textContent = displayName(spec)
    $('#number').textContent = 'NO. ' + String(actors.indexOf(selected) + 1).padStart(2, '0') + '  /  13'
    $('#role').textContent = spec.role
    $('#tags').replaceChildren(
      ...spec.tags.map(tag => {
        const span = document.createElement('span')
        span.textContent = tag
        return span
      }),
    )
    $('.profile').style.setProperty('--accent', spec.outfitColor)
    models.choose('tuanzi:' + spec.id)
    selectExpression(spec.defaultExpression)
  }
  function layerControls() {
    for (const button of $('#counts').children) pressed(button, +button.dataset.count === tower.length)
    $('#layers').replaceChildren(
      ...tower.map((actor, index) => {
        const label = document.createElement('label')
        label.textContent = index === 0 ? '底座' : '第 ' + (index + 1) + ' 层'
        const select = document.createElement('select')
        select.setAttribute('aria-label', '第 ' + (index + 1) + ' 层角色')
        for (const option of actors)
          select.add(
            new Option(
              option.spec.playable ? option.spec.shortName : option.spec.name,
              option.id,
              false,
              option === actor,
            ),
          )
        select.onchange = () => {
          const next = byId.get(select.value),
            old = tower.indexOf(next)
          if (old !== -1) tower[old] = actor
          tower[index] = next
          selected = next
          layout()
          $('#layers').children[index].querySelector('select').focus({ preventScroll: true })
        }
        label.append(select)
        return label
      }),
    )
  }
  const isGreeting = actor => greeting > 0 && (!focused || actor === selected)
  function setGreeting(active) {
    greeting = active ? 2 : 0
    for (const actor of actors) actor.setExpression(isGreeting(actor) ? 'happy' : actor.spec.defaultExpression)
    if (active) toast(focused ? displayName(selected.spec) + ' 向你挥了挥手' : '大家一起向你挥手啦！', 1700)
  }
  function resetView() {
    if (greeting > 0) setGreeting(false)
    spin.checked = false
    yaw = 0
    zoom = 1
    pitch = mode === 'group' ? 0.32 : mode === 'stack' ? 0.14 : 0.22
    focused = false
    groupButton.textContent = cheerLabel
  }
  function layout() {
    for (const actor of actors) actor.stackOnTop(null)
    for (const actor of actors) {
      actor.root.visible = false
      actor.root.position.set(0, 0, 0)
      actor.root.rotation.set(0, 0, 0)
      actor.setExpression(actor.spec.defaultExpression)
      actor.setTeleportProgress('in', 1)
      actor.face(0)
    }
    for (const button of $('#modes').children) {
      pressed(button, mode === button.dataset.mode)
      $('#' + button.dataset.mode + '-panel').hidden = mode !== button.dataset.mode
    }
    steps.forEach(step => {
      step.visible = mode === 'group'
    })
    if (mode === 'solo') {
      selected.root.visible = true
    } else if (mode === 'group') {
      actors.forEach((actor, i) => {
        const { x, y, z, yaw } = groupPose(i)
        actor.root.position.set(x, y, z)
        actor.root.visible = true
        actor.face(yaw)
        if (steps[i]) steps[i].position.set(x, y / 2, z)
      })
    } else {
      tower.forEach((actor, index) => {
        actor.root.visible = true
        if (index) tower[index - 1].stackOnTop(actor)
      })
      layerControls()
    }
    const r = mode === 'group' ? groupRadius : mode === 'stack' ? 1.56 : 1.22
    base.scale.set(r, mode === 'group' ? 2.5 : 1, r)
    motes.scale.setScalar(mode === 'group' ? 4 : mode === 'stack' ? 2 : 1)
    greeting = 0
    resetView()
    setAction('idle')
    profile()
    frame()
    distance = 0
  }
  function pick(actor) {
    if (mode === 'group') {
      selected = actor
      profile()
      focused = true
      groupButton.textContent = '回到全员合影'
      spin.checked = false
      yaw = 0
      pitch = 0.19
      zoom = 1
      setGreeting(true)
      return
    }
    if (mode === 'stack' && !tower.includes(actor)) tower[tower.length - 1] = actor
    selected = actor
    layout()
  }
  $('#model-source').onclick = () => models.open()
  $('#slots').onchange = () => pick(byId.get($('#slots').value.slice('tuanzi:'.length)))
  $('#reset-view').onclick = resetView
  groupButton.onclick = () => (focused ? resetView() : setGreeting(true))
  $('#outline').onchange = event => {
    for (const mesh of outlines) mesh.visible = event.target.checked
  }
  $('#modes').onclick = event => {
    const button = event.target.closest('[data-mode]')
    if (!button) return
    mode = button.dataset.mode
    if (mode === 'stack' && !tower.includes(selected)) tower[0] = selected
    layout()
  }
  $('#counts').onclick = event => {
    const count = Number(event.target.dataset.count)
    if (!count) return
    tower = [...tower, ...actors.filter(actor => !tower.includes(actor))].slice(0, count)
    if (!tower.includes(selected)) selected = tower[0]
    layout()
  }
  $('#shuffle').onclick = () => {
    const available = actors.slice()
    tower = tower.map(() => available.splice(Math.floor(Math.random() * available.length), 1)[0])
    selected = tower[0]
    layout()
  }
  cards.forEach((card, i) => {
    card.onclick = () => pick(actors[i])
  })
  EXPRESSIONS.forEach((expr, i) => {
    const button = document.createElement('button')
    button.dataset.expression = expr
    button.innerHTML = '<span aria-hidden="true">' + emotes[i] + '</span>' + expressions[expr]
    button.onclick = () => selectExpression(expr)
    $('#expressions').append(button)
  })
  $('#actions').onclick = event => {
    const button = event.target.closest('button')
    if (button) setAction(button.dataset.action)
  }
  layout()
  let origin
  canvas.onpointerdown = event => {
    if (event.button !== 0) return
    canvas.setPointerCapture(event.pointerId)
    spin.checked = false
    origin = { x: event.clientX, y: event.clientY, yaw, pitch }
  }
  canvas.onpointermove = event => {
    if (!origin) return
    yaw = origin.yaw - (event.clientX - origin.x) * 0.009
    pitch = clamp(origin.pitch + (event.clientY - origin.y) * 0.005, 0.025, 0.88)
  }
  canvas.onpointercancel = () => {
    origin = null
  }
  canvas.onpointerup = event => {
    if (!origin) return
    if (mode === 'group' && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 5) {
      const hits = cast(event).intersectObjects(
        actors.map(a => a.root),
        true,
      )
      const hit = hits.find(item => item.object.visible && item.object.name !== 'ContactShadow')
      let parent = hit?.object
      while (parent && !byId.has(parent.name)) parent = parent.parent
      if (parent) pick(byId.get(parent.name))
      else resetView()
    }
    origin = null
  }
  canvas.onwheel = event => {
    event.preventDefault()
    zoom = clamp(zoom * Math.exp(event.deltaY * 0.001), 0.5, 1.85)
  }
  const head = new T.Vector3()
  animate((t, dt) => {
    const still = motion.matches
    if (spin.checked) yaw += dt * 0.52
    if (greeting > 0) {
      greeting -= dt
      if (greeting <= 0) setGreeting(false)
    }
    if (action === 'warp') {
      const previous = playing
      playing += dt
      if (previous < 0.52 && playing >= 0.52) beams.spawn(selected.root.position, '#ffe096')
      if (playing > 1.04) setAction('idle')
      else selected.setTeleportProgress(playing < 0.52 ? 'out' : 'in', (playing % 0.52) / 0.52)
    }
    beams.update(dt)
    if (mode === 'stack') tower[0].root.rotation.z = still ? 0 : Math.sin(t * 1.7) * 0.034
    for (const actor of actors) {
      if (!actor.root.visible) continue
      const greet = isGreeting(actor)
      const walking = mode === 'solo' && action === 'walk'
      actor.update(still && !walking && !greet ? 0 : t, dt, {
        y: actor.root.position.y,
        walking,
        bounceBoost: greet && !still ? Math.abs(Math.sin(greeting * Math.PI * 2)) * 1.6 : 0,
      })
      if (mode === 'stack' && !still) actor.bodyPivot.scale.multiplyScalar(1 + Math.sin(t * 3) * 0.005)
    }
    const group = mode === 'group' && !focused
    const stack = mode === 'stack'
    const highest = stack ? tower.at(-1) : selected
    highest.headTopSocket.getWorldPosition(head)
    const height = stack ? head.y : 1.12
    if (focused) aim.copy(selected.root.position).y += 0.54
    else aim.set(0, group ? 0.65 : height * 0.42, 0)
    const sceneWidth = group ? groupRadius * 2.12 : focused ? 3.5 : stack ? 3.55 : 2.85
    const sceneHeight = group ? 5.2 : focused ? 2.25 : stack ? height * 1.33 + 0.56 : 2.32
    const fit =
      (Math.max(sceneWidth / middleWidth, sceneHeight / availableHeight) * innerHeight) /
      (2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2)))
    const ease = distance === 0 || still ? 1 : damp(7, dt)
    target.lerp(aim, ease)
    distance += (fit * zoom - distance) * ease
    const flat = distance * Math.cos(pitch)
    camera.position.set(Math.sin(yaw) * flat, distance * Math.sin(pitch), Math.cos(yaw) * flat).add(target)
    camera.lookAt(target)
    motes.rotation.y = still ? 0 : t * 0.1
  })
}
