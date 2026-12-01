import * as THREE from 'three';
import { computePlacement, outlineEdges, horizontalDisplacement, distanceToPoint } from './placement.mjs';

// Marinka outline v5: one-time OpenCV recognition, one manual XR alignment,
// then WebXR 6DoF tracking with a fixed world-space model. The recognition
// homography is NOT a 3D pose and cannot be carried automatically across
// separate getUserMedia -> WebXR camera sessions.
const $ = (id) => document.getElementById(id);
const ui = {
  api: $('api'), video: $('camera'), cvCanvas: $('detection-canvas'),
  previewLabel: $('preview-label'), cvStatus: $('cv-status'), counter: $('request-count'),
  viewName: $('view-name'), startCamera: $('start-camera'), scan: $('scan'),
  resetScan: $('reset-scan'), startAR: $('start-ar'), support: $('support'),
  arOverlay: $('ar-overlay'), arState: $('ar-state'), arTip: $('ar-tip'),
  place: $('place'), relock: $('relock'), exit: $('exit-ar'),
  moved: $('moved'), toTarget: $('to-target'), reticle: $('reticle'),
  modelInfo: $('model-info')
};

const DEFAULT_API = 'https://webar-ruins.onrender.com';
const queryApi = new URLSearchParams(location.search).get('api');
ui.api.value = queryApi ?? localStorage.getItem('webar-cv-api') ?? DEFAULT_API;

const MAX_SCAN_ATTEMPTS = 3;
const RETRY_PAUSE_MS = 1250;
const CAPTURE_WIDTH = 960;
const specs = {
 distance:['Расстояние до стыка, м',0.4,150,0.1,30],
 length:['Длина влево, м',1,150,0.5,25],
 heightWall:['Высота стены, м',1,40,0.1,18],
 thickness:['Толщина, м',0.1,12,0.1,3],
 offset:['Сдвиг вправо (+), м',-60,60,0.1,0],
 depth:['Сдвиг дальше (+), м',-60,60,0.1,0],
 height:['Сдвиг вверх (+), м',-40,40,0.1,0],
 yawDeg:['Поворот, °',-180,180,1,0]
};
const settings={}, formControls={}, arControls={};
const storeKey='webar-marinka-outline-v5';
let stored={};try{stored=JSON.parse(localStorage.getItem(storeKey)||'{}')||{};}catch(_){}
for(const [key,[label,min,max,step,def]] of Object.entries(specs)){
 const v=stored[key];settings[key]=typeof v==='number'&&Number.isFinite(v)?Math.max(min,Math.min(max,v)):def;
 for(const [container,controls] of [[$('form-fields'),formControls],[$('ar-fields'),arControls]]){
  const wrap=document.createElement('label'),input=document.createElement('input');
  wrap.append(document.createTextNode(label));input.type=controls===arControls?'range':'number';input.inputMode='decimal';input.min=min;input.max=max;input.step=step;input.value=settings[key];
  if(controls===arControls){const out=document.createElement('output');out.id='value-'+key;out.textContent=settings[key];wrap.append(out);}
  wrap.append(input);container.append(wrap);controls[key]=input;
  input.addEventListener(controls===arControls?'input':'change',()=>setSetting(key,input.value));
 }
}
let mode='cv', sessionStarting=false, cameraGeneration=0;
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
let lastCapture = null;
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

function setMessage(element, message, level = '') {
  element.textContent = message;
  element.classList.toggle('ok', level === 'ok');
  element.classList.toggle('no', level === 'error');
}
function setARStatus(message) { ui.arState.textContent = message; }
function allowAR() { ui.startAR.disabled = (mode==='cv'&&!recognition) || !xrAvailable || !!activeSession || sessionStarting; }
function setMode(next){
 if(activeSession||sessionStarting)return;
 closeCamera(); recognition=null;mode=next;
 $('mode-cv').setAttribute('aria-pressed',String(mode==='cv'));
 $('mode-manual').setAttribute('aria-pressed',String(mode==='manual'));
 $('recognition-panel').hidden=mode==='manual';
 $('mode-note').textContent=mode==='cv'?'Распознаём башню, затем один раз наводимся на точку стыка в AR.':'Запускаем AR напрямую. Наводимся на произвольную точку и задаём дистанцию. Запросов к OpenCV нет.';
 ui.resetScan.disabled=true;ui.viewName.textContent='—';setMessage(ui.cvStatus,'Сначала включите камеру.');ui.cvCanvas.getContext('2d').clearRect(0,0,ui.cvCanvas.width,ui.cvCanvas.height);allowAR();
}
function saveSettings(){try{localStorage.setItem(storeKey,JSON.stringify(settings));ui.modelInfo.textContent='Параметры сохранены на этом телефоне.';ui.arTip.textContent='Параметры сохранены. При новом запуске закрепите точку заново.';}catch(e){ui.arTip.textContent='Не удалось сохранить параметры.';}}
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

function rebuildOutline(){
 if(model){modelAnchor.remove(model);model.traverse(n=>{if(n.isMesh){n.geometry.dispose();}});model.userData.material.dispose();}
 model=new THREE.Group();const mat=new THREE.MeshBasicMaterial({color:0x53f4db});model.userData.material=mat;
 const radius=Math.max(0.018,Math.min(0.075,settings.heightWall*0.004));
 for(const [a,b] of outlineEdges(settings.length,settings.heightWall,settings.thickness)){
  const p=new THREE.Vector3(...a),q=new THREE.Vector3(...b),v=q.clone().sub(p);
  const mesh=new THREE.Mesh(new THREE.CylinderGeometry(radius,radius,v.length(),6),mat);
  mesh.position.copy(p).add(q).multiplyScalar(0.5);mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),v.normalize());model.add(mesh);
 }
 modelAnchor.add(model);ui.modelInfo.textContent=`Контур стены с верхними зубцами: ${settings.length} × ${settings.heightWall} × ${settings.thickness} м. Без сплошных поверхностей и без упоров.`;
}
function syncControls(){for(const key of Object.keys(specs)){formControls[key].value=settings[key];arControls[key].value=settings[key];$('value-'+key).textContent=settings[key];}}
function setSetting(key,raw){const n=Number(raw);if(raw===''||!Number.isFinite(n)){syncControls();return;}const [,min,max]=specs[key];settings[key]=Math.max(min,Math.min(max,n));syncControls();if(['length','heightWall','thickness'].includes(key))rebuildOutline();if(placed&&lockedPose)placeFromLockedPose();}

function stopSearch() {
  searching = false;
  searchToken += 1;
  activeRequest?.abort();
  activeRequest = null;
  ui.scan.disabled = !stream;
}
function closeCamera() {
  cameraGeneration++;
  stopSearch();
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
  ui.video.pause();
  ui.video.srcObject = null;
  ui.scan.disabled = true;
  ui.previewLabel.textContent = 'Камера остановлена';
}
async function turnOnCamera() {
  if (activeSession || sessionStarting || mode!=='cv') return;
  closeCamera();
  const generation=cameraGeneration;
  recognition = null;
  allowAR();
  ui.resetScan.disabled = true;
  ui.viewName.textContent = '—';
  ui.cvCanvas.getContext('2d').clearRect(0, 0, ui.cvCanvas.width, ui.cvCanvas.height);
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Нужен HTTPS и доступ к камере.');
    const opened = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    if(generation!==cameraGeneration || mode!=='cv'){opened.getTracks().forEach(t=>t.stop());return;}
    stream=opened;ui.video.srcObject = stream;
    await ui.video.play();
    if(generation!==cameraGeneration)return;
    ui.scan.disabled = false;
    ui.resetScan.disabled = false;
    ui.previewLabel.textContent = 'Покажите камере опорное изображение';
    setMessage(ui.cvStatus, 'Камера включена. Нажмите «Найти изображение».');
  } catch (error) {
    if(generation!==cameraGeneration)return;
    console.error(error);
    closeCamera();
    setMessage(ui.cvStatus, `Не удалось открыть камеру: ${error.message || String(error)}`, 'error');
  }
}
function drawPolygon(result) {
  const canvas = ui.cvCanvas;
  const video = ui.video;
  const vw = lastCapture?.width || video.videoWidth || result.frame_width;
  const vh = lastCapture?.height || video.videoHeight || result.frame_height;
  canvas.width = vw;
  canvas.height = vh;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, vw, vh);
  if(lastCapture) context.drawImage(lastCapture,0,0,vw,vh);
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
    lastCapture=canvas;
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Не удалось сохранить кадр')), 'image/jpeg', .86);
  });
}
async function sendOneFrame(token) {
  const blob = await captureJPEG();
  if(!searching||token!==searchToken||mode!=='cv')throw new Error('Поиск отменён');
  const form = new FormData();
  form.append('frame', blob, 'frame.jpg');
  form.append('zone', 'tower');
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
  if (!stream || searching || activeSession || sessionStarting || mode!=='cv') return;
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
        result = await sendOneFrame(token);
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
  modelAnchor.position.set(wallPlacement.x, wallPlacement.y, wallPlacement.z);
  modelAnchor.rotation.set(0, wallPlacement.yaw, 0);

  modelAnchor.visible = true;
}
function lockAnchor() {
  if (!activeSession || (mode==='cv'&&!recognition) || placed) return;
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
function unlockAnchor(message = 'Наведите прицел на точку стыка и закрепите один раз') {
  placed = false;
  lockedPose = null;
  modelAnchor.visible = false;
  ui.place.disabled = false;
  ui.relock.disabled = true;
  ui.reticle.classList.remove('locked');
  ui.reticle.querySelector('small').textContent = 'Правый нижний угол стены';
  ui.moved.textContent = '0.00 м';
  ui.toTarget.textContent = '—';
  setARStatus(message);
  ui.arTip.textContent = 'Наведите прицел на предполагаемый стык у основания башни (или любую точку в ручном режиме) и закрепите.';
}
function onReferenceReset() {
  latestPose=null;latestPoseAt=-Infinity;
  unlockAnchor('ARCore обновил систему координат. Закрепите точку повторно.');
}
function onXRSelect() { if (!activeSession?.domOverlayState && !placed) lockAnchor(); }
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
  setMessage(ui.support, 'AR завершён. Следующая сессия потребует новой пространственной привязки.');
}
async function startAR() {
  if ((mode==='cv'&&!recognition)||!xrAvailable||activeSession||sessionStarting)return;
  sessionStarting=true;ui.startAR.disabled=true;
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
    sessionStarting=false;allowAR();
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
          ui.toTarget.textContent = `${distanceToPoint(latestPose.position, modelAnchor.position).toFixed(2)} м`;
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

$('mode-cv').addEventListener('click',()=>setMode('cv'));
$('mode-manual').addEventListener('click',()=>setMode('manual'));
$('save-settings').addEventListener('click',saveSettings);
$('save-ar-settings').addEventListener('click',saveSettings);
ui.startCamera.addEventListener('click',turnOnCamera);
ui.scan.addEventListener('click',findReference);
ui.resetScan.addEventListener('click',()=>{if(stream)newSearch();else turnOnCamera();});
ui.api.addEventListener('change',()=>{localStorage.setItem('webar-cv-api',ui.api.value.trim());if(stream)newSearch();else{recognition=null;allowAR();}});
ui.startAR.addEventListener('click', startAR);
ui.place.addEventListener('click', lockAnchor);
ui.relock.addEventListener('click', () => unlockAnchor('Выберите точку для перекалибровки'));
ui.exit.addEventListener('click', stopAR);
ui.arOverlay.addEventListener('beforexrselect', (event) => {
  if (event.target.closest('button,input,label,select,summary,details')) event.preventDefault();
});
window.addEventListener('resize', resize);
window.addEventListener('pagehide', () => { closeCamera(); if (activeSession) void stopAR(); });

async function init() {
  syncControls();
  rebuildOutline();setMode('cv');
  if (navigator.xr?.isSessionSupported) {
    try { xrAvailable = await navigator.xr.isSessionSupported('immersive-ar'); }
    catch (error) { console.warn(error); }
  }
  setMessage(ui.support,
    xrAvailable ? 'WebXR AR доступен. Выберите распознавание или ручной режим.' :
      'WebXR immersive-ar недоступен. Откройте страницу на Android в Chrome с ARCore.',
    xrAvailable ? 'ok' : 'error');
  allowAR();

}
init();
