import { Vec3 } from 'playcanvas';

import { FurnitureBoxTool } from './realtor/furniture-box';
import type { FurnitureBoxSpec } from './realtor/furniture-box';
import { HotspotPicker } from './realtor/hotspot-picker';
import { MeasurementTool } from './realtor/measurement-tool';
import type { MeasurementUnit } from './realtor/measurement-tool';
import type { Annotation, ExperienceSettings } from './settings';
import type { CameraMode } from './types';
import type { Viewer } from './viewer';

type Vector3Array = [number, number, number];

type ViewerCommand =
    | { type: 'SET_CAMERA'; position: Vector3Array; target: Vector3Array; fov?: number; mode?: CameraMode }
    | { type: 'SET_CAMERA_MODE'; mode: CameraMode }
    | { type: 'SET_PERFORMANCE_MODE'; enabled: boolean }
    | { type: 'PLAY_ANIM'; trackName?: string }
    | { type: 'PAUSE_ANIM' }
    | { type: 'RESET_CAMERA' }
    | { type: 'FRAME_SCENE' }
    | { type: 'UPDATE_SETTINGS'; settings: Partial<ExperienceSettings> }
    | { type: 'SET_ANNOTATIONS'; annotations: Annotation[] }
    | { type: 'ACTIVATE_ANNOTATION'; index: number }
    | { type: 'SET_TIME_OF_DAY'; value: number }
    | { type: 'MOVE_CAMERA'; vector: { x: number; y?: number; z: number }; deltaSeconds: number }
    | { type: 'ROTATE_CAMERA'; yawDelta: number; pitchDelta: number }
    | { type: 'SET_FOV'; fov: number }
    | { type: 'TAP_TELEPORT'; screen: { x: number; y: number } }
    | { type: 'BEGIN_MEASUREMENT'; unit?: MeasurementUnit }
    | { type: 'END_MEASUREMENT' }
    | { type: 'CLEAR_MEASUREMENTS' }
    | { type: 'SET_MEASUREMENT_UNIT'; unit: MeasurementUnit }
    | { type: 'BEGIN_HOTSPOT_PICK' }
    | { type: 'END_HOTSPOT_PICK' }
    | { type: 'GET_SCENE_INFO' }
    | { type: 'CAPTURE_SNAPSHOT'; format?: 'image/png' | 'image/jpeg'; quality?: number }
    | { type: 'RECORD_REEL'; durationSeconds?: number }
    | { type: 'BEGIN_FURNITURE_PLACE'; spec?: Partial<FurnitureBoxSpec> }
    | { type: 'END_FURNITURE_PLACE' }
    | { type: 'ROTATE_FURNITURE'; deltaDeg?: number }
    | { type: 'CLEAR_FURNITURE' }
    | { type: 'START_XR'; mode: 'vr' | 'ar' }
    | { type: 'END_XR' }
    | { type: 'SET_VIEWPOINT_LOCK'; enabled: boolean };

const focusTarget = new Vec3();

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const isValidVec3 = (v: unknown): v is Vector3Array => (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every(n => typeof n === 'number' && Number.isFinite(n))
);

const createPoster = (parentOrigin?: string) => (message: Record<string, unknown>) => {
    window.parent?.postMessage(message, parentOrigin || '*');
};

const emitSceneInfo = (viewer: Viewer, postToParent: (msg: Record<string, unknown>) => void) => {
    const { global, sceneBound } = viewer;
    const { state, settings, renderer } = global;
    const min = sceneBound.getMin();
    const max = sceneBound.getMax();
    postToParent({
        type: 'SCENE_INFO',
        walkAllowed: state.walkAllowed,
        hasCollision: state.hasCollision,
        hasAnimation: state.hasAnimation,
        cameraMode: state.cameraMode,
        viewpointLocked: viewer.cameraManager?.isViewpointLocked() ?? false,
        renderer,
        annotationsCount: settings.annotations.length,
        hasVR: state.hasVR,
        hasAR: state.hasAR,
        canStartVR: state.canStartVR,
        canStartAR: state.canStartAR,
        xrMode: state.xrMode,
        bounds: {
            min: [min.x, min.y, min.z],
            max: [max.x, max.y, max.z],
            center: [sceneBound.center.x, sceneBound.center.y, sceneBound.center.z]
        }
    });
};

const initPostMessageBridge = (viewer: Viewer) => {
    const { global } = viewer;
    const { app, camera, config, state, events, settings } = global;
    const postToParent = createPoster(config.parentOrigin);

    const measurementTool = new MeasurementTool(global, viewer.picker, (payload) => {
        postToParent({
            type: 'MEASUREMENT_UPDATE',
            ...payload
        });
    });

    const hotspotPicker = new HotspotPicker(global, viewer.picker, viewer.cameraManager, (result) => {
        postToParent({
            type: 'HOTSPOT_PICKED',
            ...result
        });
    });

    const furnitureTool = new FurnitureBoxTool(global, viewer.picker, (payload) => {
        postToParent({
            type: 'FURNITURE_UPDATE',
            ...payload
        });
    });

    const emitCameraUpdate = () => {
        const cam = viewer.cameraManager.camera;
        cam.calcFocusPoint(focusTarget);
        postToParent({
            type: 'CAMERA_UPDATE',
            position: [cam.position.x, cam.position.y, cam.position.z],
            target: [focusTarget.x, focusTarget.y, focusTarget.z],
            yaw: cam.angles.y,
            pitch: cam.angles.x,
            fov: cam.fov,
            mode: state.cameraMode
        });
    };

    const handleMessage = (event: MessageEvent<ViewerCommand>) => {
        if (config.parentOrigin && event.origin !== config.parentOrigin) {
            return;
        }

        const command = event.data;
        if (!command || typeof command !== 'object' || !('type' in command)) {
            return;
        }

        switch (command.type) {
            case 'SET_CAMERA': {
                if (!viewer.cameraManager || !isValidVec3(command.position) || !isValidVec3(command.target)) {
                    return;
                }
                focusTarget.set(command.target[0], command.target[1], command.target[2]);
                viewer.cameraManager.camera.look(
                    new Vec3(command.position[0], command.position[1], command.position[2]),
                    focusTarget
                );
                if (typeof command.fov === 'number' && Number.isFinite(command.fov)) {
                    viewer.cameraManager.camera.fov = clamp(command.fov, 20, 120);
                }

                const requestedMode = command.mode ?? (state.walkAllowed ? 'walk' : 'fly');
                const safeMode: CameraMode = requestedMode === 'walk' && !state.walkAllowed ? 'fly' : requestedMode;
                if (state.cameraMode !== safeMode) {
                    state.cameraMode = safeMode;
                }
                viewer.cameraManager.snap();
                emitCameraUpdate();
                break;
            }
            case 'SET_CAMERA_MODE': {
                if (!viewer.cameraManager) {
                    return;
                }
                if (command.mode === 'walk' && !state.walkAllowed) {
                    return;
                }
                if (command.mode === 'anim' && !state.hasAnimation) {
                    return;
                }
                state.cameraMode = command.mode;
                app.renderNextFrame = true;
                emitCameraUpdate();
                break;
            }
            case 'MOVE_CAMERA': {
                if (!viewer.cameraManager || !viewer.inputController) {
                    return;
                }
                if (state.cameraMode !== 'walk' && state.cameraMode !== 'fly') {
                    state.cameraMode = state.walkAllowed ? 'walk' : 'fly';
                }
                events.fire('navigateCancel');
                const dt = clamp(command.deltaSeconds || 0.016, 0.001, 0.25);
                const speed = 4 * dt;
                const vx = (command.vector?.x ?? 0) * speed;
                const vy = state.cameraMode === 'walk' ?
                    ((command.vector?.y ?? 0) > 0 ? 1 : 0) :
                    (command.vector?.y ?? 0) * speed;
                const vz = (command.vector?.z ?? 0) * speed;
                viewer.inputController.frame.deltas.move.append([vx, vy, vz]);
                app.renderNextFrame = true;
                break;
            }
            case 'ROTATE_CAMERA': {
                if (!viewer.cameraManager) {
                    return;
                }
                viewer.cameraManager.camera.angles.y += command.yawDelta || 0;
                viewer.cameraManager.camera.angles.x = clamp(
                    viewer.cameraManager.camera.angles.x + (command.pitchDelta || 0),
                    -85,
                    85
                );
                viewer.cameraManager.snap();
                emitCameraUpdate();
                break;
            }
            case 'SET_FOV': {
                if (!viewer.cameraManager || typeof command.fov !== 'number' || !Number.isFinite(command.fov)) {
                    return;
                }
                const fov = clamp(command.fov, 30, 110);
                viewer.cameraManager.camera.fov = fov;
                const activeController = viewer.cameraManager.getController(state.cameraMode) as { fov?: number } | null;
                if (activeController && 'fov' in activeController) {
                    activeController.fov = fov;
                }
                if (camera.camera) {
                    camera.camera.fov = fov;
                }
                app.renderNextFrame = true;
                emitCameraUpdate();
                break;
            }
            case 'TAP_TELEPORT': {
                if (!viewer.cameraManager || !viewer.picker) {
                    return;
                }
                const nx = clamp(command.screen?.x ?? 0.5, 0, 1);
                const ny = clamp(command.screen?.y ?? 0.5, 0, 1);
                viewer.picker.pickSurface(nx, ny).then((surface) => {
                    if (!surface) {
                        return;
                    }
                    if (state.cameraMode !== 'walk' && state.cameraMode !== 'fly') {
                        state.cameraMode = state.walkAllowed ? 'walk' : 'fly';
                    }
                    events.fire('navigateTo', surface.position, surface.normal, 1);
                    app.renderNextFrame = true;
                });
                break;
            }
            case 'SET_PERFORMANCE_MODE':
                state.performanceMode = !!command.enabled;
                app.renderNextFrame = true;
                break;
            case 'PLAY_ANIM':
                if (state.hasAnimation) {
                    state.cameraMode = 'anim';
                    state.animationPaused = false;
                    app.renderNextFrame = true;
                }
                break;
            case 'PAUSE_ANIM':
                if (state.hasAnimation) {
                    state.animationPaused = true;
                    app.renderNextFrame = true;
                }
                break;
            case 'RESET_CAMERA':
                events.fire('inputEvent', 'reset');
                app.renderNextFrame = true;
                break;
            case 'FRAME_SCENE':
                events.fire('inputEvent', 'frame');
                app.renderNextFrame = true;
                break;
            case 'UPDATE_SETTINGS': {
                if (!command.settings || typeof command.settings !== 'object') {
                    return;
                }
                if (command.settings.tonemapping) {
                    settings.tonemapping = command.settings.tonemapping;
                }
                if (typeof command.settings.highPrecisionRendering === 'boolean') {
                    settings.highPrecisionRendering = command.settings.highPrecisionRendering;
                }
                if (command.settings.background) {
                    settings.background = { ...settings.background, ...command.settings.background };
                }
                if (command.settings.postEffectSettings) {
                    settings.postEffectSettings = {
                        ...settings.postEffectSettings,
                        ...command.settings.postEffectSettings
                    };
                }
                if (Array.isArray(command.settings.annotations)) {
                    settings.annotations = command.settings.annotations;
                }
                viewer.configureCamera(settings);
                app.renderNextFrame = true;
                break;
            }
            case 'SET_ANNOTATIONS': {
                if (Array.isArray(command.annotations)) {
                    settings.annotations = command.annotations;
                    app.renderNextFrame = true;
                }
                break;
            }
            case 'ACTIVATE_ANNOTATION': {
                if (typeof command.index === 'number' && settings.annotations[command.index]) {
                    viewer.selectAnnotation(command.index);
                    app.renderNextFrame = true;
                }
                break;
            }
            case 'BEGIN_MEASUREMENT':
                hotspotPicker.stop();
                furnitureTool.stop();
                measurementTool.start(command.unit);
                break;
            case 'END_MEASUREMENT':
                measurementTool.stop();
                break;
            case 'CLEAR_MEASUREMENTS':
                measurementTool.clear();
                break;
            case 'SET_MEASUREMENT_UNIT':
                measurementTool.setUnit(command.unit);
                break;
            case 'BEGIN_HOTSPOT_PICK':
                measurementTool.stop();
                furnitureTool.stop();
                hotspotPicker.start();
                break;
            case 'END_HOTSPOT_PICK':
                hotspotPicker.stop();
                break;
            case 'BEGIN_FURNITURE_PLACE':
                measurementTool.stop();
                hotspotPicker.stop();
                furnitureTool.start(command.spec);
                break;
            case 'END_FURNITURE_PLACE':
                furnitureTool.stop();
                break;
            case 'ROTATE_FURNITURE':
                furnitureTool.rotateLast(command.deltaDeg ?? 45);
                break;
            case 'CLEAR_FURNITURE':
                furnitureTool.clear();
                break;
            case 'GET_SCENE_INFO':
                emitSceneInfo(viewer, postToParent);
                break;
            case 'CAPTURE_SNAPSHOT': {
                const mime = command.format === 'image/jpeg' ? 'image/jpeg' : 'image/png';
                const quality = typeof command.quality === 'number' ? clamp(command.quality, 0.5, 1) : 0.96;
                const canvas = app.graphicsDevice?.canvas as HTMLCanvasElement | undefined;
                if (!canvas) {
                    return;
                }
                app.once('frameend', () => {
                    try {
                        const dataUrl = canvas.toDataURL(mime, quality);
                        postToParent({
                            type: 'SNAPSHOT_READY',
                            dataUrl,
                            width: canvas.width,
                            height: canvas.height
                        });
                    } catch {
                        // Ignore cross-origin tainted canvas errors if any
                    }
                });
                app.renderNextFrame = true;
                break;
            }
            case 'RECORD_REEL': {
                const durationSec = clamp(command.durationSeconds ?? 6, 2, 20);
                const canvas = app.graphicsDevice?.canvas as HTMLCanvasElement | undefined;
                if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
                    postToParent({ type: 'REEL_ERROR', error: 'Canvas video recording is not supported in this browser.' });
                    return;
                }
                const prevMode = state.cameraMode;
                const prevPaused = state.animationPaused;
                const useAnim = state.hasAnimation;
                if (useAnim) {
                    state.cameraMode = 'anim';
                    state.animationPaused = false;
                }
                const stream = canvas.captureStream(30);
                const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ?
                    'video/webm;codecs=vp9' :
                    'video/webm';
                const chunks: Blob[] = [];
                const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
                recorder.ondataavailable = (e) => {
                    if (e.data.size > 0) chunks.push(e.data);
                };
                const startMs = performance.now();
                let orbitTimer: number | null = null;
                const stepLoop = () => {
                    const elapsed = (performance.now() - startMs) / 1000;
                    postToParent({
                        type: 'REEL_PROGRESS',
                        progress: Math.min(99, Math.round((elapsed / durationSec) * 100))
                    });
                    if (!useAnim && viewer.cameraManager) {
                        viewer.cameraManager.camera.angles.y += 1.2;
                        viewer.cameraManager.snap();
                    }
                    app.renderNextFrame = true;
                };
                orbitTimer = window.setInterval(stepLoop, 50);

                recorder.onstop = () => {
                    if (orbitTimer !== null) clearInterval(orbitTimer);
                    state.cameraMode = prevMode;
                    state.animationPaused = prevPaused;
                    const blob = new Blob(chunks, { type: mimeType });
                    void blob.arrayBuffer().then((buffer) => {
                        window.parent?.postMessage(
                            {
                                type: 'REEL_READY',
                                buffer,
                                mimeType,
                                durationSeconds: durationSec
                            },
                            config.parentOrigin || '*',
                            [buffer]
                        );
                    });
                };

                recorder.start(250);
                window.setTimeout(() => {
                    if (recorder.state === 'recording') {
                        recorder.stop();
                    }
                }, durationSec * 1000);
                break;
            }
            case 'START_XR': {
                const mode = command.mode === 'ar' ? 'ar' : 'vr';
                void viewer.startXR(mode).then(() => {
                    postToParent({
                        type: 'XR_STATUS',
                        xrMode: state.xrMode,
                        hasVR: state.hasVR,
                        hasAR: state.hasAR,
                        canStartVR: state.canStartVR,
                        canStartAR: state.canStartAR
                    });
                }).catch((err: unknown) => {
                    postToParent({
                        type: 'XR_STATUS',
                        xrMode: state.xrMode,
                        hasVR: state.hasVR,
                        hasAR: state.hasAR,
                        canStartVR: state.canStartVR,
                        canStartAR: state.canStartAR,
                        error: err instanceof Error ? err.message : String(err)
                    });
                });
                break;
            }
            case 'END_XR': {
                void viewer.endXR().catch(() => {});
                break;
            }
            case 'SET_VIEWPOINT_LOCK': {
                if (!viewer.cameraManager) {
                    return;
                }
                viewer.cameraManager.setViewpointLock(Boolean(command.enabled));
                emitSceneInfo(viewer, postToParent);
                emitCameraUpdate();
                break;
            }
            case 'SET_TIME_OF_DAY':
                events.fire('splattour:command', command);
                app.renderNextFrame = true;
                break;
        }
    };

    window.addEventListener('message', handleMessage);

    // Emit CAMERA_UPDATE only when pose/mode actually changes, throttled to ~10 Hz.
    let lastEmitTime = 0;
    const lastPos = new Vec3(NaN, NaN, NaN);
    const lastAngles = new Vec3(NaN, NaN, NaN);
    let lastFov = NaN;
    let lastMode: CameraMode | '' = '';

    app.on('update', () => {
        const now = performance.now();
        if (now - lastEmitTime < 100) {
            return;
        }
        const cam = viewer.cameraManager.camera;
        const moved =
            Math.abs(cam.position.x - lastPos.x) > 1e-4 ||
            Math.abs(cam.position.y - lastPos.y) > 1e-4 ||
            Math.abs(cam.position.z - lastPos.z) > 1e-4 ||
            Math.abs(cam.angles.x - lastAngles.x) > 1e-3 ||
            Math.abs(cam.angles.y - lastAngles.y) > 1e-3 ||
            Math.abs(cam.fov - lastFov) > 1e-3 ||
            state.cameraMode !== lastMode;

        if (!moved) {
            return;
        }

        lastEmitTime = now;
        lastPos.copy(cam.position);
        lastAngles.copy(cam.angles);
        lastFov = cam.fov;
        lastMode = state.cameraMode;
        emitCameraUpdate();
    });

    const onXrChanged = () => {
        postToParent({
            type: 'XR_STATUS',
            xrMode: state.xrMode,
            hasVR: state.hasVR,
            hasAR: state.hasAR,
            canStartVR: state.canStartVR,
            canStartAR: state.canStartAR
        });
    };
    events.on('xrMode:changed', onXrChanged);
    events.on('hasVR:changed', onXrChanged);
    events.on('hasAR:changed', onXrChanged);
    events.on('canStartVR:changed', onXrChanged);
    events.on('canStartAR:changed', onXrChanged);

    events.on('firstFrame', () => {
        emitSceneInfo(viewer, postToParent);
        emitCameraUpdate();
    });
};

const emitViewerProgress = (value: number) => {
    window.parent?.postMessage({ type: 'PROGRESS', value }, '*');
};

const emitViewerFirstFrame = () => {
    window.parent?.postMessage({ type: 'FIRST_FRAME' }, '*');
};

export { emitViewerFirstFrame, emitViewerProgress, initPostMessageBridge };
export type { ViewerCommand };
