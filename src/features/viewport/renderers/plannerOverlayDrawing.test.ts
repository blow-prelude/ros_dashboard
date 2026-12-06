import { describe, expect, it } from 'vitest';
import {
  BufferGeometry, LineBasicMaterial, LineDashedMaterial, LineSegments, Mesh, MeshBasicMaterial, Points, Vector3,
} from 'three';
import { A2W_PLANNER_OVERLAY_STYLE as STYLE } from '@/config/a2wPlannerConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import { LAYER_Z_OFFSETS } from '@/config/workbenchConfig';
import type { PlannerOverlayShape } from '../plannerOverlayGeometry';
import { PlannerOverlayDrawing } from './plannerOverlayDrawing';

const color = SCENE_THEME.plannerOverlay.scanCollision;
const transform = {
  translation: [10, 20, 30] as [number, number, number],
  rotation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 },
};
const cylinders: PlannerOverlayShape[] = [
  { kind: 'cylinder', center: [1, 0, 5], radius: 0.25, zMin: 4, zMax: 7 },
  { kind: 'cylinder', center: [-1, 0, 5], radius: 0.25, zMin: 4, zMax: 7 },
];

describe('Three.js planner overlay drawing', () => {
  it('projects two distinct rings onto the fixed-frame 2D overlay plane', () => {
    const drawing = new PlannerOverlayDrawing(color);
    drawing.draw(cylinders, true, false);
    drawing.setTransform(transform, true);
    drawing.group.updateMatrixWorld(true);
    const lines = drawing.group.children.find((child) => child instanceof LineSegments)!;
    const positions = lines.geometry.getAttribute('position');
    expect(lines.geometry.drawRange.count).toBe(STYLE.circleSegments * 4);
    const first = new Vector3().fromBufferAttribute(positions, 0).applyMatrix4(drawing.group.matrixWorld);
    const second = new Vector3().fromBufferAttribute(positions, STYLE.circleSegments * 2).applyMatrix4(drawing.group.matrixWorld);
    expect(first.toArray()).toEqual([10, 21.25, LAYER_Z_OFFSETS.poseMarker]);
    expect(second.toArray()).toEqual([10, 19.25, LAYER_Z_OFFSETS.poseMarker]);
    expect(drawing.group.children.some((child) => child instanceof Mesh && child.visible)).toBe(false);
    drawing.dispose();
  });

  it('uses two independently positioned translucent cylinders without depth writes in 3D', () => {
    const drawing = new PlannerOverlayDrawing(color);
    drawing.draw(cylinders, false, false);
    const meshes = drawing.group.children.filter((child): child is Mesh<BufferGeometry, MeshBasicMaterial> =>
      child instanceof Mesh && child.visible);
    expect(meshes.map((mesh) => mesh.position.toArray())).toEqual([[1, 0, 5.5], [-1, 0, 5.5]]);
    expect(meshes.every((mesh) => mesh.scale.z === 3 && mesh.material.transparent && !mesh.material.depthWrite)).toBe(true);
    drawing.dispose();
  });

  it('draws a disabled collision model with grey dashed outlines and no translucent surface', () => {
    const drawing = new PlannerOverlayDrawing(color);
    drawing.draw(cylinders, false, true);
    const lines = drawing.group.children.find((child): child is LineSegments<BufferGeometry, LineBasicMaterial> =>
      child instanceof LineSegments && child.visible)!;
    expect(lines.material).toBeInstanceOf(LineDashedMaterial);
    expect(lines.material.color.getStyle()).toBe('rgb(137,148,159)');
    expect(drawing.group.children.some((child) => child instanceof Mesh && child.visible)).toBe(false);
    drawing.dispose();
  });

  it('keeps ground landing markers visible in 2D without degenerate vertical edges', () => {
    const drawing = new PlannerOverlayDrawing(color);
    drawing.draw([{ kind: 'drop', points: [[0, 0, 2], [1, 2, 3]], displacement: [0.5, 0, -0.5] }], true, false);
    const points = drawing.group.children.find((child) => child instanceof Points)!;
    expect(points.geometry.drawRange.count).toBe(2);
    expect(points.geometry.getAttribute('position').getX(0)).toBe(0.5);
    expect(points.geometry.getAttribute('position').getZ(0)).toBe(1.5);
    expect(drawing.group.children.some((child) => child instanceof LineSegments && child.visible)).toBe(false);
    drawing.dispose();
  });
});
