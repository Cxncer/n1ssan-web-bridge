/* eslint-disable @typescript-eslint/no-explicit-any */
// Port of the prototype's 3D gun + swinging charm (supporting/n1ssan-obsidian/js/keychain.js).
// The prototype's vendor scripts and embedded model/texture data are loaded from
// public/ so the port keeps the exact geometry, baked textures and physics.

declare global {
  interface Window {
    THREE?: any
    GUN_DATA?: any
    KEYCHAIN_FBX_BASE64?: string
    KEYCHAIN_TEXTURES?: Record<string, string>
  }
}

const ASSET_SCRIPTS = [
  '/assets/vendor/three.min.js',
  '/assets/vendor/fflate.js',
  '/assets/vendor/FBXLoader.js',
  '/assets/gun-data.js',
  '/assets/keychain-data.js',
  '/assets/keychain-textures.js',
]

let scriptsPromise: Promise<void> | null = null

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-charm-src="${src}"]`)
    if (existing && existing.dataset.loaded === 'true') {
      resolve()
      return
    }
    const el = existing ?? document.createElement('script')
    if (!existing) {
      el.src = src
      el.async = false
      el.dataset.charmSrc = src
      document.head.appendChild(el)
    }
    el.addEventListener('load', () => {
      el.dataset.loaded = 'true'
      resolve()
    }, { once: true })
    el.addEventListener('error', () => reject(new Error(`Could not load ${src}`)), { once: true })
  })
}

function loadCharmAssets(): Promise<void> {
  if (!scriptsPromise) {
    scriptsPromise = ASSET_SCRIPTS
      .reduce((chain, src) => chain.then(() => loadScript(src)), Promise.resolve())
      .catch((error) => {
        scriptsPromise = null
        throw error
      })
  }
  return scriptsPromise
}

export type CharmSceneOptions = {
  onFlick?: (detail: { x: number; y: number; quiet?: boolean }) => void
}

export function initCharmScene(mount: HTMLElement, options: CharmSceneOptions = {}): () => void {
  let cancelled = false
  let stop: (() => void) | null = null

  loadCharmAssets()
    .then(() => {
      if (cancelled) return
      stop = startScene(mount, options)
    })
    .catch((error) => {
      console.warn('Charm scene could not start.', error)
    })

  return () => {
    cancelled = true
    stop?.()
    stop = null
  }
}

function startScene(mount: HTMLElement, options: CharmSceneOptions): () => void {
  const THREE = window.THREE
  if (!THREE) return () => {}

  const IMG = { w: 2688, h: 1504 }
  // where the charm hangs: just above the woman's head on the receiver
  const ANCHOR = { u: 0.546, v: 0.314 }
  const CAM_DIST = 12

  let renderer: any
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
  } catch (err) {
    console.warn('WebGL unavailable for the charm.', err)
    return () => {}
  }

  const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.1, 100)
  camera.position.set(0, 0, CAM_DIST)

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.setSize(window.innerWidth, window.innerHeight)
  renderer.setClearColor(0x000000, 0)
  renderer.outputEncoding = THREE.sRGBEncoding
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.95
  mount.appendChild(renderer.domElement)

  const scene = new THREE.Scene()

  /* ---------- soft procedural environment ---------- */
  function makeEnvironment() {
    const c = document.createElement('canvas')
    c.width = 1024
    c.height = 512
    const g = c.getContext('2d')!
    const sky = g.createLinearGradient(0, 0, 0, 512)
    sky.addColorStop(0.00, '#fbfcfa')
    sky.addColorStop(0.24, '#dfe8e1')
    sky.addColorStop(0.46, '#b7c5ba')
    sky.addColorStop(0.58, '#8c9c8e')
    sky.addColorStop(0.76, '#4b5e50')
    sky.addColorStop(1.00, '#24352b')
    g.fillStyle = sky
    g.fillRect(0, 0, 1024, 512)

    const sun = g.createRadialGradient(280, 100, 4, 280, 100, 210)
    sun.addColorStop(0, 'rgba(255,255,255,1)')
    sun.addColorStop(0.3, 'rgba(255,253,246,0.9)')
    sun.addColorStop(1, 'rgba(255,253,246,0)')
    g.fillStyle = sun
    g.fillRect(0, 0, 1024, 512)

    const blush = g.createRadialGradient(820, 150, 4, 820, 150, 190)
    blush.addColorStop(0, 'rgba(255,206,235,0.85)')
    blush.addColorStop(1, 'rgba(255,206,235,0)')
    g.fillStyle = blush
    g.fillRect(0, 0, 1024, 512)

    const blue = g.createRadialGradient(560, 290, 6, 560, 290, 170)
    blue.addColorStop(0, 'rgba(186,224,246,0.5)')
    blue.addColorStop(1, 'rgba(186,224,246,0)')
    g.fillStyle = blue
    g.fillRect(0, 0, 1024, 512)

    const tex = new THREE.CanvasTexture(c)
    tex.mapping = THREE.EquirectangularReflectionMapping
    tex.encoding = THREE.sRGBEncoding
    const pmrem = new THREE.PMREMGenerator(renderer)
    const env = pmrem.fromEquirectangular(tex).texture
    tex.dispose()
    pmrem.dispose()
    return env
  }

  const envMap = makeEnvironment()
  scene.environment = envMap

  /* ---------- baked PBR textures (embedded) ---------- */
  function buildCharmMaps() {
    const textures = window.KEYCHAIN_TEXTURES
    if (!textures) return null
    const loader = new THREE.TextureLoader()
    const maxAniso = renderer.capabilities.getMaxAnisotropy()
    function load(key: string, srgb: boolean) {
      const uri = textures && textures[key]
      if (!uri) return null
      const tex = loader.load(uri)
      tex.encoding = srgb ? THREE.sRGBEncoding : THREE.LinearEncoding
      tex.anisotropy = maxAniso
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
      return tex
    }
    return {
      map: load('albedo', true),
      normalMap: load('normal', false),
      roughnessMap: load('roughness', false),
      metalnessMap: load('metalness', false),
      aoMap: load('ao', false),
    }
  }

  /* ---------- light rig: the Dreamy ridge ---------- */
  const hemi = new THREE.HemisphereLight(0xd8e8f6, 0x4f6a3a, 0.24)
  scene.add(hemi)

  const sun = new THREE.DirectionalLight(0xfff1db, 1.28)
  sun.position.set(-5.6, 7.4, 6.2)
  scene.add(sun)

  const rim = new THREE.DirectionalLight(0xcde2ff, 0.34)
  rim.position.set(3.6, 2.4, -6.4)
  scene.add(rim)

  const bounce = new THREE.DirectionalLight(0xc8dc94, 0.12)
  bounce.position.set(1.2, -5.4, 2.6)
  scene.add(bounce)

  const sparkle = new THREE.PointLight(0xfff4e8, 0.2, 22)
  sparkle.position.set(0.4, 0.6, 4)
  scene.add(sparkle)

  /* moon key light: sits upper-left, like the moon in the night sky. It only
     wakes up at night and throws a cool reflection on the upper part of the
     M4A4 instead of lighting the whole gun. */
  const moon = new THREE.DirectionalLight(0xd4e4ff, 0)
  moon.position.set(-4.6, 6.4, 5.4)
  scene.add(moon)

  /* ---------- stage groups ---------- */
  const root = new THREE.Group()
  const breeze = new THREE.Group()
  const pivot = new THREE.Group()
  scene.add(root)
  root.add(breeze)
  breeze.add(pivot)

  let model: any = null
  let modelWrap: any = null
  let modelHeight = 5.58
  const modelBase = { cx: 0, cz: 0, maxY: 0 }
  let targetH = 0.9
  let targetHeightPx = 140
  const anchorPx = { x: 0, y: 0 }
  const pickables: any[] = []
  let silverMat: any = null
  let charmMatRef: any = null
  let gunMat: any = null
  let mountRing: any = null
  let hoverAmount = 0
  let hoverTarget = 0

  function makeGlowTexture() {
    const c = document.createElement('canvas')
    c.width = c.height = 256
    const g = c.getContext('2d')!
    const grad = g.createRadialGradient(128, 128, 2, 128, 128, 128)
    grad.addColorStop(0, 'rgba(255,255,255,0.95)')
    grad.addColorStop(0.22, 'rgba(255,255,255,0.5)')
    grad.addColorStop(0.5, 'rgba(255,250,240,0.17)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = grad
    g.fillRect(0, 0, 256, 256)
    return new THREE.CanvasTexture(c)
  }

  const glowMat = new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    color: 0xffffff,
    transparent: true,
    opacity: 0.07,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  })
  const glowSprite = new THREE.Sprite(glowMat)
  glowSprite.renderOrder = -10
  root.add(glowSprite)

  /* ---------- textured charm material ---------- */
  const turretMaps = buildCharmMaps()

  function assignMaterials(fbx: any) {
    silverMat = new THREE.MeshStandardMaterial({
      color: 0xdfe6e9,
      roughness: 0.26,
      metalness: 0.9,
      envMap,
      envMapIntensity: 0.95,
    })

    const charmMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: turretMaps && turretMaps.map,
      normalMap: turretMaps && turretMaps.normalMap,
      normalScale: new THREE.Vector2(1, -1),
      roughnessMap: turretMaps && turretMaps.roughnessMap,
      metalnessMap: turretMaps && turretMaps.metalnessMap,
      aoMap: turretMaps && turretMaps.aoMap,
      aoMapIntensity: 0.9,
      roughness: 1.0,
      metalness: 1.0,
      envMap,
      envMapIntensity: 0.55,
    })

    charmMatRef = charmMat

    fbx.traverse((child: any) => {
      if (!child.isMesh) return
      pickables.push(child)
      child.material = charmMat
      const uv = child.geometry.attributes.uv
      if (uv && !child.geometry.attributes.uv2) {
        child.geometry.setAttribute('uv2', uv)
      }
      child.castShadow = false
      child.receiveShadow = false
    })
  }

  /* ---------- build the charm ---------- */
  function buildCharm() {
    if (!window.KEYCHAIN_FBX_BASE64) {
      console.warn('No embedded charm data found.')
      return
    }
    const bin = atob(window.KEYCHAIN_FBX_BASE64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)

    const loader = new THREE.FBXLoader()
    let fbx: any
    try {
      fbx = loader.parse(bytes.buffer, '')
    } catch (err) {
      console.warn('Charm could not be parsed.', err)
      return
    }

    const box = new THREE.Box3().setFromObject(fbx)
    const size = new THREE.Vector3()
    box.getSize(size)
    const center = new THREE.Vector3()
    box.getCenter(center)
    modelHeight = Math.max(size.y, 0.001)
    modelBase.cx = center.x
    modelBase.cz = center.z
    modelBase.maxY = box.max.y

    modelWrap = new THREE.Group()
    modelWrap.rotation.y = -1.02
    modelWrap.add(fbx)

    fbx.scale.setScalar(1)
    fbx.position.set(-center.x, -box.max.y, -center.z)
    fbx.updateMatrixWorld(true)

    assignMaterials(fbx)

    const ringGeo = new THREE.TorusGeometry(0.08, 0.022, 12, 44)
    mountRing = new THREE.Mesh(ringGeo, silverMat)
    mountRing.position.set(0, -0.01, -0.025)
    mountRing.rotation.z = -0.12
    mountRing.scale.setScalar(targetH * 0.55)

    pivot.add(mountRing)
    pivot.add(modelWrap)
    model = fbx

    layout()
  }

  /* ---------- 3D M4A4 · embedded OBJ bundle ---------- */
  const GUN_FIT = 64.9673 * Math.PI / 180
  const GUN_U = new THREE.Vector3(Math.cos(GUN_FIT), Math.sin(GUN_FIT), 0)
  const GUN_B = new THREE.Vector3(Math.sin(GUN_FIT), -Math.cos(GUN_FIT), 0)
  const GUN_AXIS_A = new THREE.Vector3(-0.69852448, -0.11664752, -0.70601481).normalize()
  const GUN_AXIS_H = new THREE.Vector3(0.31173921, -0.93768546, -0.15350781).normalize()
  const GUN_SCALE_PX = 15.8623
  const GUN_CENTROID = { x: 673.25, y: 333.63 }
  const GUN_Z = -0.5
  const LAYER = { w: 1315, h: 736 }

  let gunRig: any = null
  const gunCentroid = { x: 0, y: 0 }

  function b64ToBytes(b64: string) {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }

  function buildGun() {
    const D = window.GUN_DATA
    if (!D) return

    const bytes = b64ToBytes(D.geo)
    const K = D.meta.vcount
    const T = D.meta.tcount
    const posA = new Float32Array(bytes.buffer, 0, K * 3)
    const uvA = new Float32Array(bytes.buffer, K * 3 * 4, K * 2)
    const nrmA = new Float32Array(bytes.buffer, K * 5 * 4, K * 3)
    const idxA = D.meta.u16
      ? new Uint16Array(bytes.buffer, K * 8 * 4, T * 3)
      : new Uint32Array(bytes.buffer, K * 8 * 4, T * 3)

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(posA, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uvA, 2))
    geo.setAttribute('normal', new THREE.BufferAttribute(nrmA, 3))
    geo.setIndex(new THREE.BufferAttribute(idxA, 1))
    geo.computeVertexNormals()

    geo.computeBoundingBox()
    const c = new THREE.Vector3()
    geo.boundingBox.getCenter(c)

    const tex = new THREE.TextureLoader().load(D.tex)
    tex.encoding = THREE.sRGBEncoding
    tex.flipY = true
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy()

    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.62,
      metalness: 0.06,
      emissive: 0xffffff,
      emissiveMap: tex,
      emissiveIntensity: 0.33,
      envMap,
      envMapIntensity: 0.14,
      side: THREE.DoubleSide,
    })
    mat.toneMapped = false
    gunMat = mat

    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.sub(c)

    gunRig = new THREE.Group()
    gunRig.add(mesh)
    const N = new THREE.Matrix4().makeBasis(
      GUN_AXIS_A, GUN_AXIS_H, new THREE.Vector3().crossVectors(GUN_AXIS_A, GUN_AXIS_H))
    const M = new THREE.Matrix4().makeBasis(
      GUN_U, GUN_B, new THREE.Vector3().crossVectors(GUN_U, GUN_B))
    gunRig.quaternion.setFromRotationMatrix(M.clone().multiply(N.transpose()))
    gunRig.position.z = GUN_Z
    scene.add(gunRig)

    const v = new THREE.Vector3()
    const q = gunRig.quaternion
    let sx = 0
    let sy = 0
    for (let i = 0; i < posA.length; i += 3) {
      v.set(posA[i] - c.x, posA[i + 1] - c.y, posA[i + 2] - c.z).applyQuaternion(q)
      sx += v.x
      sy += v.y
    }
    gunCentroid.x = sx / K
    gunCentroid.y = sy / K
  }

  /* ---------- gun placement (layer px -> world at depth) ---------- */
  function placeGun(vw: number, vh: number) {
    if (!gunRig || !window.GUN_DATA) return
    const cover = Math.max(vw / LAYER.w, vh / LAYER.h)
    const imgW = LAYER.w * cover
    const imgH = LAYER.h * cover
    const left = (vw - imgW) / 2
    const top = (vh - imgH) / 2

    const h = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (CAM_DIST - GUN_Z)
    const worldH = h
    const worldW = h * camera.aspect
    const wpp = h / vh

    const scale = GUN_SCALE_PX * cover * wpp
    gunRig.scale.setScalar(scale)
    const cx = left + GUN_CENTROID.x * cover
    const cy = top + GUN_CENTROID.y * cover
    gunRig.position.set(
      (cx / vw - 0.5) * worldW - gunCentroid.x * scale,
      -(cy / vh - 0.5) * worldH - gunCentroid.y * scale,
      GUN_Z,
    )
  }

  /* ---------- layout / anchoring ---------- */
  function layout() {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const cover = Math.max(vw / IMG.w, vh / IMG.h)
    const imgW = IMG.w * cover
    const imgH = IMG.h * cover
    const left = (vw - imgW) / 2
    const top = (vh - imgH) / 2

    anchorPx.x = left + ANCHOR.u * imgW
    anchorPx.y = top + ANCHOR.v * imgH

    camera.aspect = vw / vh
    camera.updateProjectionMatrix()
    renderer.setSize(vw, vh)

    const worldH = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * CAM_DIST
    const worldW = worldH * camera.aspect
    root.position.set(
      (anchorPx.x / vw - 0.5) * worldW,
      -(anchorPx.y / vh - 0.5) * worldH,
      0,
    )

    targetH = worldH * 0.0756
    targetHeightPx = vh * 0.0756

    if (model) {
      const s = targetH / modelHeight
      model.scale.setScalar(s)
      model.position.set(-modelBase.cx * s, -modelBase.maxY * s, -modelBase.cz * s)
    }
    if (mountRing) mountRing.scale.setScalar(targetH * 0.5)

    glowSprite.position.set(0, -targetH * 0.38, -0.28)
    glowSprite.scale.set(targetH * 1.35, targetH * 1.35, 1)

    placeGun(vw, vh)

    if (pickables.length) pickables.forEach((p) => p.updateMatrixWorld(true))
  }

  /* ---------- pointer physics ---------- */
  const raycaster = new THREE.Raycaster()
  const pointer = new THREE.Vector2()
  let dragging = false
  let moved = 0
  let start: { x: number; y: number; z: number; xAng: number } | null = null
  let samples: { t: number; x: number; y: number }[] = []
  const phys = { z: 0.16, x: -0.02, vz: 0, vx: 0, spin: 0, spinV: 0 }
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  function pointerNdc(e: PointerEvent) {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1
    pointer.y = -(e.clientY / window.innerHeight) * 2 + 1
  }

  function hitTest(e: PointerEvent) {
    if (!pickables.length) return null
    pointerNdc(e)
    raycaster.setFromCamera(pointer, camera)
    const hits = raycaster.intersectObjects(pickables, false)
    return hits.length ? hits[0] : null
  }

  function isUiTarget(target: EventTarget | null) {
    const el = target as Element | null
    return !!(el && el.closest && el.closest('button, a, nav, .topbar, .hero-side, .home-copy, .meta-row, .armory-shelf, .rada-card, .tags, blockquote, .toast'))
  }

  function flick() {
    phys.vz += (Math.random() < 0.5 ? -1 : 1) * (2.6 + Math.random() * 1.15)
    phys.vx += (Math.random() - 0.5) * 1.1
    phys.spinV += (Math.random() - 0.5) * 5.2
    const detail = { x: anchorPx.x, y: anchorPx.y + targetHeightPx * 0.52 }
    options.onFlick?.(detail)
    document.dispatchEvent(new CustomEvent('charm:flick', { detail }))
  }

  function onDown(e: PointerEvent) {
    if (e.button != null && e.button !== 0) return
    if (isUiTarget(e.target)) return
    const hit = hitTest(e)
    if (!hit) return

    dragging = true
    moved = 0
    start = { x: e.clientX, y: e.clientY, z: phys.z, xAng: phys.x }
    samples = [{ t: performance.now(), x: e.clientX, y: e.clientY }]
    phys.vz = 0
    phys.vx = 0
    document.body.classList.add('charm-dragging')
    document.body.style.cursor = 'grabbing'
    if (e.cancelable) e.preventDefault()
  }

  function onMove(e: PointerEvent) {
    if (!dragging) {
      if (e.pointerType === 'touch') return
      const hovered = !isUiTarget(e.target) && hitTest(e)
      document.body.style.cursor = hovered ? 'grab' : ''
      hoverTarget = hovered ? 1 : 0
      return
    }
    if (!start) return
    const hang = Math.max(86, targetHeightPx * 0.92)
    const dx = e.clientX - start.x
    const dy = e.clientY - start.y
    moved = Math.max(moved, Math.abs(dx) + Math.abs(dy))
    phys.z = Math.max(-1.38, Math.min(1.38, start.z - dx / hang))
    phys.x = Math.max(-0.62, Math.min(0.95, start.xAng + dy / hang * 0.55))
    phys.spin = Math.max(-0.8, Math.min(0.8, -dx / hang * 0.28))

    samples.push({ t: performance.now(), x: e.clientX, y: e.clientY })
    if (samples.length > 6) samples.shift()
    if (e.cancelable) e.preventDefault()
  }

  function onUp() {
    if (!dragging) return
    dragging = false
    document.body.classList.remove('charm-dragging')
    document.body.style.cursor = ''

    if (moved < 7) {
      flick()
      return
    }
    const hang = Math.max(86, targetHeightPx * 0.92)
    if (samples.length > 1) {
      const a = samples[0]
      const b = samples[samples.length - 1]
      const dt = Math.max((b.t - a.t) / 1000, 0.016)
      phys.vz = Math.max(-5, Math.min(5, -(b.x - a.x) / hang / dt))
      phys.vx = Math.max(-3, Math.min(3, (b.y - a.y) / hang / dt * 0.55))
    }
    const detail = { x: anchorPx.x, y: anchorPx.y + targetHeightPx * 0.52, quiet: true }
    options.onFlick?.(detail)
    document.dispatchEvent(new CustomEvent('charm:flick', { detail }))
  }

  window.addEventListener('pointerdown', onDown, { passive: false })
  window.addEventListener('pointermove', onMove, { passive: false })
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  window.addEventListener('resize', layout)
  const onOrientation = () => { window.setTimeout(layout, 80) }
  window.addEventListener('orientationchange', onOrientation)

  /* ---------- day / night light rig ----------
     Day follows the high sun in the backdrop. At night the moon sits
     upper-left, so the key light turns cool blue and the moon light adds a
     soft reflection on the upper part of the M4A4. */
  const rigs = {
    day: {
      hemiSky: 0xd8e8f6, hemiGround: 0x4f6a3a, hemi: 0.24,
      sunColor: 0xfff1db, sun: 1.28, sunPos: [-5.6, 7.4, 6.2],
      rimColor: 0xcde2ff, rim: 0.34, rimPos: [3.6, 2.4, -6.4],
      bounceColor: 0xc8dc94, bounce: 0.12, bouncePos: [1.2, -5.4, 2.6],
      sparkleColor: 0xfff4e8, sparkle: 0.2, sparklePos: [0.4, 0.6, 4],
      moon: 0,
      exposure: 0.95, glow: 0xffffff,
      gunEmissive: 0.33, gunEnv: 0.14, gunRoughness: 0.62, gunMetalness: 0.06,
      charmEnv: 0.55, silverEnv: 0.95,
    },
    night: {
      hemiSky: 0x9cb8e8, hemiGround: 0x1c2a40, hemi: 0.28,
      sunColor: 0xbfd4ff, sun: 0.55, sunPos: [-5.2, 7.8, 5.6],
      rimColor: 0x7fa8ff, rim: 0.46, rimPos: [3.6, 2.4, -6.4],
      bounceColor: 0x3a6078, bounce: 0.14, bouncePos: [1.2, -5.4, 2.6],
      sparkleColor: 0xcfe2ff, sparkle: 0.11, sparklePos: [0.4, 0.6, 4],
      moon: 1.6,
      exposure: 0.82, glow: 0xdbe8ff,
      gunEmissive: 0.16, gunEnv: 0.3, gunRoughness: 0.3, gunMetalness: 0.26,
      charmEnv: 0.22, silverEnv: 0.5,
    },
  }
  const isNightTheme = () => document.documentElement.getAttribute('data-theme') === 'night'
  // 0 = day rig, 1 = night rig. The mix eases toward the target each frame,
  // so a theme switch drifts the lights and gun reflection over instead of snapping.
  const tmpColor = new THREE.Color()
  let themeMix = isNightTheme() ? 1 : 0
  let themeTarget = themeMix
  const lerpColor = (target: any, a: number, b: number, t: number) => { target.setHex(a).lerp(tmpColor.setHex(b), t) }
  const lerpNum = (a: number, b: number, t: number) => a + (b - a) * t
  const lerpPos = (light: any, a: number[], b: number[], t: number) => {
    light.position.set(lerpNum(a[0], b[0], t), lerpNum(a[1], b[1], t), lerpNum(a[2], b[2], t))
  }
  function applyMix(t: number) {
    const d = rigs.day
    const n = rigs.night
    lerpColor(hemi.color, d.hemiSky, n.hemiSky, t)
    lerpColor(hemi.groundColor, d.hemiGround, n.hemiGround, t)
    hemi.intensity = lerpNum(d.hemi, n.hemi, t)
    lerpColor(sun.color, d.sunColor, n.sunColor, t)
    sun.intensity = lerpNum(d.sun, n.sun, t)
    lerpPos(sun, d.sunPos, n.sunPos, t)
    lerpColor(rim.color, d.rimColor, n.rimColor, t)
    rim.intensity = lerpNum(d.rim, n.rim, t)
    lerpPos(rim, d.rimPos, n.rimPos, t)
    lerpColor(bounce.color, d.bounceColor, n.bounceColor, t)
    bounce.intensity = lerpNum(d.bounce, n.bounce, t)
    lerpPos(bounce, d.bouncePos, n.bouncePos, t)
    lerpColor(sparkle.color, d.sparkleColor, n.sparkleColor, t)
    sparkle.intensity = lerpNum(d.sparkle, n.sparkle, t)
    lerpPos(sparkle, d.sparklePos, n.sparklePos, t)
    moon.intensity = lerpNum(d.moon, n.moon, t)
    renderer.toneMappingExposure = lerpNum(d.exposure, n.exposure, t)
    lerpColor(glowMat.color, d.glow, n.glow, t)
    if (gunMat) {
      gunMat.emissiveIntensity = lerpNum(d.gunEmissive, n.gunEmissive, t)
      gunMat.envMapIntensity = lerpNum(d.gunEnv, n.gunEnv, t)
      gunMat.roughness = lerpNum(d.gunRoughness, n.gunRoughness, t)
      gunMat.metalness = lerpNum(d.gunMetalness, n.gunMetalness, t)
    }
    if (charmMatRef) charmMatRef.envMapIntensity = lerpNum(d.charmEnv, n.charmEnv, t)
    if (silverMat) silverMat.envMapIntensity = lerpNum(d.silverEnv, n.silverEnv, t)
  }
  const onTheme = (event: Event) => {
    const detail = (event as CustomEvent).detail as { theme?: string } | undefined
    themeTarget = detail && detail.theme === 'night' ? 1 : 0
  }
  window.addEventListener('n1ssan:theme', onTheme)
  const themeObserver = new MutationObserver(() => { themeTarget = isNightTheme() ? 1 : 0 })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  /* ---------- animation loop ---------- */
  let raf = 0
  let last = performance.now()
  let elapsed = 0
  let gust = 0
  let gustTarget = 0
  let gustLeft = 2.5 + Math.random() * 3

  function animate(now: number) {
    raf = requestAnimationFrame(animate)
    const dt = Math.min((now - last) / 1000, 0.05)
    last = now
    if (themeMix !== themeTarget) {
      themeMix += (themeTarget - themeMix) * Math.min(1, dt * 2.6)
      if (Math.abs(themeTarget - themeMix) < 0.002) themeMix = themeTarget
      applyMix(themeMix)
    }
    if (document.body.classList.contains('armory-mode')) return
    elapsed += dt

    const wind = reduced ? 0.6 : 1
    gustLeft -= dt
    if (gustLeft <= 0) {
      gustTarget = (Math.random() < 0.5 ? -1 : 1) * (0.035 + Math.random() * 0.05)
      gustLeft = 2.2 + Math.random() * 4.5
    }
    gust += (gustTarget - gust) * Math.min(1, dt * 1.6)
    gust *= Math.exp(-0.22 * dt)

    if (!dragging) {
      const g = 9.4
      phys.vz += -g * Math.sin(phys.z) * dt
      phys.vx += -g * Math.sin(phys.x) * dt
      const damp = Math.exp(-1.08 * dt)
      phys.vz *= damp
      phys.vx *= damp
      phys.z += phys.vz * dt
      phys.x += phys.vx * dt
      phys.z = Math.max(-1.5, Math.min(1.5, phys.z))
      phys.x = Math.max(-0.9, Math.min(1.2, phys.x))
      phys.spin += phys.spinV * dt
      phys.spinV *= Math.exp(-1.5 * dt)
    }

    pivot.rotation.z = phys.z
    pivot.rotation.x = phys.x
    pivot.rotation.y = phys.spin + Math.sin(elapsed * 0.42) * 0.03
    breeze.rotation.z = (
      Math.sin(elapsed * 0.62) * 0.05 +
      Math.sin(elapsed * 1.31 + 1.7) * 0.021 +
      Math.sin(elapsed * 2.17 + 0.4) * 0.009 + gust
    ) * wind
    breeze.rotation.x = (
      Math.sin(elapsed * 0.47 + 2.1) * 0.03 +
      Math.sin(elapsed * 1.03 + 0.9) * 0.012
    ) * wind
    breeze.rotation.y = Math.sin(elapsed * 0.29 + 1.2) * 0.055 * wind

    hoverAmount += (hoverTarget - hoverAmount) * Math.min(1, dt * 7)
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 1.15)
    glowMat.opacity = 0.05 + pulse * 0.02 + hoverAmount * 0.05

    renderer.render(scene, camera)
  }

  buildGun()
  buildCharm()
  applyMix(themeMix)
  raf = requestAnimationFrame(animate)

  return () => {
    cancelAnimationFrame(raf)
    window.removeEventListener('n1ssan:theme', onTheme)
    themeObserver.disconnect()
    window.removeEventListener('pointerdown', onDown)
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    window.removeEventListener('resize', layout)
    window.removeEventListener('orientationchange', onOrientation)
    document.body.classList.remove('charm-dragging')
    document.body.style.cursor = ''
    try {
      renderer.dispose()
    } catch { /* ignore */ }
    if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement)
  }
}
