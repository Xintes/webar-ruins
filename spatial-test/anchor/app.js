import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { computePlacement, horizontalDisplacement, distanceToPoint } from './placement.mjs';

// Spatial Test v3: one-time OpenCV recognition, one manual XR alignment,
// then WebXR 6DoF tracking with a fixed world-space model. The recognition
// homography is NOT a 3D pose and cannot be carried automatically across
// separate getUserMedia -> WebXR camera sessions.
const $ = (id) => document.getElementById(id);
const ui = {
  api: $('api'), zone: $('zone'), video: $('camera'), cvCanvas: $('detection-canvas'),
  previewLabel: $('preview-label'), cvStatus: $('cv-status'), counter: $('request-count'),
  viewName: $('view-name'), startCamera: $('start-camera'), scan: $('scan'),
  resetScan: $('reset-scan'), startAR: $('start-ar'), support: $('support'),
  arOverlay: $('ar-overlay'), arState: $('ar-state'), arTip: $('ar-tip'),
  place: $('place'), relock: $('relock'), exit: $('exit-ar'),
  moved: $('moved'), toTarget: $('to-target'), reticle: $('reticle'),
  modelInfo: $('model-info'), arDistance: $('ar-distance'),
  arDistanceText: $('ar-distance-text'), arOffset: $('ar-offset'),
  arOffsetText: $('ar-offset-text')
};

const DEFAULT_API = location.hostname.endsWith('.github.io')
  ? 'https://webar-ruins.onrender.com' : '';
const queryApi = new URLSearchParams(location.search).get('api');
ui.api.value = queryApi ?? localStorage.getItem('webar-cv-api') ?? DEFAULT_API;

const MAX_SCAN_ATTEMPTS = 12;
const RETRY_PAUSE_MS = 1250;
const CAPTURE_WIDTH = 960;
const settings = {
  distance: 3.0,
  offset: -1.5,
  cameraHeight: 1.5,
  height: 0.0,
  yawDeg: 0,
  scale: 0.3
};
const formControls = {
  distance: $('distance'), offset: $('offset'), cameraHeight: $('camera-height'),
  height: $('height'), yawDeg: $('yaw'), scale: $('scale')
};
const modelLoader = new GLTFLoader();
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.02, 300);
const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local');
$('three-root').appendChild(renderer.domElement);
scene.add(new THREE.HemisphereLight(0xffffff, 0x647580, 2));
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.position.set(-5, 12, 8);
scene.add(sun);
const modelAnchor = new THREE.Group();
modelAnchor.visible = false;
scene.add(modelAnchor);

let model = null;
let stream = null;
let searching = false;
let searchToken = 0;
let activeRequest = null;
let submittedFrames = 0;
let recognition = null;
let xrAvailable = false;
let activeSession = null;
let spaceForReset = null;
let placed = false;
let lockedPose = null;
let latestPose = null;
let latestPoseAt = -Infinity;
let lastMetricsTime = 0;
const forward = new THREE.Vector3();
const orientation = new THREE.Quaternion();
const targetInWorld = new THREE.Vector3();

function setMessage(element, message, level = '') {
  element.textContent = message;
  element.classList.toggle('ok', level === 'ok');
  element.classList.toggle('no', level === 'error');
}
function setARStatus(message) { ui.arState.textContent = message; }
function allowAR() { ui.startAR.disabled = !recognition || !xrAvailable || !!activeSession; }
function apiPath(path) {
  const root = ui.api.value.trim().replace(/\/+$/, '');
  if (!root && location.hostname.endsWith('.github.io')) {
    throw new Error('Укажите адрес сервера OpenCV.');
  }
  if (root && !/^https?:\/\//i.test(root)) {
    throw new Error('Адрес API должен начинаться с https://');
  }
  return `${root}${path}`;
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function disposeModel(object) {
  object.traverse((node) => {
    if (!node.isMesh) return;
    node.geometry?.dispose();
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (!material) continue;
      for (const name of ['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'emissiveMap', 'aoMap']) {
        material[name]?.dispose();
      }
      material.dispose();
    }
  });
}
function useModel(object, name) {
  const bounds = new THREE.Box3().setFromObject(object);
  if (bounds.isEmpty()) throw new Error('GLB не содержит геометрии.');
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  object.position.sub(new THREE.Vector3(center.x, bounds.min.y, center.z));
  if (model) {
    modelAnchor.remove(model);
    disposeModel(model);
  }
  modelAnchor.add(object);
  model = object;
  ui.modelInfo.textContent = `${name} · ${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} единиц до масштаба`;
}
function fallbackWall() {
  const group = new THREE.Group();
  const wallMaterial = new THREE.MeshStandardMaterial({ color: 0xad6146, roughness: .95 });
  const trimMaterial = new THREE.MeshStandardMaterial({ color: 0x654533, roughness: .92 });
  const addBox = (width, height, depth, x, y, z, material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    group.add(mesh);
  };
  addBox(12, 4.1, .65, 0, 2.05, 0, wallMaterial);
  addBox(12.3, .35, .85, 0, 4.25, 0, trimMaterial);
  for (let x = -5; x <= 5; x += 2.5) addBox(.3, .7, .12, x, 3, .39, trimMaterial);
  return group;
}
async function loadModel() {
  try {
    const gltf = await modelLoader.loadAsync('../models/demo-wall.glb');
    useModel(gltf.scene, 'demo-wall.glb');
  } catch (error) {
    console.warn('Cannot load GLB; using fallback', error);
    useModel(fallbackWall(), 'Резервная 3D-стена');
  }
}
async function loadOwnModel(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.glb')) {
    ui.modelInfo.textContent = 'Поддерживается файл .glb';
    return;
  }
  try {
    const bytes = await file.arrayBuffer();
    const gltf = await new Promise((resolve, reject) => modelLoader.parse(bytes, '', resolve, reject));
    useModel(gltf.scene, file.name);
  } catch (error) {
    console.error(error);
    ui.modelInfo.textContent = `Ошибка GLB: ${error.message || String(error)}`;
  }
}

function syncControls() {
  for (const [name, element] of Object.entries(formControls)) element.value = String(settings[name]);
  ui.arDistance.value = String(settings.distance);
  ui.arOffset.value = String(settings.offset);
  ui.arDistanceText.textContent = `${settings.distance.toFixed(1)} м`;
  ui.arOffsetText.textContent = `${settings.offset.toFixed(1)} м`;
}
function setSetting(name, raw) {
  const control = formControls[name];
  let number = Number(raw);
  if (!Number.isFinite(number) || raw === '') return;
  number = Math.min(Number(control.max), Math.max(Number(control.min), number));
  settings[name] = number;
  syncControls();
  // Only an explicit edit changes the saved position. Camera movement never does.
  if (placed && lockedPose) placeFromLockedPose();
}

function stopSearch() {
  searching = false;
  searchToken += 1;
  activeRequest?.abort();
  activeRequest = null;
  ui.scan.disabled = !stream;
}
function closeCamera() {
  stopSearch();
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
  ui.video.pause();
  ui.video.srcObject = null;
  ui.scan.disabled = true;
  ui.previewLabel.textContent = 'Камера остановлена';
}
async function turnOnCamera() {
  if (activeSession) return;
  closeCamera();
  recognition = null;
  allowAR();
  ui.resetScan.disabled = true;
  ui.viewName.textContent = '—';
  ui.cvCanvas.getContext('2d').clearRect(0, 0, ui.cvCanvas.width, ui.cvCanvas.height);
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Нужен HTTPS и доступ к камере.');
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    ui.video.srcObject = stream;
    await ui.video.play();
    ui.scan.disabled = false;
    ui.resetScan.disabled = false;
    ui.previewLabel.textContent = 'Покажите камере опорное изображение';
    setMessage(ui.cvStatus, 'Камера включена. Нажмите «Найти изображение».');
  } catch (error) {
    console.error(error);
    closeCamera();
    setMessage(ui.cvStatus, `Не удалось открыть камеру: ${error.message || String(error)}`, 'error');
  }
}
function drawPolygon(result) {
  const canvas = ui.cvCanvas;
  const video = ui.video;
  const vw = video.videoWidth || result.frame_width;
  const vh = video.videoHeight || result.frame_height;
  canvas.width = vw;
  canvas.height = vh;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, vw, vh);
  if (!Array.isArray(result.roi_polygon) || result.roi_polygon.length !== 4) return;
  const fx = vw / result.frame_width;
  const fy = vh / result.frame_height;
  const points = result.roi_polygon.map(([x, y]) => [x * fx, y * fy]);
  const centerX = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const centerY = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  context.strokeStyle = '#62ffb1';
  context.lineWidth = Math.max(3, vw / 280);
  context.beginPath();
  points.forEach(([x, y], index) => { if (index === 0) context.moveTo(x, y); else context.lineTo(x, y); });
  context.closePath();
  context.stroke();
  context.beginPath();
  context.moveTo(centerX - 24, centerY);
  context.lineTo(centerX + 24, centerY);
  context.moveTo(centerX, centerY - 24);
  context.lineTo(centerX, centerY + 24);
  context.strokeStyle = '#fff';
  context.stroke();
  result._screenCenter = { x: centerX / vw, y: centerY / vh };
}
function captureJPEG() {
  return new Promise((resolve, reject) => {
    const video = ui.video;
    if (!stream || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      reject(new Error('Камера ещё не выдала кадр.'));
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(CAPTURE_WIDTH, video.videoWidth);
    canvas.height = Math.max(120, Math.round(video.videoHeight * canvas.width / video.videoWidth));
    const context = canvas.getContext('2d');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Не удалось сохранить кадр')), 'image/jpeg', .86);
  });
}
async function sendOneFrame() {
  const blob = await captureJPEG();
  const form = new FormData();
  form.append('frame', blob, 'frame.jpg');
  form.append('zone', ui.zone.value);
  const controller = new AbortController();
  activeRequest = controller;
  const timeout = setTimeout(() => controller.abort(), 45000);
  submittedFrames += 1;
  ui.counter.textContent = String(submittedFrames);
  try {
    const response = await fetch(apiPath('/api/track/frame'), {
      method: 'POST', body: form, signal: controller.signal, cache: 'no-store'
    });
    if (!response.ok) throw new Error(`OpenCV API: ${response.status}. ${(await response.text()).slice(0, 150)}`);
    return await response.json();
  } finally {
    clearTimeout(timeout);
    if (activeRequest === controller) activeRequest = null;
  }
}
async function findReference() {
  if (!stream || searching || activeSession) return;
  recognition = null;
  allowAR();
  searching = true;
  const token = ++searchToken;
  ui.scan.disabled = true;
  ui.resetScan.disabled = false;
  ui.viewName.textContent = '—';
  ui.cvCanvas.getContext('2d').clearRect(0, 0, ui.cvCanvas.width, ui.cvCanvas.height);
  ui.previewLabel.textContent = 'Поиск ориентира…';
  try {
    for (let attempt = 1; attempt <= MAX_SCAN_ATTEMPTS; attempt += 1) {
      if (!searching || token !== searchToken) return;
      setMessage(ui.cvStatus, `Поиск: попытка ${attempt} из ${MAX_SCAN_ATTEMPTS}. Держите изображение в кадре.`);
      let result;
      try {
        result = await sendOneFrame();
      } catch (error) {
        if (!searching || token !== searchToken) return;
        if (error.name === 'AbortError') {
          setMessage(ui.cvStatus, 'Сервер не ответил вовремя. Повторите поиск.', 'error');
          return;
        }
        setMessage(ui.cvStatus, `Ошибка запроса: ${error.message || String(error)}`, 'error');
        return;
      }
      if (!searching || token !== searchToken) return;
      if (result.found && Array.isArray(result.roi_polygon) && result.roi_polygon.length === 4) {
        // Critical: stop recognition immediately after a single validated match.
        recognition = result;
        searching = false;
        ui.scan.disabled = true;
        ui.resetScan.disabled = false;
        ui.viewName.textContent = `${result.view_label || result.view || 'найдено'}`;
        drawPolygon(result);
        ui.video.pause();
        ui.previewLabel.textContent = 'Изображение распознано · поиск остановлен';
        setMessage(ui.cvStatus,
          `Совпадение подтверждено: ${result.inliers} точек, ошибка ${result.median_error_px} px. Больше не отправляем кадры.`,
          'ok');
        allowAR();
        return;
      }
      setMessage(ui.cvStatus, `Пока не найдено: ${result.reason || 'недостаточно совпадений'}. Попытка ${attempt}/${MAX_SCAN_ATTEMPTS}.`);
      if (attempt < MAX_SCAN_ATTEMPTS) await sleep(RETRY_PAUSE_MS);
    }
    setMessage(ui.cvStatus, 'Лимит попыток достигнут. Измените ракурс и нажмите «Найти изображение» ещё раз.', 'error');
  } finally {
    if (token === searchToken) {
      searching = false;
      ui.scan.disabled = !stream || !!recognition;
    }
  }
}
function newSearch() {
  stopSearch();
  recognition = null;
  ui.video.play().catch((error) => console.warn(error));
  ui.viewName.textContent = '—';
  ui.cvCanvas.getContext('2d').clearRect(0, 0, ui.cvCanvas.width, ui.cvCanvas.height);
  ui.previewLabel.textContent = 'Готово к новому поиску';
  setMessage(ui.cvStatus, 'Новый поиск разрешён. Старое совпадение сброшено.');
  allowAR();
}
async function fetchZones() {
  try {
    const response = await fetch(apiPath('/api/track/zones'), { cache: 'no-store' });
    if (!response.ok) return;
    const json = await response.json();
    if (!Array.isArray(json.zones) || json.zones.length === 0) return;
    const current = ui.zone.value;
    ui.zone.innerHTML = '';
    for (const zone of json.zones) {
      const option = document.createElement('option');
      option.value = zone.id;
      option.textContent = `${zone.label} (${zone.views || 0} ракурсов)`;
      ui.zone.appendChild(option);
    }
    if (json.zones.some((zone) => zone.id === current)) ui.zone.value = current;
  } catch (error) {
    console.warn('Could not retrieve zones; using the tower default', error);
  }
}

// 6DoF placement. Recognition confirms WHICH object was seen;
// the user-provided distance and the XR crosshair determine the first world coordinate.
// From this point on, OpenCV is not involved in the render loop at all.
function snapshotPose(webxrPose) {
  const { position, orientation: rotation } = webxrPose.transform;
  orientation.set(rotation.x, rotation.y, rotation.z, rotation.w);
  forward.set(0, 0, -1).applyQuaternion(orientation);
  return {
    position: { x: position.x, y: position.y, z: position.z },
    forward: { x: forward.x, y: forward.y, z: forward.z }
  };
}
function placeFromLockedPose() {
  if (!lockedPose) return;
  const wallPlacement = computePlacement(lockedPose, settings);
  const referencePlacement = computePlacement(lockedPose, { ...settings, offset: 0 });
  modelAnchor.position.set(wallPlacement.x, wallPlacement.y, wallPlacement.z);
  modelAnchor.rotation.set(0, wallPlacement.yaw, 0);
  modelAnchor.scale.setScalar(wallPlacement.scale);
  targetInWorld.set(referencePlacement.x, referencePlacement.y, referencePlacement.z);
  modelAnchor.visible = true;
}
function lockAnchor() {
  if (!activeSession || !recognition || placed) return;
  if (!latestPose || performance.now() - latestPoseAt > 850) {
    setARStatus('Нет устойчивого положения камеры — подождите немного.');
    return;
  }
  try {
    lockedPose = { position: { ...latestPose.position }, forward: { ...latestPose.forward } };
    placeFromLockedPose();
    placed = true;
    ui.place.disabled = true;
    ui.relock.disabled = false;
    ui.reticle.classList.add('locked');
    ui.reticle.querySelector('small').textContent = 'Точка закреплена';
    setARStatus('Стена зафиксирована · 6DoF');
    ui.arTip.textContent = 'Теперь двигайтесь: ближе, дальше, вбок. OpenCV не вызывается; только WebXR отслеживает ваше движение.';
  } catch (error) {
    lockedPose = null;
    setARStatus(error.message || String(error));
  }
}
function unlockAnchor(message = 'Наведите прицел на изображение и закрепите один раз') {
  placed = false;
  lockedPose = null;
  modelAnchor.visible = false;
  ui.place.disabled = false;
  ui.relock.disabled = true;
  ui.reticle.classList.remove('locked');
  ui.reticle.querySelector('small').textContent = 'Центр ориентира';
  ui.moved.textContent = '0.00 м';
  ui.toTarget.textContent = '—';
  setARStatus(message);
  ui.arTip.textContent = 'Совместите центр прицела с серединой найденного участка фото. Одно нажатие — и дальнейший поиск не нужен.';
}
function onReferenceReset() {
  unlockAnchor('ARCore обновил систему координат. Нужна повторная калибровка по фото.');
}
function onXRSelect() { if (!placed) lockAnchor(); }
function onXREnd() {
  if (spaceForReset) spaceForReset.removeEventListener('reset', onReferenceReset);
  spaceForReset = null;
  activeSession = null;
  latestPose = null;
  latestPoseAt = -Infinity;
  placed = false;
  lockedPose = null;
  modelAnchor.visible = false;
  document.body.classList.remove('in-ar');
  $('three-root').setAttribute('aria-hidden', 'true');
  allowAR();
  setMessage(ui.support, 'AR завершён. Изображение уже распознано; следующая сессия потребует новой пространственной калибровки.');
}
async function startAR() {
  if (!recognition || !xrAvailable || activeSession) return;
  ui.startAR.disabled = true;
  // Release the getUserMedia stream before WebXR uses the same physical camera.
  // Do not await anything before requestSession: mobile Chrome requires a user gesture.
  closeCamera();
  try {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: ui.arOverlay }
    });
    activeSession = session;
    session.addEventListener('end', onXREnd, { once: true });
    session.addEventListener('select', onXRSelect);
    await renderer.xr.setSession(session);
    spaceForReset = renderer.xr.getReferenceSpace();
    spaceForReset?.addEventListener('reset', onReferenceReset);
    latestPose = null;
    latestPoseAt = -Infinity;
    document.body.classList.add('in-ar');
    $('three-root').setAttribute('aria-hidden', 'false');
    unlockAnchor();
    if (!session.domOverlayState) {
      setMessage(ui.support, 'В XR отсутствует DOM Overlay: коснитесь экрана для закрепления, выход — системной кнопкой.', 'error');
    }
  } catch (error) {
    console.error('XR session error', error);
    if (activeSession) {
      const session = activeSession;
      activeSession = null;
      try { await session.end(); } catch (_) { /* no-op */ }
    }
    onXREnd();
    setMessage(ui.support, `Не удалось открыть AR: ${error.message || String(error)}`, 'error');
  } finally {
    allowAR();
  }
}
async function stopAR() {
  if (!activeSession) return;
  try { await activeSession.end(); } catch (error) { console.warn(error); onXREnd(); }
}
function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
renderer.setAnimationLoop((time, frame) => {
  if (activeSession && frame) {
    const space = renderer.xr.getReferenceSpace();
    const pose = space ? frame.getViewerPose(space) : null;
    if (pose) {
      latestPose = snapshotPose(pose);
      latestPoseAt = performance.now();
      if (time - lastMetricsTime > 250) {
        if (placed && lockedPose) {
          ui.moved.textContent = `${horizontalDisplacement(lockedPose.position, latestPose.position).toFixed(2)} м`;
          ui.toTarget.textContent = `${distanceToPoint(latestPose.position, targetInWorld).toFixed(2)} м`;
          setARStatus('6DoF · координаты стены удерживаются');
        } else {
          setARStatus('6DoF готов · наведите прицел и закрепите');
        }
        lastMetricsTime = time;
      }
    } else if (time - lastMetricsTime > 400) {
      setARStatus('Ожидание отслеживания ARCore…');
      lastMetricsTime = time;
    }
  }
  renderer.render(scene, camera);
});

for (const [name, control] of Object.entries(formControls)) {
  control.addEventListener('change', () => setSetting(name, control.value));
}
ui.arDistance.addEventListener('input', () => setSetting('distance', ui.arDistance.value));
ui.arOffset.addEventListener('input', () => setSetting('offset', ui.arOffset.value));
$('model-file').addEventListener('change', (event) => loadOwnModel(event.target.files?.[0]));
ui.startCamera.addEventListener('click', turnOnCamera);
ui.scan.addEventListener('click', findReference);
ui.resetScan.addEventListener('click', () => { if (stream) newSearch(); else turnOnCamera(); });
ui.zone.addEventListener('change', () => { if (stream) newSearch(); else { recognition = null; allowAR(); } });
ui.api.addEventListener('change', () => {
  localStorage.setItem('webar-cv-api', ui.api.value.trim());
  if (stream) newSearch();
  void fetchZones();
});
ui.startAR.addEventListener('click', startAR);
ui.place.addEventListener('click', lockAnchor);
ui.relock.addEventListener('click', () => unlockAnchor('Выберите точку для перекалибровки'));
ui.exit.addEventListener('click', stopAR);
ui.arOverlay.addEventListener('beforexrselect', (event) => {
  if (event.target.closest('button,input,label,select')) event.preventDefault();
});
window.addEventListener('resize', resize);
window.addEventListener('pagehide', () => { closeCamera(); if (activeSession) void stopAR(); });

async function init() {
  syncControls();
  await loadModel();
  if (navigator.xr?.isSessionSupported) {
    try { xrAvailable = await navigator.xr.isSessionSupported('immersive-ar'); }
    catch (error) { console.warn(error); }
  }
  setMessage(ui.support,
    xrAvailable ? 'WebXR AR доступен. Сначала найдите изображение с OpenCV.' :
      'WebXR immersive-ar недоступен. Откройте страницу на Android в Chrome с ARCore.',
    xrAvailable ? 'ok' : 'error');
  allowAR();
  void fetchZones();
}
init();
