import { Vec3 } from 'playcanvas';

import type { CameraManager } from '../camera-manager';
import type { ScenePicker } from '../picker';
import type { Global } from '../types';

type HotspotPickResult = {
    position: [number, number, number];
    normal: [number, number, number];
    camera: {
        position: [number, number, number];
        target: [number, number, number];
        fov: number;
    };
};

const CLICK_DRAG_THRESHOLD_PX = 6;
const focusTarget = new Vec3();

class HotspotPicker {
    private _global: Global;

    private _picker: ScenePicker;

    private _cameraManager: CameraManager;

    private _onPicked: (result: HotspotPickResult) => void;

    private _active = false;

    private _pointerDownPos: { x: number; y: number } | null = null;

    constructor(
        global: Global,
        picker: ScenePicker,
        cameraManager: CameraManager,
        onPicked: (result: HotspotPickResult) => void
    ) {
        this._global = global;
        this._picker = picker;
        this._cameraManager = cameraManager;
        this._onPicked = onPicked;

        const canvas = global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.addEventListener('pointerdown', this._onPointerDown, { capture: true });
        canvas.addEventListener('pointerup', this._onPointerUp, { capture: true });
    }

    get active(): boolean {
        return this._active;
    }

    start() {
        this._active = true;
        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.style.cursor = 'copy';
    }

    stop() {
        this._active = false;
        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.style.cursor = '';
    }

    private _onPointerDown = (event: PointerEvent) => {
        if (!this._active || event.button !== 0) {
            return;
        }
        this._pointerDownPos = { x: event.clientX, y: event.clientY };
    };

    private _onPointerUp = async (event: PointerEvent) => {
        if (!this._active || event.button !== 0 || !this._pointerDownPos) {
            return;
        }

        const dx = event.clientX - this._pointerDownPos.x;
        const dy = event.clientY - this._pointerDownPos.y;
        this._pointerDownPos = null;

        if (dx * dx + dy * dy > CLICK_DRAG_THRESHOLD_PX * CLICK_DRAG_THRESHOLD_PX) {
            return;
        }
        event.stopImmediatePropagation();

        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            return;
        }

        const nx = (event.clientX - rect.left) / rect.width;
        const ny = (event.clientY - rect.top) / rect.height;
        const surface = await this._picker.pickSurface(nx, ny);
        if (!surface || !this._active) {
            return;
        }

        const cam = this._cameraManager.camera;
        cam.calcFocusPoint(focusTarget);

        this._onPicked({
            position: [surface.position.x, surface.position.y, surface.position.z],
            normal: [surface.normal.x, surface.normal.y, surface.normal.z],
            camera: {
                position: [cam.position.x, cam.position.y, cam.position.z],
                target: [focusTarget.x, focusTarget.y, focusTarget.z],
                fov: cam.fov
            }
        });
    };
}

export { HotspotPicker };
export type { HotspotPickResult };
