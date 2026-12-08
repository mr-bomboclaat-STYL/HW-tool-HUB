let THREE;

const LAYER_COLORS = {
  'top-copper':    0xb87333, 'bottom-copper': 0xb87333,
  'top-mask':      0x0a6e0a, 'bottom-mask':   0x0a6e0a,
  'top-silk':      0xf0f0f0, 'bottom-silk':   0xf0f0f0,
  'top-paste':     0xc0c0c0, 'bottom-paste':  0xc0c0c0,
  'outline':       0xffd700, 'inner-copper':  0xb87333,
  'substrate':     0xc2a366, 'unknown':       0x888888,
};

const FINISH_COLORS = { hasl: 0xc0c0c0, enig: 0xdaa520, osp: 0xb87333 };

const STACKUP_DEFAULTS = {
  'top-silk':      { z: 1.65,  h: 0.02 },
  'top-mask':      { z: 1.60,  h: 0.05 },
  'top-paste':     { z: 1.70,  h: 0.02 },
  'top-copper':    { z: 1.52,  h: 0.035 },
  'inner-copper':  { z: 0.76,  h: 0.035 },
  'substrate':     { z: 0.0,   h: 1.52 },
  'bottom-copper': { z: -0.035, h: 0.035 },
  'bottom-mask':   { z: -0.085, h: 0.05 },
  'bottom-silk':   { z: -0.105, h: 0.02 },
  'bottom-paste':  { z: -0.105, h: 0.02 },
  'outline':       { z: 0.0,   h: 1.6 },
  'unknown':       { z: 0.76,  h: 0.035 },
};

export class PCBScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.boardGroup = null;
    this.meshLayers = [];
    this.importedMeshes = [];
    this.renderMode = 'solid';
    this.exploded = false;
    this.explodeAmount = 0;
    this._explodeTarget = 0;
    this.sectionEnabled = false;
    this.sectionPlane = null;
    this.xrayOpacity = 0.3;
    this.maskColor = 0x0a6e0a;
    this.finishColor = FINISH_COLORS.hasl;
    this.isOrtho = false;
    this.perspCamera = null;
    this.orthoCamera = null;
    this._animId = 0;
    this._envMap = null;
  }

  async init() {
    THREE = await import('three');

    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(0x0a0e14);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.4;

    this.sectionPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 100);
    this.renderer.clippingPlanes = [];

    this.scene = new THREE.Scene();
    this._buildEnvMap();

    this.perspCamera = new THREE.PerspectiveCamera(45, w / h, 0.01, 1000);
    this.perspCamera.position.set(0, -80, 60);
    this.perspCamera.up.set(0, 0, 1);

    const aspect = w / h;
    const frustum = 50;
    this.orthoCamera = new THREE.OrthographicCamera(
      -frustum * aspect, frustum * aspect, frustum, -frustum, 0.01, 1000
    );
    this.orthoCamera.position.copy(this.perspCamera.position);
    this.orthoCamera.up.set(0, 0, 1);
    this.camera = this.perspCamera;

    // Lighting
    this._ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    this.scene.add(this._ambientLight);

    this._dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
    this._dirLight.position.set(50, -30, 80);
    this._dirLight.castShadow = true;
    this._dirLight.shadow.mapSize.set(2048, 2048);
    this.scene.add(this._dirLight);

    const fillLight = new THREE.DirectionalLight(0x8888ff, 0.3);
    fillLight.position.set(-50, 30, 40);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffffee, 0.25);
    rimLight.position.set(0, 50, -20);
    this.scene.add(rimLight);

    this.boardGroup = new THREE.Group();
    this.scene.add(this.boardGroup);

    this._grid = new THREE.GridHelper(200, 40, 0x1a2030, 0x141a24);
    this._grid.rotation.x = Math.PI / 2;
    this._grid.position.z = 0;
    this.scene.add(this._grid);

    this._setupControls();
    new ResizeObserver(() => this._onResize()).observe(this.canvas.parentElement);
    this._animate();
  }

  _buildEnvMap() {
    const size = 16;
    const colors = [
      [30, 40, 60], [20, 25, 40], [40, 50, 70],
      [25, 30, 50], [60, 80, 120], [15, 18, 28],
    ];
    const images = colors.map(([r, g, b]) => {
      const c = document.createElement('canvas');
      c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, size, size);
      return c;
    });
    const tex = new THREE.CubeTexture(images);
    tex.needsUpdate = true;
    this._envMap = tex;
    this.scene.environment = tex;
  }

  // ── Controls ──────────────────────────────────────────
  _setupControls() {
    let isDragging = false, isPanning = false;
    let lastMouse = { x: 0, y: 0 };

    // Trackball orbit: store offset vector + up, no spherical angles = no pole lock
    const target = new THREE.Vector3(0, 0, 0.8);
    let radius = 100;
    const offset = new THREE.Vector3();
    const camUp = new THREE.Vector3(0, 0, 1);

    // Set initial view: looking from front-top-right
    offset.set(1, -1, 1).normalize().multiplyScalar(radius);
    this._target = target;
    this._orbitRadius = radius;
    this._orbitOffset = offset;
    this._orbitUp = camUp;

    const updateCamera = () => {
      this.camera.position.copy(target).add(offset);
      this.camera.up.copy(camUp);
      this.camera.lookAt(target);

      if (this.isOrtho) {
        const a = this.canvas.clientWidth / this.canvas.clientHeight;
        const r = offset.length();
        const f = r * 0.5;
        this.orthoCamera.left = -f * a;
        this.orthoCamera.right = f * a;
        this.orthoCamera.top = f;
        this.orthoCamera.bottom = -f;
        this.orthoCamera.position.copy(this.camera.position);
        this.orthoCamera.up.copy(camUp);
        this.orthoCamera.lookAt(target);
        this.orthoCamera.updateProjectionMatrix();
      }
    };
    this._updateCamera = updateCamera;
    updateCamera();

    const _rotAxis = new THREE.Vector3();
    const _quat = new THREE.Quaternion();

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        this._pickOrbitCenter(e);
        return;
      }
      if (e.button === 0 && !e.shiftKey) { isDragging = true; isPanning = false; }
      else { isDragging = false; isPanning = true; }
      lastMouse = { x: e.clientX, y: e.clientY };
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const dx = e.clientX - lastMouse.x;
      const dy = e.clientY - lastMouse.y;
      lastMouse = { x: e.clientX, y: e.clientY };

      if (isDragging) {
        // Horizontal: rotate around camera's up axis (tilt at any orientation)
        if (dx !== 0) {
          _rotAxis.copy(camUp).normalize();
          _quat.setFromAxisAngle(_rotAxis, -dx * 0.005);
          offset.applyQuaternion(_quat);
        }
        // Vertical: rotate around camera's right axis
        if (dy !== 0) {
          this.camera.matrixWorld.extractBasis(_rotAxis, new THREE.Vector3(), new THREE.Vector3());
          _quat.setFromAxisAngle(_rotAxis, -dy * 0.005);
          offset.applyQuaternion(_quat);
          camUp.applyQuaternion(_quat);
        }
        updateCamera();
      } else if (isPanning) {
        const panSpeed = offset.length() * 0.001;
        const right = new THREE.Vector3();
        const up = new THREE.Vector3();
        this.camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());
        target.addScaledVector(right, -dx * panSpeed);
        target.addScaledVector(up, dy * panSpeed);
        updateCamera();
      }
    });

    this.canvas.addEventListener('pointerup', () => { isDragging = false; isPanning = false; });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.1 : 0.9;
      offset.multiplyScalar(factor);
      const r = offset.length();
      if (r < 0.5) offset.normalize().multiplyScalar(0.5);
      else if (r > 500) offset.normalize().multiplyScalar(500);
      updateCamera();
    }, { passive: false });

    // Touch: two-finger pinch zoom
    let lastPinchDist = 0;
    this.canvas.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        const tdx = e.touches[0].clientX - e.touches[1].clientX;
        const tdy = e.touches[0].clientY - e.touches[1].clientY;
        lastPinchDist = Math.sqrt(tdx * tdx + tdy * tdy);
      }
    }, { passive: true });
    this.canvas.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2) {
        const tdx = e.touches[0].clientX - e.touches[1].clientX;
        const tdy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.sqrt(tdx * tdx + tdy * tdy);
        if (lastPinchDist > 0) {
          offset.multiplyScalar(lastPinchDist / dist);
          const r = offset.length();
          if (r < 0.5) offset.normalize().multiplyScalar(0.5);
          else if (r > 500) offset.normalize().multiplyScalar(500);
          updateCamera();
        }
        lastPinchDist = dist;
      }
    }, { passive: true });
  }

  _pickOrbitCenter(e) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    const hits = raycaster.intersectObjects(this.boardGroup.children, true);
    if (hits.length > 0) {
      this._target.copy(hits[0].point);
      this._updateCamera();
    }
  }

  _onResize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.perspCamera.aspect = w / h;
    this.perspCamera.updateProjectionMatrix();
    if (this._updateCamera) this._updateCamera();
  }

  _animate() {
    this._animId = requestAnimationFrame(() => this._animate());

    // Smooth explode animation
    if (Math.abs(this.explodeAmount - this._explodeTarget) > 0.001) {
      this.explodeAmount += (this._explodeTarget - this.explodeAmount) * 0.12;
      this._applyExplode();
    }

    this.renderer.render(this.scene, this.camera);
  }

  // ── STL / OBJ loading ─────────────────────────────────
  async loadSTL(arrayBuffer, name) {
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    const loader = new STLLoader();
    const geometry = loader.parse(arrayBuffer);
    geometry.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0x8899aa,
      roughness: 0.4,
      metalness: 0.3,
      envMap: this._envMap,
      envMapIntensity: 0.8,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geometry, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    this._centerAndScale(mesh);
    this.boardGroup.add(mesh);

    const entry = { mesh, name: name || 'STL Model', type: 'stl-model', basePos: mesh.position.clone() };
    this.meshLayers.push(entry);
    this.importedMeshes.push(entry);
    this.fitToView();
  }

  async loadOBJ(text, name) {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    const loader = new OBJLoader();
    const group = loader.parse(text);

    const mat = new THREE.MeshStandardMaterial({
      color: 0x8899aa,
      roughness: 0.4,
      metalness: 0.3,
      envMap: this._envMap,
      envMapIntensity: 0.8,
      side: THREE.DoubleSide,
    });

    group.traverse(child => {
      if (child.isMesh) {
        child.material = mat;
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });

    this._centerAndScale(group);
    this.boardGroup.add(group);

    // Collect individual meshes for explode
    const meshes = [];
    group.traverse(child => { if (child.isMesh) meshes.push(child); });

    if (meshes.length <= 1) {
      const entry = { mesh: group, name: name || 'OBJ Model', type: 'obj-model', basePos: group.position.clone() };
      this.meshLayers.push(entry);
      this.importedMeshes.push(entry);
    } else {
      meshes.forEach((m, i) => {
        const center = new THREE.Vector3();
        m.geometry.computeBoundingBox();
        m.geometry.boundingBox.getCenter(center);
        m.localToWorld(center);
        const entry = {
          mesh: m,
          name: `${name || 'OBJ'} Part ${i + 1}`,
          type: 'obj-part',
          basePos: center.clone(),
          _worldCenter: center.clone(),
        };
        this.meshLayers.push(entry);
        this.importedMeshes.push(entry);
      });
    }
    this.fitToView();
  }

  async loadSTEP(arrayBuffer, name, onProgress) {
    const cacheKey = await this._hashBuffer(arrayBuffer);
    const cached = await this._getCachedMeshes(cacheKey);

    let meshDataList;
    if (cached) {
      meshDataList = cached;
      onProgress?.('cache-hit');
    } else {
      meshDataList = await this._parseSTEPInWorker(arrayBuffer, onProgress);
      this._cacheMeshes(cacheKey, meshDataList);
    }

    this._buildSTEPScene(meshDataList, name);
    this.fitToView();
  }

  _buildSTEPScene(meshDataList, name) {
    const group = new THREE.Group();
    const colors = [0x8899aa, 0x7799bb, 0x99aacc, 0x6688aa, 0xaabbcc];

    for (let i = 0; i < meshDataList.length; i++) {
      const md = meshDataList[i];
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(md.position, 3));
      if (md.normal) geo.setAttribute('normal', new THREE.Float32BufferAttribute(md.normal, 3));
      if (md.index) geo.setIndex(new THREE.BufferAttribute(new Uint32Array(md.index), 1));
      if (!md.normal) geo.computeVertexNormals();

      let color = colors[i % colors.length];
      if (md.color) {
        const c = md.color;
        const needsScale = c[0] > 1 || c[1] > 1 || c[2] > 1;
        const s = needsScale ? 1 / 255 : 1;
        color = new THREE.Color(c[0] * s, c[1] * s, c[2] * s);
      }

      const mat = new THREE.MeshStandardMaterial({
        color, roughness: 0.35, metalness: 0.2,
        envMap: this._envMap, envMapIntensity: 0.8, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }

    this._centerAndScale(group);
    this.boardGroup.add(group);

    const meshes = [];
    group.traverse(child => { if (child.isMesh) meshes.push(child); });

    if (meshes.length <= 1 && meshes.length > 0) {
      const m = meshes[0];
      const entry = { mesh: m, name: name || 'STEP Model', type: 'step-model', basePos: group.position.clone(), _group: group };
      this.meshLayers.push(entry);
      this.importedMeshes.push(entry);
    } else if (meshes.length > 1) {
      meshes.forEach((m, i) => {
        const center = new THREE.Vector3();
        m.geometry.computeBoundingBox();
        m.geometry.boundingBox.getCenter(center);
        m.localToWorld(center);
        const entry = {
          mesh: m, name: `${name || 'STEP'} Part ${i + 1}`, type: 'step-part',
          basePos: center.clone(), _worldCenter: center.clone(),
        };
        this.meshLayers.push(entry);
        this.importedMeshes.push(entry);
      });
    }
  }

  async _parseSTEPInWorker(arrayBuffer, onProgress) {
    if (!this._occtWorker) {
      this._occtWorker = new Worker('js/occt-worker.js');
    }
    const worker = this._occtWorker;
    const id = Date.now();

    return new Promise((resolve, reject) => {
      const handler = (e) => {
        if (e.data.id !== id) return;
        if (e.data.status === 'parsing') { onProgress?.('parsing'); return; }
        worker.removeEventListener('message', handler);
        if (e.data.ok) resolve(e.data.meshes);
        else reject(new Error(e.data.error));
      };
      worker.addEventListener('message', handler);
      worker.postMessage({ id, action: 'parse', data: arrayBuffer }, [arrayBuffer]);
    });
  }

  async _loadOCCT() {
    if (!this._occtWorker) {
      this._occtWorker = new Worker('js/occt-worker.js');
    }
    const id = Date.now();
    return new Promise((resolve, reject) => {
      const handler = (e) => {
        if (e.data.id !== id) return;
        this._occtWorker.removeEventListener('message', handler);
        if (e.data.ok) resolve();
        else reject(new Error(e.data.error));
      };
      this._occtWorker.addEventListener('message', handler);
      this._occtWorker.postMessage({ id, action: 'init' });
    });
  }

  // ── IndexedDB mesh cache ─────────────────────────────
  async _hashBuffer(buf) {
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  _openCacheDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('step-mesh-cache', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('meshes');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async _getCachedMeshes(key) {
    try {
      const db = await this._openCacheDB();
      return new Promise((resolve) => {
        const tx = db.transaction('meshes', 'readonly');
        const req = tx.objectStore('meshes').get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch { return null; }
  }

  async _cacheMeshes(key, meshDataList) {
    try {
      const serializable = meshDataList.map(m => ({
        position: Array.from(m.position),
        normal: m.normal ? Array.from(m.normal) : null,
        index: m.index ? Array.from(m.index) : null,
        color: m.color,
      }));
      const db = await this._openCacheDB();
      const tx = db.transaction('meshes', 'readwrite');
      tx.objectStore('meshes').put(serializable, key);
    } catch { /* cache failure is non-fatal */ }
  }

  _centerAndScale(obj) {
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);

    if (maxDim > 0) {
      const scale = 50 / maxDim;
      obj.scale.setScalar(scale);
    }

    // Re-compute after scale, then place bottom on z=0 and center XY
    box.setFromObject(obj);
    const center = box.getCenter(new THREE.Vector3());
    obj.position.x -= center.x;
    obj.position.y -= center.y;
    obj.position.z -= box.min.z;

    this._updateGridPosition();
  }

  _updateGridPosition() {
    if (!this._grid || !this.boardGroup) return;
    const box = new THREE.Box3().setFromObject(this.boardGroup);
    if (!box.isEmpty()) {
      this._grid.position.z = box.min.z;
      const size = box.getSize(new THREE.Vector3());
      const gridSize = Math.max(size.x, size.y, 200) * 1.5;
      this._grid.scale.setScalar(gridSize / 200);
    }
  }

  // ── Build PCB from parsed Gerber data ─────────────────
  buildFromGerber(layers, drills) {
    if (!this.boardGroup) return;
    while (this.boardGroup.children.length) {
      const child = this.boardGroup.children[0];
      this.boardGroup.remove(child);
      child.geometry?.dispose();
      child.material?.dispose();
    }
    this.meshLayers = [];
    this.importedMeshes = [];

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const l of layers) {
      minX = Math.min(minX, l.bounds.minX);
      minY = Math.min(minY, l.bounds.minY);
      maxX = Math.max(maxX, l.bounds.maxX);
      maxY = Math.max(maxY, l.bounds.maxY);
    }
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 100; maxY = 100; }

    const boardW = maxX - minX;
    const boardH = maxY - minY;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const scale = layers[0]?.unit === 'inch' ? 25.4 : 1;

    this._addSubstrate(cx * scale, cy * scale, boardW * scale, boardH * scale);

    for (const layer of layers) {
      const type = layer._layerType || 'unknown';
      const stackup = STACKUP_DEFAULTS[type] || STACKUP_DEFAULTS['unknown'];
      this._addGerberLayer(layer, type, stackup, scale, cx, cy);
    }

    for (const drill of drills) {
      const dscale = drill.unit === 'inch' ? 25.4 : 1;
      this._addDrillHoles(drill, dscale, cx, cy);
    }

    this.fitToView();
  }

  _addSubstrate(cx, cy, w, h) {
    const geo = new THREE.BoxGeometry(w, h, 1.52);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xc2a366, roughness: 0.8, metalness: 0.0, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, cy, 0.76);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    this.boardGroup.add(mesh);
    this.meshLayers.push({ mesh, name: 'Substrate (FR4)', type: 'substrate', z: 0, baseZ: 0.76 });
  }

  _addGerberLayer(layer, type, stackup, scale, boardCX, boardCY) {
    const positions = [];
    const indices = [];
    const z = stackup.z;
    const h = stackup.h;

    for (const obj of layer.objects) {
      const baseVtx = positions.length / 3;
      if (obj.type === 'line') {
        this._extrudeLine(positions, indices, obj, z, h, scale, baseVtx);
      } else if (obj.type === 'flash') {
        this._extrudeFlash(positions, indices, obj, layer.apertures[obj.aperture], z, h, scale, baseVtx);
      } else if (obj.type === 'region') {
        this._extrudeRegion(positions, indices, obj, z, h, scale, baseVtx);
      } else if (obj.type === 'arc') {
        this._extrudeLine(positions, indices, { ...obj, type: 'line' }, z, h, scale, baseVtx);
      }
    }

    if (positions.length === 0) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const color = LAYER_COLORS[type] || 0x888888;
    const isMask = type.includes('mask');
    const isCopper = type.includes('copper');

    const mat = new THREE.MeshStandardMaterial({
      color: isMask ? this.maskColor : color,
      roughness: isCopper ? 0.3 : 0.6,
      metalness: isCopper ? 0.8 : 0.1,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.boardGroup.add(mesh);

    this.meshLayers.push({
      mesh, name: layer._name || type, type,
      z: stackup.z, baseZ: stackup.z + stackup.h / 2,
      isMask, isCopper,
    });
  }

  _extrudeLine(pos, idx, obj, z, h, s, base) {
    const x1 = obj.x1 * s, y1 = obj.y1 * s, x2 = obj.x2 * s, y2 = obj.y2 * s;
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) return;
    const w = 0.15 * s;
    const nx = -dy / len * w, ny = dx / len * w;
    const corners = [[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]];
    for (const [cx, cy] of corners) { pos.push(cx, cy, z); }
    for (const [cx, cy] of corners) { pos.push(cx, cy, z + h); }
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    const t = base + 4;
    idx.push(t, t + 1, t + 2, t, t + 2, t + 3);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      idx.push(base + i, base + j, t + j, base + i, t + j, t + i);
    }
  }

  _extrudeFlash(pos, idx, obj, ap, z, h, s, base) {
    const x = obj.x * s, y = obj.y * s;
    if (!ap) return;
    if (ap.shape === 'C') {
      const r = (ap.params[0] || 0) * s / 2;
      const seg = 12;
      pos.push(x, y, z);
      pos.push(x, y, z + h);
      for (let i = 0; i < seg; i++) {
        const a = 2 * Math.PI * i / seg;
        pos.push(x + r * Math.cos(a), y + r * Math.sin(a), z);
        pos.push(x + r * Math.cos(a), y + r * Math.sin(a), z + h);
      }
      for (let i = 0; i < seg; i++) {
        const j = (i + 1) % seg;
        const bi = base + 2 + i * 2, bj = base + 2 + j * 2;
        idx.push(base, bj, bi);
        idx.push(base + 1, bi + 1, bj + 1);
        idx.push(bi, bj, bj + 1, bi, bj + 1, bi + 1);
      }
    } else if (ap.shape === 'R' || ap.shape === 'O') {
      const hw = (ap.params[0] || 0) * s / 2;
      const hh = (ap.params[1] || ap.params[0] || 0) * s / 2;
      const corners = [[x - hw, y - hh], [x + hw, y - hh], [x + hw, y + hh], [x - hw, y + hh]];
      for (const [cx, cy] of corners) { pos.push(cx, cy, z); }
      for (const [cx, cy] of corners) { pos.push(cx, cy, z + h); }
      idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
      const t = base + 4;
      idx.push(t, t + 1, t + 2, t, t + 2, t + 3);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        idx.push(base + i, base + j, t + j, base + i, t + j, t + i);
      }
    }
  }

  _extrudeRegion(pos, idx, obj, z, h, s, base) {
    const pts = obj.points;
    if (!pts || pts.length < 3) return;
    const n = pts.length;
    for (const p of pts) { pos.push(p.x * s, p.y * s, z); }
    for (const p of pts) { pos.push(p.x * s, p.y * s, z + h); }
    for (let i = 1; i < n - 1; i++) {
      idx.push(base, base + i + 1, base + i);
      idx.push(base + n, base + n + i, base + n + i + 1);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i);
    }
  }

  _addDrillHoles(drill, scale, boardCX, boardCY) {
    for (const hit of drill.hits) {
      const tool = drill.tools[hit.tool];
      const r = (tool ? tool.dia / 2 : 0.15) * scale;
      const geo = new THREE.CylinderGeometry(r, r, 1.8, 8);
      geo.rotateX(Math.PI / 2);
      const mat = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.5, metalness: 0.3 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(hit.x * scale, hit.y * scale, 0.76);
      this.boardGroup.add(mesh);
    }
  }

  // ── Render modes ──────────────────────────────────────
  setRenderMode(mode) {
    this.renderMode = mode;

    for (const ml of this.meshLayers) {
      const mat = ml.mesh.material;
      if (!mat) continue;
      switch (mode) {
        case 'solid':
          mat.wireframe = false;
          mat.transparent = false;
          mat.opacity = 1;
          mat.depthWrite = true;
          const isImported = ml.type?.includes('stl') || ml.type?.includes('obj') || ml.type?.includes('step');
          mat.roughness = ml.isCopper ? 0.3 : (isImported ? 0.4 : 0.6);
          mat.metalness = ml.isCopper ? 0.8 : (isImported ? 0.3 : 0.1);
          break;
        case 'realistic':
          mat.wireframe = false;
          mat.transparent = false;
          mat.opacity = 1;
          mat.depthWrite = true;
          mat.roughness = ml.isCopper ? 0.15 : 0.35;
          mat.metalness = ml.isCopper ? 0.95 : 0.2;
          mat.envMapIntensity = 1.5;
          break;
        case 'wireframe':
          mat.wireframe = true;
          mat.transparent = false;
          mat.opacity = 1;
          mat.depthWrite = true;
          break;
        case 'xray':
          mat.wireframe = false;
          mat.transparent = true;
          mat.opacity = this.xrayOpacity;
          mat.depthWrite = false;
          mat.side = THREE.DoubleSide;
          break;
      }
      mat.needsUpdate = true;
    }

    if (this._grid) this._grid.visible = mode !== 'xray';
    if (mode === 'xray') this._addEdgeOverlays();
    else this._removeEdgeOverlays();
  }

  _addEdgeOverlays() {
    this._removeEdgeOverlays();
    // Skip edges for large models — too slow
    if (this.meshLayers.length > 40) return;
    for (const ml of this.meshLayers) {
      const geo = ml.mesh.geometry;
      if (!geo) continue;
      // Skip high-poly meshes (>50k triangles)
      const triCount = geo.index ? geo.index.count / 3 : (geo.attributes.position?.count || 0) / 3;
      if (triCount > 50000) continue;
      const edges = new THREE.EdgesGeometry(geo, 15);
      const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({
        color: ml.isCopper ? 0xffaa44 : (ml.type?.includes('stl') || ml.type?.includes('obj') || ml.type?.includes('step') ? 0x66ccff : 0x58a6ff),
        transparent: true,
        opacity: 0.6,
      }));
      line.position.copy(ml.mesh.position);
      line.rotation.copy(ml.mesh.rotation);
      line.scale.copy(ml.mesh.scale);
      line.userData._edgeOverlay = true;
      this.boardGroup.add(line);
    }
  }

  _removeEdgeOverlays() {
    const toRemove = this.boardGroup.children.filter(c => c.userData._edgeOverlay);
    for (const c of toRemove) {
      this.boardGroup.remove(c);
      c.geometry?.dispose();
      c.material?.dispose();
    }
  }

  // ── View presets ──────────────────────────────────────
  setView(preset) {
    const r = this._orbitOffset.length();
    const dir = new THREE.Vector3();
    const up = new THREE.Vector3(0, 0, 1);
    switch (preset) {
      case 'top':    dir.set(0, 0, 1);  up.set(0, 1, 0); break;
      case 'bottom': dir.set(0, 0, -1); up.set(0, -1, 0); break;
      case 'front':  dir.set(0, -1, 0); break;
      case 'back':   dir.set(0, 1, 0);  break;
      case 'right':  dir.set(1, 0, 0);  break;
      case 'left':   dir.set(-1, 0, 0); break;
    }
    this._orbitOffset.copy(dir).multiplyScalar(r);
    this._orbitUp.copy(up);
    this._updateCamera();
  }

  toggleOrtho() {
    this.isOrtho = !this.isOrtho;
    if (this.isOrtho) {
      this.orthoCamera.position.copy(this.perspCamera.position);
      this.orthoCamera.quaternion.copy(this.perspCamera.quaternion);
      this.camera = this.orthoCamera;
    } else {
      this.camera = this.perspCamera;
    }
    this._updateCamera();
    document.getElementById('btn-ortho').classList.toggle('active', this.isOrtho);
  }

  flipModel() {
    if (!this.boardGroup || this.boardGroup.children.length === 0) return;
    this.boardGroup.rotation.x += Math.PI;
    // Re-place on grid after flip
    const box = new THREE.Box3().setFromObject(this.boardGroup);
    const center = box.getCenter(new THREE.Vector3());
    this.boardGroup.position.x -= center.x;
    this.boardGroup.position.y -= center.y;
    this.boardGroup.position.z -= box.min.z;
    this._updateGridPosition();
    this.fitToView();
  }

  fitToView() {
    if (this.boardGroup.children.length === 0) return;
    const box = new THREE.Box3().setFromObject(this.boardGroup);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    this._target.copy(center);
    const r = Math.max(size.x, size.y, size.z) * 1.5;
    this._orbitOffset.set(1, -1, 1).normalize().multiplyScalar(r);
    this._orbitUp.set(0, 0, 1);
    this._updateCamera();
  }

  // ── Exploded view (animated) ──────────────────────────
  toggleExplode() {
    this.exploded = !this.exploded;
    this._explodeTarget = this.exploded ? 0.5 : 0;
    document.getElementById('explode-dist').value = this.exploded ? 50 : 0;
    document.getElementById('btn-explode').classList.toggle('active', this.exploded);
  }

  setExplodeDistance(t) {
    this._explodeTarget = t;
  }

  _applyExplode() {
    const t = this.explodeAmount;
    const maxDist = 20;

    // PCB layers: explode along Z
    for (const ml of this.meshLayers) {
      if (ml.baseZ !== undefined && !ml.type?.includes('stl') && !ml.type?.includes('obj') && !ml.type?.includes('step')) {
        const baseZ = ml.baseZ || 0;
        const offset = (baseZ - 0.76) * t * maxDist;
        ml.mesh.position.z = baseZ + offset;
      }
    }

    // Imported meshes: explode radially from center
    if (this.importedMeshes.length > 1) {
      const center = new THREE.Vector3();
      for (const m of this.importedMeshes) {
        center.add(m._worldCenter || m.basePos || new THREE.Vector3());
      }
      center.divideScalar(this.importedMeshes.length);

      for (const m of this.importedMeshes) {
        const src = m._worldCenter || m.basePos || new THREE.Vector3();
        const dir = new THREE.Vector3().subVectors(src, center);
        if (dir.length() < 0.01) dir.set(0, 0, 1);
        dir.normalize();
        const offset = dir.multiplyScalar(t * maxDist * 2);
        if (m.mesh.parent) {
          m.mesh.position.copy(offset);
        }
      }
    }
  }

  // ── Section plane ─────────────────────────────────────
  toggleSection() {
    this.sectionEnabled = !this.sectionEnabled;
    if (this.sectionEnabled) {
      this.renderer.clippingPlanes = [this.sectionPlane];
      this._updateSectionFromBounds();
    } else {
      this.renderer.clippingPlanes = [];
    }
    document.getElementById('btn-section').classList.toggle('active', this.sectionEnabled);
  }

  setSectionAxis(axis) {
    this._sectionAxis = axis;
    const n = this.sectionPlane.normal;
    if (axis === 'x') n.set(1, 0, 0);
    else if (axis === 'y') n.set(0, 1, 0);
    else n.set(0, 0, 1);
    this._updateSectionFromBounds();
  }

  setSectionPosition(t) {
    this._sectionT = t;
    this._updateSectionFromBounds();
  }

  _updateSectionFromBounds() {
    if (!this.boardGroup || this.boardGroup.children.length === 0) return;
    const box = new THREE.Box3().setFromObject(this.boardGroup);
    const axis = this._sectionAxis || 'z';
    const t = this._sectionT ?? 0;
    const min = axis === 'x' ? box.min.x : axis === 'y' ? box.min.y : box.min.z;
    const max = axis === 'x' ? box.max.x : axis === 'y' ? box.max.y : box.max.z;
    const pos = min + (max - min) * ((t + 100) / 200);
    if (axis === 'x') this.sectionPlane.normal.set(1, 0, 0);
    else if (axis === 'y') this.sectionPlane.normal.set(0, 1, 0);
    else this.sectionPlane.normal.set(0, 0, 1);
    this.sectionPlane.constant = -pos;
  }

  // ── Material controls ─────────────────────────────────
  setMaskColor(hex) {
    this.maskColor = parseInt(hex.replace('#', ''), 16);
    for (const ml of this.meshLayers) {
      if (ml.isMask) ml.mesh.material.color.setHex(this.maskColor);
    }
  }

  setSurfaceFinish(finish) {
    this.finishColor = FINISH_COLORS[finish] || FINISH_COLORS.hasl;
    for (const ml of this.meshLayers) {
      if (ml.isCopper) ml.mesh.material.color.setHex(this.finishColor);
    }
  }

  setXrayOpacity(val) {
    this.xrayOpacity = val;
    if (this.renderMode === 'xray') {
      for (const ml of this.meshLayers) {
        if (ml.mesh.material) ml.mesh.material.opacity = val;
      }
    }
  }

  // ── Layer visibility ──────────────────────────────────
  getMeshLayers() {
    return this.meshLayers.map(ml => ({ name: ml.name, type: ml.type }));
  }

  toggleLayerVisibility(index) {
    const ml = this.meshLayers[index];
    if (!ml) return true;
    ml.mesh.visible = !ml.mesh.visible;
    return ml.mesh.visible;
  }

  // ── Utilities ─────────────────────────────────────────
  clearScene() {
    if (!this.boardGroup) return;
    while (this.boardGroup.children.length) {
      const child = this.boardGroup.children[0];
      this.boardGroup.remove(child);
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
        else child.material.dispose();
      }
    }
    this.meshLayers = [];
    this.importedMeshes = [];
  }

  exportPNG() {
    this.renderer.render(this.scene, this.camera);
    const link = document.createElement('a');
    link.download = 'pcb-3d-export.png';
    link.href = this.canvas.toDataURL('image/png');
    link.click();
  }

  setBackgroundColor(hex) {
    this.renderer.setClearColor(new THREE.Color(hex));
  }

  setGridColor(hex) {
    if (!this._grid) return;
    const pos = this._grid.position.clone();
    const rot = this._grid.rotation.clone();
    const scl = this._grid.scale.clone();
    const vis = this._grid.visible;
    this.scene.remove(this._grid);
    this._grid.geometry.dispose();
    const mats = Array.isArray(this._grid.material) ? this._grid.material : [this._grid.material];
    mats.forEach(m => m.dispose());
    const c = new THREE.Color(hex);
    this._grid = new THREE.GridHelper(200, 40, c, c);
    this._grid.position.copy(pos);
    this._grid.rotation.copy(rot);
    this._grid.scale.copy(scl);
    this._grid.visible = vis;
    this.scene.add(this._grid);
  }

  setGridVisible(v) {
    if (this._grid) this._grid.visible = v;
  }

  setLightPosition(x, y, z) {
    if (this._dirLight) this._dirLight.position.set(x, y, z);
  }

  setLightIntensity(v) {
    if (this._dirLight) this._dirLight.intensity = v;
  }

  setAmbientIntensity(v) {
    if (this._ambientLight) this._ambientLight.intensity = v;
  }
}
