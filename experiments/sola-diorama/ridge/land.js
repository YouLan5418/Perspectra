import * as T from 'three'
import { bendX, pitch, outerRadius, track, inDistrict, plots } from './district.js'
import { WIDTH, DEPTH, roads, streets, bridges, clamp, smooth, mix, SEA } from './region.js'
import { ROWS, COLS, STEP } from './terrain.js'

function sheet(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c.getContext('2d')
}
function trace(ctx, points, color, width) {
  ctx.lineWidth = width
  ctx.strokeStyle = color
  ctx.beginPath()
  for (const p of points) ctx.lineTo(p.x ?? p[0], p.z ?? p[1])
  ctx.stroke()
}
const landColors = [
  [-12, [162, 188, 188]],
  [1, [243, 222, 179]],
  [3, [243, 230, 194]],
  [6, [208, 220, 175]],
  [18, [190, 213, 171]],
  [41, [174, 201, 169]],
  [68, [181, 201, 185]],
  [98, [195, 205, 205]],
  [118, [218, 220, 213]],
  [146, [240, 242, 233]],
  [500, [244, 246, 241]],
]
function paintBase(ground, waterLevel) {
  const base = sheet(COLS, ROWS)
  const image = base.createImageData(COLS, ROWS)
  const pixels = image.data,
    src = ground.heights
  for (let row = 0; row < ROWS; row++)
    for (let col = 0; col < COLS; col++) {
      const i = row * COLS + col
      const y = src[i],
        dx = (src[i + 1] ?? y) - y,
        dz = (src[i + COLS] ?? y) - y
      const cliff = smooth(0.75, 2.7, Math.hypot(dx, dz))
      const ink = (dx + dz) * 0.057
      const tone = waterLevel == null ? 1 : clamp(0.99 + ink, 0.68, 1.12)
      const k = landColors.findIndex(([level]) => level > y)
      const [ya, a] = landColors[Math.max(0, k - 1)],
        [yb, b] = landColors[k]
      const t = clamp((y - ya) / (yb - ya), 0, 1)
      for (let j = 0; j < 3; j++) {
        let c = mix(mix(a[j], b[j], t), [202, 201, 194][j], cliff)
        if (waterLevel != null && y < waterLevel)
          c = mix([71, 144, 167][j], [157, 216, 211][j], smooth(waterLevel - 8, waterLevel, y))
        pixels[i * 4 + j] = c * tone
      }
      pixels[i * 4 + 3] = 255
    }
  base.putImageData(image, 0, 0)
  return base.canvas
}
// Paint both the atlas and the close-up surface from the same dimensions.
// The world texture alone has too few pixels per metre for lane markings.
function paintAthletics(ctx) {
  const { inner, lanes, lane } = track
  const line = '#fff8e9'
  ctx.save()
  ctx.translate(pitch.x, pitch.z)
  ctx.lineJoin = 'round'
  function oval(r, fill, stroke, width) {
    ctx.beginPath()
    ctx.arc(bendX, 0, r, -Math.PI / 2, Math.PI / 2)
    ctx.arc(-bendX, 0, r, Math.PI / 2, (3 * Math.PI) / 2)
    ctx.closePath()
    if (fill) {
      ctx.fillStyle = fill
      ctx.fill()
    }
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.stroke()
    }
  }
  oval(outerRadius + 1.7, '#c9bdaa', line, 0.16)
  oval(outerRadius + 0.5, '#b35c4e')
  for (let i = lanes - 1; i >= 0; i--) oval(inner + (i + 1) * lane, i % 2 ? '#c96853' : '#cf7259')
  oval(inner, '#7ca876')
  for (let i = 0; i <= lanes; i++) oval(inner + i * lane, null, line, i === 0 || i === lanes ? 0.16 : 0.092)
  ctx.strokeStyle = line
  ctx.fillStyle = line
  ctx.lineWidth = 0.15
  for (const side of [-1, 1]) {
    ctx.fillRect(-side * bendX, side * inner, 0.15, side * lanes * lane)
    for (let i = 0; i < lanes; i++) {
      const r = inner + lane * i
      ctx.fillRect(side * (bendX - 2.5 * i), side * r, 0.13, side * lane)
      ctx.save()
      ctx.translate(-side * (bendX + 1.05), side * (r + lane / 2))
      ctx.rotate((side * Math.PI) / 2)
      ctx.font = 'bold 0.9px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(i + 1), 0, 0)
      ctx.restore()
    }
  }
  const w = pitch.length / 2,
    h = pitch.width / 2
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = i % 2 ? '#82b17b' : '#77a872'
    ctx.fillRect(-w + (i * pitch.length) / 14, -h, pitch.length / 14 + 0.02, h * 2)
  }
  ctx.fillStyle = line
  ctx.strokeStyle = line
  ctx.lineWidth = 0.15
  ctx.strokeRect(-w, -h, 2 * w, 2 * h)
  ctx.fillRect(-0.075, -h, 0.15, 2 * h)
  function circle(x, z, r, from = 0, to = 2 * Math.PI) {
    ctx.beginPath()
    ctx.arc(x, z, r, from, to)
    ctx.stroke()
  }
  circle(0, 0, 9.15)
  ctx.fillRect(-0.18, -0.18, 0.36, 0.36)
  for (let i = 0; i < 2; i++) {
    ctx.rotate(Math.PI)
    ctx.strokeRect(-w, -20.16, 16.5, 40.32)
    ctx.strokeRect(-w, -9.16, 5.5, 18.32)
    ctx.fillRect(-w + 10.85, -0.15, 0.3, 0.3)
    const a = Math.acos(5.5 / 9.15)
    circle(-w + 11, 0, 9.15, -a, a)
    circle(-w, -h, 1, 0, Math.PI / 2)
    circle(-w, h, 1, -Math.PI / 2, 0)
  }
  ctx.restore()
}

function athleticsSurface(scene, clay) {
  const scale = 14,
    w = 184,
    d = 98,
    ctx = sheet(w * scale, d * scale)
  ctx.scale(scale, scale)
  ctx.translate(w / 2 - pitch.x, d / 2 - pitch.z)
  paintAthletics(ctx)
  const map = new T.CanvasTexture(ctx.canvas)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 8
  const mat = new T.MeshLambertMaterial({
    map,
    alphaTest: 0.4,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })
  useClay(mat, clay, 0.86)
  const surface = new T.Mesh(new T.PlaneGeometry(w, d), mat)
  surface.rotation.x = -Math.PI / 2
  surface.position.set(pitch.x, pitch.y + 0.008, pitch.z)
  surface.receiveShadow = true
  scene.add(surface)
}

export function paintLandscape(ground, mapLevel = null) {
  const isMap = mapLevel != null
  const scale = isMap ? 1.25 : 2.5
  const ctx = sheet(WIDTH * scale, DEPTH * scale)
  ctx.scale(scale, scale)
  ctx.drawImage(paintBase(ground, mapLevel), -STEP / 2, -STEP / 2, WIDTH + STEP, DEPTH + STEP)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  // The fields follow the terraces. Their broad bands are legible from the pass.
  for (let i = 0; i < 5; i++) {
    const z = 582 + i * 21
    const band = Array.from({ length: 50 }, (_, j) => [428 + j * 2, z - 9 * Math.sin((428 + j * 2) * 0.023)])
    trace(ctx, band, ['#d5d99b', '#e7ce92', '#b5cd91', '#ddcd8e', '#bfc887'][i], 18)
    trace(
      ctx,
      band.map(([x, y]) => [x, y + 10]),
      '#96b7b0',
      2.4,
    )
    for (let j = 0; j < 5; j++)
      trace(
        ctx,
        band.map(([x, y]) => [x, y - 6 + j * 3]),
        '#fff5d435',
        0.54,
      )
  }
  // Set the larger buildings on paved forecourts, with grass left between blocks.
  for (const { x, z, w, d, h } of Object.values(plots)) {
    const front = h > 14 ? 8.5 : 4
    ctx.fillStyle = '#cfccba'
    ctx.fillRect(x - w / 2 - 2.6, z - d / 2 - 2.6, w + 5.2, d + front + 2.6)
    ctx.fillStyle = '#e4e0ce'
    ctx.fillRect(x - w / 2 - 2, z - d / 2 - 2, w + 4, d + front + 1.4)
  }
  for (const arr of streets) {
    trace(ctx, arr, '#b7bc9b', 4.9)
    trace(ctx, arr, '#e9e3cc', 4.2)
  }
  for (const { samples, width, tidal } of roads) {
    if (isMap && tidal && mapLevel === SEA[1]) continue
    const w = isMap ? Math.max(4, width * 0.8) : width
    trace(ctx, samples, tidal ? '#bdb999' : isMap ? '#a89e80' : '#b8b899', w + 0.75)
    trace(ctx, samples, tidal ? '#ede0bc' : isMap ? '#fff9e5' : '#eee4cc', w)
    if (!isMap && !samples.every(p => inDistrict(p.x, p.z))) {
      for (const side of [-1, 1]) {
        const wheel = samples.map(({ x, z }, i) => {
          const a = samples[Math.max(0, i - 1)],
            b = samples[Math.min(samples.length - 1, i + 1)]
          const yaw = Math.atan2(b.x - a.x, b.z - a.z)
          return [x + side * w * 0.31 * Math.cos(yaw), z - side * w * 0.31 * Math.sin(yaw)]
        })
        trace(ctx, wheel, '#c2995721', 0.29)
      }
    }
  }
  ctx.fillStyle = '#eee9d9'
  for (const b of bridges) ctx.fillRect(b.x - b.width / 2, b.z - b.half, b.width, 2 * b.half)
  for (const [x, z, r] of [
    [414, 422, 16],
    [622, 422, 15],
    [463, 405, 9],
    [731, 420, 11],
    [731, 492, 10],
    [158, 163, 9],
    [332, 275, 8],
    [1014, 274, 9],
    [622, 311, 10],
  ]) {
    ctx.beginPath()
    ctx.arc(x, z, r, 0, Math.PI * 2)
    ctx.fillStyle = '#ede6d3'
    ctx.fill()
    ctx.lineWidth = 0.35
    ctx.strokeStyle = '#cfb990'
    ctx.stroke()
  }
  if (isMap) paintAthletics(ctx)
  return ctx.canvas
}

// Subdivide by tile for frustum and shadow culling. Adjacent tiles take
// their edge vertices AND normals from the same global height samples.
export function terrainMesh(scene, ground, clay) {
  athleticsSurface(scene, clay)
  const image = paintLandscape(ground)
  const map = new T.CanvasTexture(image)
  map.anisotropy = 4
  map.colorSpace = T.SRGBColorSpace
  const material = new T.MeshLambertMaterial({ map })
  useClay(material, clay, 0.83)
  const pitch = 50
  for (let j = 0; j < ROWS - 1; j += pitch)
    for (let i = 0; i < COLS - 1; i += pitch) {
      const geo = new T.BufferGeometry()
      const pos = [],
        uv = [],
        normal = [],
        index = []
      for (let v = 0; v <= pitch; v++)
        for (let u = 0; u <= pitch; u++) {
          const x = (i + u) * STEP,
            z = (j + v) * STEP,
            y = ground.heights[(j + v) * COLS + i + u]
          pos.push(x, y, z)
          uv.push(x / WIDTH, 1 - z / DEPTH)
          const a = ground.terrain(x - STEP, z) - ground.terrain(x + STEP, z),
            b = ground.terrain(x, z - STEP) - ground.terrain(x, z + STEP)
          const len = Math.hypot(a, STEP * 2, b)
          normal.push(a / len, (2 * STEP) / len, b / len)
          if (u < pitch && v < pitch) {
            const k = v * (pitch + 1) + u
            index.push(k, k + pitch + 1, k + 1, k + 1, k + pitch + 1, k + pitch + 2)
          }
        }
      geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
      geo.setAttribute('normal', new T.Float32BufferAttribute(normal, 3))
      geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
      geo.setIndex(index)
      const tile = new T.Mesh(geo, material)
      tile.receiveShadow = true
      tile.castShadow = true
      scene.add(tile)
    }
  // Close the range at the frame edges so the orbit view sees a relief model.
  const walls = [],
    points = []
  for (let x = 0; x < WIDTH; x += STEP) points.push([x, 0])
  for (let z = 0; z < DEPTH; z += STEP) points.push([WIDTH, z])
  for (let x = WIDTH; x > 0; x -= STEP) points.push([x, DEPTH])
  for (let z = DEPTH; z > 0; z -= STEP) points.push([0, z])
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i],
      [a, b] = points[(i + 1) % points.length],
      h = ground.terrain(x, z),
      k = ground.terrain(a, b)
    walls.push(x, h, z, a, k, b, x, -14, z, a, k, b, a, -14, b, x, -14, z)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(walls, 3))
  g.computeVertexNormals()
  scene.add(new T.Mesh(g, new T.MeshLambertMaterial({ color: '#c7c7b9', side: T.DoubleSide })))
}

export function useClay(material, state, amount = 1) {
  material.onBeforeCompile = shader => {
    shader.uniforms.ridgeClay = state
    shader.fragmentShader =
      'uniform float ridgeClay;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\nfloat lum=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722)); diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.94,.95,.94)*(.44+.54*lum),ridgeClay*' +
          amount.toFixed(2) +
          ');',
      )
  }
  material.customProgramCacheKey = () => 'clay-' + amount
}

const commonVertex = `
varying vec3 vWorld;
void main(){
  vec4 p=modelMatrix*vec4(position,1.);
  vWorld=p.xyz;
  gl_Position=projectionMatrix*viewMatrix*p;
}`
const noise = `
float hash(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float cells(vec2 p){
  vec2 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1)),f.x),f.y);
}
`
const skyFragment = `
varying vec3 vWorld;
uniform float time;
uniform float evening;
uniform vec3 horizon;
uniform vec3 lightDir;
${noise}
void main(){
  vec3 dir=normalize(vWorld-cameraPosition);
  float h=max(.0,dir.y);
  vec3 blue=mix(vec3(.103,.434,.79),vec3(.23,.19,.442),evening);
  vec3 color=mix(horizon,blue,1.-exp(-h*4.05));
  float glow=clamp(dot(dir,lightDir),0.,1.);
  color+=vec3(1.,.79,.48)*(.53*pow(glow,20.)+1.65*pow(glow,580.)+1.55*smoothstep(.9988,.9993,glow));
  if(h>.005){
    vec2 xz=dir.xz*2.5/(h+.096)+vec2(time*.008,0.);
    float cloud=cells(xz*.6)*.62 + cells(xz*1.66)*.255 + cells(xz*3.8)*.125;
    vec3 cloudColor=mix(vec3(1.,.988,.956),vec3(1.,.615,.418),evening);
    color=mix(color,cloudColor,(.68*smoothstep(.55,.623,cloud)+.25*smoothstep(.61,.67,cloud))*smoothstep(.025,.205,h));
  }
  gl_FragColor=vec4(color,1.);
  #include <colorspace_fragment>
}`
const seaFragment = `
varying vec3 vWorld;
uniform sampler2D relief;
uniform float time;
uniform float evening;
uniform vec3 horizon;
uniform float fogScale;
${noise}
void main(){
  vec2 p=vWorld.xz;
  float distanceXZ=length(p-cameraPosition.xz);
  vec2 uv=(p+vec2(1.))/vec2(1202.,902.);
  float floorY=texture2D(relief,uv).r*24.-12.;
  if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))floorY=-9.;
  float deep=max(.0,vWorld.y-floorY);
  vec3 shade=mix(vec3(.16,.73,.67),vec3(.047,.338,.52),smoothstep(.1,9.5,deep));
  vec3 sunSet=mix(vec3(.372,.475,.481),vec3(.103,.172,.308),smoothstep(.1,10.,deep));
  vec3 col=mix(shade,sunSet,evening);
  float wave=cells(p*vec2(.63,2.)+time*.38)*.7+cells(p*vec2(.91,.58)-time*.45)*.3;
  float opacity=1.-smoothstep(25.,180.,distanceXZ);
  float crest=sin(deep*8.-time*1.7+2.5*wave);
  float foam=1.-smoothstep(.1,.66,deep+wave*.31-crest*.12);
  float spark=smoothstep(.8,.89,wave)*opacity;
  col=mix(col,mix(vec3(.92,1.,.98),vec3(1.,.815,.66),evening),clamp(foam*.92+spark+.12*wave,0.,1.));
  col=mix(col,horizon,smoothstep(100.,820.,distanceXZ/fogScale)*.93);
  gl_FragColor=vec4(col,1.);
  #include <colorspace_fragment>
}`

export function weather(scene, ground) {
  const skyDay = new T.Color('#daf1f6'),
    skyLate = new T.Color('#f6b791')
  scene.fog = new T.Fog(skyDay, 115, 990)
  const hemi = new T.HemisphereLight('#f3faff', '#e0d5cd', 1.74)
  const sun = new T.DirectionalLight('#fff2dd', 1.97)
  sun.castShadow = true
  sun.shadow.mapSize.set(1536, 1536)
  Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 1, far: 190 })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.bias = -0.00027
  sun.shadow.normalBias = 0.038
  const rim = new T.DirectionalLight('#c5e8ff', 0.39)
  rim.position.set(3, 3, -5)
  scene.add(hemi, sun, sun.target, rim)
  const raster = Uint8Array.from(ground.heights, h => clamp(Math.round(((h + 12) * 255) / 24), 0, 255))
  const relief = new T.DataTexture(raster, COLS, ROWS, T.RedFormat)
  relief.magFilter = relief.minFilter = T.LinearFilter
  relief.needsUpdate = true
  const u = {
    time: { value: 0 },
    evening: { value: 0 },
    horizon: { value: scene.fog.color },
    relief: { value: relief },
    lightDir: { value: new T.Vector3() },
    fogScale: { value: 1 },
  }
  const sky = new T.Mesh(
    new T.SphereGeometry(3300, 32, 20),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      vertexShader: commonVertex,
      fragmentShader: skyFragment,
      uniforms: u,
    }),
  )
  sky.frustumCulled = false
  sky.renderOrder = -2
  const sea = new T.Mesh(
    new T.PlaneGeometry(6900, 6900),
    new T.ShaderMaterial({
      vertexShader: commonVertex,
      fragmentShader: seaFragment,
      uniforms: u,
    }),
  )
  sea.rotation.x = -Math.PI / 2
  sea.position.set(600, 0, 450)
  scene.add(sky, sea)
  const noon = new T.Vector3(-0.65, 0.95, 0.51).normalize(),
    dusk = new T.Vector3(0.18, 0.285, -0.91).normalize()
  const fill = new T.Color('#f3faff'),
    soft = new T.Color('#f2e4fa'),
    warm = new T.Color('#fff2dd'),
    gold = new T.Color('#ffc08c')
  return (camera, p, time, evening, high, wide) => {
    u.time.value = time
    u.evening.value = evening
    u.fogScale.value = wide ? 7 : 1
    sea.position.y = SEA[+high]
    sky.position.copy(camera.position)
    const dir = u.lightDir.value.lerpVectors(noon, dusk, evening).normalize()
    scene.fog.color.lerpColors(skyDay, skyLate, evening)
    scene.fog.near = wide ? 1800 : 118
    scene.fog.far = wide ? 3600 : 975
    hemi.color.lerpColors(fill, soft, evening)
    hemi.intensity = 1.76 - 0.24 * evening
    sun.color.lerpColors(warm, gold, evening)
    sun.target.position.set(Math.round(p.x), Math.round(ground.height(p.x, p.z)), Math.round(p.z))
    sun.position.copy(sun.target.position).addScaledVector(dir, 105)
  }
}
