import { KeyboardMouseSource, Vec3 } from 'playcanvas';

import { damp } from '../../core/math';
import type { Global } from '../../types';
import { DISPLACEMENT_SCALE, flipZForOrbit, screenToWorld } from '../shared';
import type { CameraInputFrame, InputDevice, UpdateContext } from '../shared';

const tmpV1 = new Vec3();
const tmpV2 = new Vec3();
const keyMove = new Vec3();
const flyKeyVelocity = new Vec3();
const panMove = new Vec3();
const mouseRotate = new Vec3();
const wheelMove = new Vec3();

type KeyboardInternals = {
    _keyNow: number[];
    _setKey: (code: string, value: number) => void;
    _onKeyDown: (event: KeyboardEvent) => void;
    _onKeyUp: (event: KeyboardEvent) => void;
};

type MoveAction = 'forward' | 'backward' | 'left' | 'right' | 'up' | 'down' | 'jump' | 'shift' | 'ctrl';

const mapKeyToAction = (event: KeyboardEvent): MoveAction | null => {
    switch (event.code) {
        case 'KeyW':
        case 'ArrowUp':
            return 'forward';
        case 'KeyS':
        case 'ArrowDown':
            return 'backward';
        case 'KeyA':
        case 'ArrowLeft':
            return 'left';
        case 'KeyD':
        case 'ArrowRight':
            return 'right';
        case 'KeyE':
            return 'up';
        case 'KeyQ':
            return 'down';
        case 'Space':
            return 'jump';
        case 'ShiftLeft':
        case 'ShiftRight':
            return 'shift';
        case 'ControlLeft':
        case 'ControlRight':
            return 'ctrl';
    }
    switch (event.key.toLowerCase()) {
        case 'w': return 'forward';
        case 's': return 'backward';
        case 'a': return 'left';
        case 'd': return 'right';
        case 'e': return 'up';
        case 'q': return 'down';
    }
    return null;
};

const isEditableTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) {
        return false;
    }
    return (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
    );
};

// Patch PlayCanvas KeyboardMouseSource so pointer-lock gating never blocks
// keyboard input, host inputEnabled is respected, and macOS Meta-key combos never leave keys stuck.
const patchKeyboardSource = (desktopInput: KeyboardInternals, enabled: () => boolean) => {
    desktopInput._onKeyDown = (event: KeyboardEvent) => {
        if (!enabled()) return;
        if (event.key === 'Meta') {
            desktopInput._keyNow.fill(0);
        } else if (!event.metaKey) {
            desktopInput._setKey(event.code, 1);
        }
    };

    desktopInput._onKeyUp = (event: KeyboardEvent) => {
        if (event.key === 'Meta') {
            desktopInput._keyNow.fill(0);
        } else if (!event.metaKey) {
            desktopInput._setKey(event.code, 0);
        }
    };
};

class KeyboardMouseDevice implements InputDevice {
    moveSpeed = 4;

    orbitSpeed = 18;

    wheelSpeed = 0.06;

    mouseRotateSensitivity = 0.5;

    flyMoveAccelerationDamping = 0.992;

    flyMoveDecelerationDamping = 0.993;

    private _source: KeyboardMouseSource = new KeyboardMouseSource();

    private _global: Global | null = null;

    private _canvas: HTMLCanvasElement | null = null;

    /** Direct set of currently held movement actions (immune to pointer-lock gating & missed deltas). */
    private _held = new Set<MoveAction>();

    /** Short impulse queue so quick taps of W/A/S/D still produce visible movement. */
    private _tapPulse = new Vec3();

    private _tapTimer = 0;

    /** Running button-held state per index: [LMB, MMB, RMB]. */
    private _buttons: [number, number, number] = [0, 0, 0];

    private _flyKeyVelocity = new Vec3();

    private _onInputEnabled = (enabled: boolean) => {
        if (!enabled) {
            (this._source as unknown as KeyboardInternals)._keyNow.fill(0);
            this._held.clear();
            this._tapTimer = 0;
        }
    };

    private _onKeyDown = (event: KeyboardEvent) => {
        if (!this._global?.state.inputEnabled || isEditableTarget(event.target) || event.metaKey || event.altKey) {
            return;
        }
        const action = mapKeyToAction(event);
        if (!action) {
            return;
        }
        if (event.code.startsWith('Arrow')) {
            event.preventDefault();
        }
        const wasHeld = this._held.has(action);
        this._held.add(action);

        // Give a crisp 120ms pulse on fresh keydown so even quick taps move visibly
        if (!wasHeld && (action === 'forward' || action === 'backward' || action === 'left' || action === 'right')) {
            this._tapPulse.set(
                action === 'right' ? 1 : (action === 'left' ? -1 : 0),
                0,
                action === 'forward' ? 1 : (action === 'backward' ? -1 : 0)
            );
            this._tapTimer = 0.12;
        }

        if (this._global) {
            this._global.app.renderNextFrame = true;
        }
    };

    private _onKeyUp = (event: KeyboardEvent) => {
        if (event.key === 'Meta') {
            this._held.clear();
            return;
        }
        const action = mapKeyToAction(event);
        if (action) {
            this._held.delete(action);
        }
    };

    private _onBlur = () => {
        this._held.clear();
        this._tapTimer = 0;
        this._tapPulse.set(0, 0, 0);
    };

    private _onCanvasPointerDown = () => {
        this._canvas?.focus({ preventScroll: true });
        window.focus();
    };
    /**
     * Get the underlying source so other code (PointerLockManager) can
     * toggle its private pointer-lock flag, which gates how it consumes
     * mouse-delta events.
     *
     * @returns The PlayCanvas KeyboardMouseSource backing this device.
     */
    get source(): KeyboardMouseSource {
        return this._source;
    }

    attach(canvas: HTMLCanvasElement, global: Global): void {
        this._global = global;
        this._canvas = canvas;
        patchKeyboardSource(this._source as unknown as KeyboardInternals, () => global.state.inputEnabled);
        this._source.attach(canvas);
        global.events.on('inputEnabled:changed', this._onInputEnabled);

        window.addEventListener('keydown', this._onKeyDown, true);
        window.addEventListener('keyup', this._onKeyUp, true);
        window.addEventListener('blur', this._onBlur);
        canvas.addEventListener('pointerdown', this._onCanvasPointerDown);
    }

    detach(): void {
        this._global?.events.off('inputEnabled:changed', this._onInputEnabled);
        this._source.detach();
        window.removeEventListener('keydown', this._onKeyDown, true);
        window.removeEventListener('keyup', this._onKeyUp, true);
        window.removeEventListener('blur', this._onBlur);
        this._canvas?.removeEventListener('pointerdown', this._onCanvasPointerDown);
        this._held.clear();
        this._canvas = null;
        this._global = null;
    }

    update(ctx: UpdateContext, frame: CameraInputFrame): void {
        const { button, mouse, wheel } = this._source.read();
        const { events } = this._global!;

        const n = Math.min(button.length, this._buttons.length);
        for (let i = 0; i < n; i++) {
            this._buttons[i] += button[i];
        }

        // Compute live axis from directly tracked held keys + tap pulse
        const axisX = (this._held.has('right') ? 1 : 0) - (this._held.has('left') ? 1 : 0);
        const axisY = (this._held.has('up') ? 1 : 0) - (this._held.has('down') ? 1 : 0);
        const axisZ = (this._held.has('forward') ? 1 : 0) - (this._held.has('backward') ? 1 : 0);

        const { isFly, isWalk, isFirstPerson, gamingControls, dt, distance, cameraComponent, mode, touchCount } = ctx;
        const pan = this._buttons[2] || +(button[2] === -1) || +(touchCount > 1);

        const hasHeldMove = axisX !== 0 || axisY !== 0 || axisZ !== 0;
        let moveX = axisX;
        let moveY = axisY;
        let moveZ = axisZ;

        if (!hasHeldMove && this._tapTimer > 0) {
            moveX = this._tapPulse.x;
            moveY = this._tapPulse.y;
            moveZ = this._tapPulse.z;
            this._tapTimer = Math.max(0, this._tapTimer - dt);
        } else if (hasHeldMove) {
            this._tapTimer = 0;
        }

        const hasMove = moveX !== 0 || moveY !== 0 || moveZ !== 0;

        // auto-move cancellation and requestFirstPerson events (driven by keyboard axes)
        if (isWalk && (moveX !== 0 || moveZ !== 0)) {
            events.fire('navigateCancel');
        }
        if (isFly && hasMove) {
            events.fire('navigateCancel');
        }
        if (isFly && wheel[0] !== 0) {
            events.fire('navigateCancel');
        }
        if (isFly && (gamingControls || pan) && (mouse[0] !== 0 || mouse[1] !== 0)) {
            events.fire('navigateCancel');
        }
        if (!isFirstPerson && hasMove) {
            events.fire('inputEvent', 'requestFirstPerson');
        }

        const orbitFactor = isFirstPerson ? cameraComponent.fov / 120 : 1;

        const { deltas } = frame;

        // move (WASD + mouse-drag pan + wheel)
        const v = tmpV1.set(0, 0, 0);
        keyMove.set(moveX, isWalk ? 0 : moveY, moveZ);
        if (keyMove.lengthSq() > 0) {
            keyMove.normalize();
        }
        const shiftHeld = this._held.has('shift');
        const ctrlHeld = this._held.has('ctrl');
        const shiftMul = isWalk ? 2 : 4;
        const ctrlMul = isWalk ? 0.5 : 0.25;
        const speed = this.moveSpeed * (shiftHeld ? shiftMul : ctrlHeld ? ctrlMul : 1);
        keyMove.mulScalar(speed);

        if (isFly) {
            flyKeyVelocity.copy(keyMove);
            const damping =
                flyKeyVelocity.lengthSq() > this._flyKeyVelocity.lengthSq()
                    ? this.flyMoveAccelerationDamping
                    : this.flyMoveDecelerationDamping;
            this._flyKeyVelocity.lerp(this._flyKeyVelocity, flyKeyVelocity, damp(damping, dt));
            if (flyKeyVelocity.lengthSq() === 0 && this._flyKeyVelocity.lengthSq() < 1e-4) {
                this._flyKeyVelocity.set(0, 0, 0);
            }
            keyMove.copy(this._flyKeyVelocity);
        } else {
            this._flyKeyVelocity.set(0, 0, 0);
        }

        v.add(tmpV2.copy(keyMove).mulScalar((isFirstPerson ? 1 : 0) * dt));
        if (isWalk) {
            // Pass jump signal as raw Y; WalkController uses move[1] > 0 as a boolean trigger.
            v.y = this._held.has('jump') ? 1 : 0;
        }
        screenToWorld(cameraComponent, mouse[0], mouse[1], distance, panMove);
        v.add(panMove.mulScalar(pan));
        wheelMove.set(0, 0, -wheel[0]);
        v.add(wheelMove.mulScalar(this.wheelSpeed * DISPLACEMENT_SCALE));
        deltas.move.append([v.x, v.y, flipZForOrbit(mode, v.z)]);

        // rotate (mouse-drag, masked when in pan mode)
        v.set(0, 0, 0);
        mouseRotate.set(mouse[0], mouse[1], 0);
        v.add(
            mouseRotate.mulScalar(
                (1 - pan) * this.orbitSpeed * orbitFactor * this.mouseRotateSensitivity * DISPLACEMENT_SCALE
            )
        );
        deltas.rotate.append([v.x, v.y, v.z]);
    }
}

export { KeyboardMouseDevice };
