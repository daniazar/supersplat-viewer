import { Vec3 } from 'playcanvas';

import type { ScenePicker } from '../picker';
import type { Global } from '../types';

type MeasurementUnit = 'metric' | 'imperial';

type MeasurementSegment = {
    id: string;
    start: [number, number, number];
    end: [number, number, number];
    distanceMeters: number;
};

type MeasurementUpdateCallback = (payload: {
    active: boolean;
    unit: MeasurementUnit;
    pendingStart: [number, number, number] | null;
    segments: MeasurementSegment[];
}) => void;

const SVG_NS = 'http://www.w3.org/2000/svg';
const METERS_TO_FEET = 3.2808399;
const CLICK_DRAG_THRESHOLD_PX = 6;

const tmpVec = new Vec3();
const tmpScreenA = new Vec3();
const tmpScreenB = new Vec3();
const tmpMid = new Vec3();

const formatDistance = (meters: number, unit: MeasurementUnit): string => {
    if (unit === 'imperial') {
        const feet = meters * METERS_TO_FEET;
        return `${feet.toFixed(2)} ft`;
    }
    return `${meters.toFixed(2)} m`;
};

const toTuple = (v: Vec3): [number, number, number] => [v.x, v.y, v.z];

class MeasurementTool {
    private _global: Global;

    private _picker: ScenePicker;

    private _onChange: MeasurementUpdateCallback;

    private _active = false;

    private _unit: MeasurementUnit = 'metric';

    private _pendingStart: Vec3 | null = null;

    private _segments: MeasurementSegment[] = [];

    private _svg: SVGSVGElement;

    private _pointerDownPos: { x: number; y: number } | null = null;

    constructor(global: Global, picker: ScenePicker, onChange: MeasurementUpdateCallback) {
        this._global = global;
        this._picker = picker;
        this._onChange = onChange;

        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('id', 'realtor-measurement-overlay');
        svg.style.position = 'fixed';
        svg.style.inset = '0';
        svg.style.width = '100%';
        svg.style.height = '100%';
        svg.style.pointerEvents = 'none';
        svg.style.zIndex = '25';
        document.body.appendChild(svg);
        this._svg = svg;

        const canvas = global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.addEventListener('pointerdown', this._onPointerDown, { capture: true });
        canvas.addEventListener('pointerup', this._onPointerUp, { capture: true });
        global.app.on('prerender', this._renderOverlay);
    }

    get active(): boolean {
        return this._active;
    }

    start(unit?: MeasurementUnit) {
        if (unit === 'metric' || unit === 'imperial') {
            this._unit = unit;
        }
        this._active = true;
        this._pendingStart = null;
        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.style.cursor = 'crosshair';
        this._emit();
        this._renderOverlay();
    }

    stop() {
        this._active = false;
        this._pendingStart = null;
        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.style.cursor = '';
        this._emit();
        this._renderOverlay();
    }

    clear() {
        this._pendingStart = null;
        this._segments = [];
        this._emit();
        this._renderOverlay();
    }

    setUnit(unit: MeasurementUnit) {
        this._unit = unit;
        this._emit();
        this._renderOverlay();
    }

    private _emit() {
        this._onChange({
            active: this._active,
            unit: this._unit,
            pendingStart: this._pendingStart ? toTuple(this._pendingStart) : null,
            segments: this._segments
        });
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
        const picked = await this._picker.pick(nx, ny);
        if (!picked || !this._active) {
            return;
        }

        if (!this._pendingStart) {
            this._pendingStart = picked.clone();
        } else {
            const dist = this._pendingStart.distance(picked);
            this._segments.push({
                id: `m-${Date.now()}-${this._segments.length}`,
                start: toTuple(this._pendingStart),
                end: toTuple(picked),
                distanceMeters: dist
            });
            this._pendingStart = null;
        }

        this._emit();
        this._renderOverlay();
    };

    private _projectPoint(point: Vec3, out: Vec3): boolean {
        const cam = this._global.camera.camera;
        if (!cam) {
            return false;
        }
        cam.viewMatrix.transformPoint(point, tmpVec);
        if (tmpVec.z >= 0) {
            return false;
        }
        cam.worldToScreen(point, out);
        return Number.isFinite(out.x) && Number.isFinite(out.y);
    }

    private _renderOverlay = () => {
        const svg = this._svg;
        while (svg.firstChild) {
            svg.removeChild(svg.firstChild);
        }

        if (!this._pendingStart && this._segments.length === 0) {
            return;
        }

        const addDot = (x: number, y: number, color: string) => {
            const circle = document.createElementNS(SVG_NS, 'circle');
            circle.setAttribute('cx', String(x));
            circle.setAttribute('cy', String(y));
            circle.setAttribute('r', '5');
            circle.setAttribute('fill', color);
            circle.setAttribute('stroke', '#ffffff');
            circle.setAttribute('stroke-width', '2');
            svg.appendChild(circle);
        };

        if (this._pendingStart && this._projectPoint(this._pendingStart, tmpScreenA)) {
            addDot(tmpScreenA.x, tmpScreenA.y, '#f97316');
        }

        const a = new Vec3();
        const b = new Vec3();

        for (const seg of this._segments) {
            a.set(seg.start[0], seg.start[1], seg.start[2]);
            b.set(seg.end[0], seg.end[1], seg.end[2]);

            const visA = this._projectPoint(a, tmpScreenA);
            const visB = this._projectPoint(b, tmpScreenB);
            if (!visA || !visB) {
                continue;
            }

            const line = document.createElementNS(SVG_NS, 'line');
            line.setAttribute('x1', String(tmpScreenA.x));
            line.setAttribute('y1', String(tmpScreenA.y));
            line.setAttribute('x2', String(tmpScreenB.x));
            line.setAttribute('y2', String(tmpScreenB.y));
            line.setAttribute('stroke', '#f97316');
            line.setAttribute('stroke-width', '2.5');
            line.setAttribute('stroke-dasharray', '6 4');
            svg.appendChild(line);

            addDot(tmpScreenA.x, tmpScreenA.y, '#f97316');
            addDot(tmpScreenB.x, tmpScreenB.y, '#f97316');

            tmpMid.lerp(a, b, 0.5);
            const midX = (tmpScreenA.x + tmpScreenB.x) * 0.5;
            const midY = (tmpScreenA.y + tmpScreenB.y) * 0.5;
            const label = formatDistance(seg.distanceMeters, this._unit);

            const pillWidth = Math.max(62, label.length * 8 + 16);
            const rect = document.createElementNS(SVG_NS, 'rect');
            rect.setAttribute('x', String(midX - pillWidth * 0.5));
            rect.setAttribute('y', String(midY - 12));
            rect.setAttribute('width', String(pillWidth));
            rect.setAttribute('height', '24');
            rect.setAttribute('rx', '12');
            rect.setAttribute('fill', 'rgba(15, 23, 42, 0.88)');
            rect.setAttribute('stroke', '#f97316');
            rect.setAttribute('stroke-width', '1.5');
            svg.appendChild(rect);

            const text = document.createElementNS(SVG_NS, 'text');
            text.setAttribute('x', String(midX));
            text.setAttribute('y', String(midY + 4));
            text.setAttribute('text-anchor', 'middle');
            text.setAttribute('fill', '#ffffff');
            text.setAttribute('font-size', '12');
            text.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
            text.setAttribute('font-weight', '600');
            text.textContent = label;
            svg.appendChild(text);
        }
    };
}

export { MeasurementTool };
export type { MeasurementSegment, MeasurementUnit };
