import { Vec3 } from 'playcanvas';

import type { ScenePicker } from '../picker';
import type { Global } from '../types';

export type FurnitureBoxSpec = {
    label: string;
    widthMeters: number;
    depthMeters: number;
    heightMeters: number;
    color?: string;
};

type PlacedFurniture = {
    id: string;
    label: string;
    center: Vec3; // center on floor (y = floor elevation)
    width: number;
    depth: number;
    height: number;
    yawDeg: number;
    color: string;
};

type FurnitureUpdateCallback = (payload: {
    active: boolean;
    count: number;
    presetLabel: string;
}) => void;

const SVG_NS = 'http://www.w3.org/2000/svg';
const CLICK_DRAG_THRESHOLD_PX = 6;

const EDGES: Array<[number, number]> = [
    [0, 1], [1, 2], [2, 3], [3, 0], // bottom rectangle (floor footprint)
    [4, 5], [5, 6], [6, 7], [7, 4], // top rectangle
    [0, 4], [1, 5], [2, 6], [3, 7] // vertical pillars
];

class FurnitureBoxTool {
    private _global: Global;

    private _picker: ScenePicker;

    private _onChange: FurnitureUpdateCallback;

    private _active = false;

    private _preset: FurnitureBoxSpec = {
        label: 'King Bed',
        widthMeters: 1.93,
        depthMeters: 2.03,
        heightMeters: 0.65,
        color: '#34d399'
    };

    private _items: PlacedFurniture[] = [];

    private _svg: SVGSVGElement;

    private _pointerDownPos: { x: number; y: number } | null = null;

    constructor(global: Global, picker: ScenePicker, onChange: FurnitureUpdateCallback) {
        this._global = global;
        this._picker = picker;
        this._onChange = onChange;

        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('id', 'realtor-furniture-overlay');
        svg.style.position = 'fixed';
        svg.style.inset = '0';
        svg.style.width = '100%';
        svg.style.height = '100%';
        svg.style.pointerEvents = 'none';
        svg.style.zIndex = '24';
        document.body.appendChild(svg);
        this._svg = svg;

        const canvas = global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.addEventListener('pointerdown', this._onPointerDown, { capture: true });
        canvas.addEventListener('pointerup', this._onPointerUp, { capture: true });
        global.app.on('prerender', this._renderOverlay);
    }

    start(spec?: Partial<FurnitureBoxSpec>) {
        if (spec) {
            this._preset = {
                label: spec.label || this._preset.label,
                widthMeters: Math.max(0.2, Math.min(8, Number(spec.widthMeters) || this._preset.widthMeters)),
                depthMeters: Math.max(0.2, Math.min(8, Number(spec.depthMeters) || this._preset.depthMeters)),
                heightMeters: Math.max(0.15, Math.min(4, Number(spec.heightMeters) || this._preset.heightMeters)),
                color: spec.color || '#34d399'
            };
        }
        this._active = true;
        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.style.cursor = 'copy';
        this._emit();
        this._renderOverlay();
    }

    stop() {
        this._active = false;
        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        canvas.style.cursor = '';
        this._emit();
    }

    rotateLast(deltaDeg = 45) {
        const last = this._items[this._items.length - 1];
        if (!last) return;
        last.yawDeg = (last.yawDeg + deltaDeg) % 360;
        this._global.app.renderNextFrame = true;
        this._renderOverlay();
    }

    clear() {
        this._items = [];
        this._emit();
        this._renderOverlay();
        this._global.app.renderNextFrame = true;
    }

    private _emit() {
        this._onChange({
            active: this._active,
            count: this._items.length,
            presetLabel: this._preset.label
        });
    }

    private _onPointerDown = (e: PointerEvent) => {
        if (!this._active || e.button !== 0) return;
        this._pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    private _onPointerUp = (e: PointerEvent) => {
        if (!this._active || !this._pointerDownPos || e.button !== 0) return;
        const dx = e.clientX - this._pointerDownPos.x;
        const dy = e.clientY - this._pointerDownPos.y;
        this._pointerDownPos = null;
        if (Math.hypot(dx, dy) > CLICK_DRAG_THRESHOLD_PX) return;

        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        const rect = canvas.getBoundingClientRect();
        const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
        const ny = (e.clientY - rect.top) / Math.max(1, rect.height);

        void this._picker.pickSurface(nx, ny).then((surface) => {
            if (!surface || !this._active) return;
            this._items.push({
                id: `furn_${Date.now().toString(36)}`,
                label: this._preset.label,
                center: surface.position.clone(),
                width: this._preset.widthMeters,
                depth: this._preset.depthMeters,
                height: this._preset.heightMeters,
                yawDeg: 0,
                color: this._preset.color || '#34d399'
            });
            this._emit();
            this._global.app.renderNextFrame = true;
            this._renderOverlay();
        });
    };

    private _renderOverlay = () => {
        const svg = this._svg;
        while (svg.firstChild) svg.removeChild(svg.firstChild);
        if (this._items.length === 0) return;

        const camComp = this._global.camera.camera;
        if (!camComp) return;
        const canvas = this._global.app.graphicsDevice.canvas as HTMLCanvasElement;
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (w <= 0 || h <= 0) return;

        const cornerWorld = new Vec3();
        const scr = new Vec3();

        for (const item of this._items) {
            const hw = item.width * 0.5;
            const hd = item.depth * 0.5;
            const rad = (item.yawDeg * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);

            const localCorners: Array<[number, number, number]> = [
                [-hw, 0, -hd],
                [hw, 0, -hd],
                [hw, 0, hd],
                [-hw, 0, hd],
                [-hw, item.height, -hd],
                [hw, item.height, -hd],
                [hw, item.height, hd],
                [-hw, item.height, hd]
            ];

            const projected: Array<{ x: number; y: number; visible: boolean }> = [];
            let visibleCount = 0;
            for (const [lx, ly, lz] of localCorners) {
                const rx = lx * cos - lz * sin;
                const rz = lx * sin + lz * cos;
                cornerWorld.set(item.center.x + rx, item.center.y + ly, item.center.z + rz);
                camComp.worldToScreen(cornerWorld, scr);
                const visible = scr.z > 0 && scr.z < 1;
                if (visible) visibleCount++;
                projected.push({ x: scr.x, y: scr.y, visible });
            }
            if (visibleCount < 4) continue;

            // Translucent floor footprint polygon
            if (projected[0].visible && projected[1].visible && projected[2].visible && projected[3].visible) {
                const poly = document.createElementNS(SVG_NS, 'polygon');
                poly.setAttribute(
                    'points',
                    [0, 1, 2, 3].map(i => `${projected[i].x.toFixed(1)},${projected[i].y.toFixed(1)}`).join(' ')
                );
                poly.setAttribute('fill', item.color);
                poly.setAttribute('fill-opacity', '0.24');
                svg.appendChild(poly);
            }

            // 12 crisp 3D wireframe box edges
            for (const [a, b] of EDGES) {
                if (!projected[a].visible || !projected[b].visible) continue;
                const line = document.createElementNS(SVG_NS, 'line');
                line.setAttribute('x1', projected[a].x.toFixed(1));
                line.setAttribute('y1', projected[a].y.toFixed(1));
                line.setAttribute('x2', projected[b].x.toFixed(1));
                line.setAttribute('y2', projected[b].y.toFixed(1));
                line.setAttribute('stroke', item.color);
                line.setAttribute('stroke-width', a < 4 && b < 4 ? '2.5' : '1.6');
                line.setAttribute('stroke-dasharray', a >= 4 && b >= 4 ? '5,4' : '');
                svg.appendChild(line);
            }

            // Floating dimension badge above box center
            cornerWorld.set(item.center.x, item.center.y + item.height + 0.12, item.center.z);
            camComp.worldToScreen(cornerWorld, scr);
            if (scr.z > 0 && scr.z < 1) {
                const labelText = `${item.label} (${item.width.toFixed(2)}m × ${item.depth.toFixed(2)}m)`;
                const g = document.createElementNS(SVG_NS, 'g');
                const rect = document.createElementNS(SVG_NS, 'rect');
                const pillW = Math.max(120, labelText.length * 6.5 + 16);
                rect.setAttribute('x', (scr.x - pillW * 0.5).toFixed(1));
                rect.setAttribute('y', (scr.y - 12).toFixed(1));
                rect.setAttribute('width', pillW.toFixed(1));
                rect.setAttribute('height', '22');
                rect.setAttribute('rx', '11');
                rect.setAttribute('fill', 'rgba(2, 6, 23, 0.88)');
                rect.setAttribute('stroke', item.color);
                rect.setAttribute('stroke-width', '1.2');

                const text = document.createElementNS(SVG_NS, 'text');
                text.setAttribute('x', scr.x.toFixed(1));
                text.setAttribute('y', (scr.y + 3).toFixed(1));
                text.setAttribute('text-anchor', 'middle');
                text.setAttribute('fill', '#f8fafc');
                text.setAttribute('font-size', '11');
                text.setAttribute('font-family', 'system-ui, sans-serif');
                text.setAttribute('font-weight', '600');
                text.textContent = labelText;

                g.appendChild(rect);
                g.appendChild(text);
                svg.appendChild(g);
            }
        }
    };
}

export { FurnitureBoxTool };
