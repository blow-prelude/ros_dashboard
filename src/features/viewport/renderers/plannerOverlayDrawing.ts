import * as THREE from 'three';
import { A2W_PLANNER_OVERLAY_STYLE as STYLE } from '@/config/a2wPlannerConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import { LAYER_Z_OFFSETS } from '@/config/workbenchConfig';
import type { Transform3D } from '@/data/contracts';
import type { PlannerOverlayShape } from '../plannerOverlayGeometry';

type Point = readonly [number, number, number];
type Cylinder = Extract<PlannerOverlayShape, { kind: 'cylinder' }>;
type Line = THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial | THREE.LineDashedMaterial>;
type Points = THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;

const colors = SCENE_THEME.plannerOverlay;
const flatten = new THREE.Matrix4().makeScale(1, 1, 0).setPosition(0, 0, LAYER_Z_OFFSETS.poseMarker);
const unitScale = new THREE.Vector3(1, 1, 1);
const circle = Array.from({ length: STYLE.circleSegments + 1 }, (_, index) => {
  const angle = index / STYLE.circleSegments * Math.PI * 2;
  return [Math.cos(angle), Math.sin(angle)] as const;
});

function writeVertices(object: Line | Points, vertices: number[]): void {
  const dashed = object.material instanceof THREE.LineDashedMaterial;
  const count = vertices.length / 3;
  let positions = object.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!positions || count > positions.count) {
    const capacity = Math.max(64, count, (positions?.count ?? 0) * 2);
    object.geometry.dispose();
    object.geometry = new THREE.BufferGeometry();
    positions = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    object.geometry.setAttribute('position', positions);
    if (dashed) {
      const distances = new THREE.BufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
      object.geometry.setAttribute('lineDistance', distances);
    }
  }
  positions.array.set(vertices);
  positions.clearUpdateRanges();
  positions.addUpdateRange(0, vertices.length);
  positions.needsUpdate = true;
  object.geometry.setDrawRange(0, count);
  object.visible = count > 0;
  if (dashed && count) {
    const distances = object.geometry.getAttribute('lineDistance') as THREE.BufferAttribute;
    let length = 0;
    for (let vertex = 0; vertex < count; vertex += 2) {
      const index = vertex * 3;
      distances.setX(vertex, length);
      length += Math.hypot(vertices[index] - vertices[index + 3],
        vertices[index + 1] - vertices[index + 4], vertices[index + 2] - vertices[index + 5]);
      distances.setX(vertex + 1, length);
    }
    distances.clearUpdateRanges();
    distances.addUpdateRange(0, count);
    distances.needsUpdate = true;
  }
}

function writeRing(line: number[], [x, y, z]: Point, radius: number): void {
  if (radius <= 0) return;
  for (let index = 1; index < circle.length; index += 1) {
    const [ax, ay] = circle[index - 1];
    const [bx, by] = circle[index];
    line.push(x + ax * radius, y + ay * radius, z, x + bx * radius, y + by * radius, z);
  }
}

function writeCross(line: number[], [x, y, z]: Point, radius: number): void {
  line.push(x - radius, y, z, x + radius, y, z, x, y - radius, z, x, y + radius, z);
}

function writeBox(line: number[], [x, y, z]: Point, [sx, sy, sz]: Point, is2d: boolean): void {
  const corners = [[x - sx / 2, y - sy / 2], [x + sx / 2, y - sy / 2],
    [x + sx / 2, y + sy / 2], [x - sx / 2, y + sy / 2]];
  const zMin = is2d ? z : z - sz / 2;
  const zMax = z + sz / 2;
  for (let index = 0; index < corners.length; index += 1) {
    const [ax, ay] = corners[index];
    const [bx, by] = corners[(index + 1) % corners.length];
    line.push(ax, ay, zMin, bx, by, zMin);
    if (!is2d && sz > 0) line.push(ax, ay, zMax, bx, by, zMax, ax, ay, zMin, ax, ay, zMax);
  }
}

function writeHeading(line: number[], [x, y, z]: Point, yaw: number): void {
  const length = STYLE.dockArrowLengthM;
  const dx = length * Math.cos(yaw);
  const dy = length * Math.sin(yaw);
  const headX = x + dx;
  const headY = y + dy;
  const headBaseX = x + dx * 0.7;
  const headBaseY = y + dy * 0.7;
  line.push(x, y, z, headX, headY, z,
    headBaseX - dy * 0.17, headBaseY + dx * 0.17, z, headX, headY, z,
    headBaseX + dy * 0.17, headBaseY - dx * 0.17, z, headX, headY, z);
  writeCross(line, [x, y, z], STYLE.centerMarkerMaxRadiusM);
}

function writeCylinder(line: number[], shape: Cylinder, is2d: boolean): void {
  const { center, radius, zMin, zMax, accent } = shape;
  if (is2d) {
    writeRing(line, center, radius);
    return;
  }
  const [x, y, z] = center;
  writeRing(line, [x, y, zMin], radius);
  if (zMax <= zMin || radius <= 0) return;
  writeRing(line, [x, y, zMax], radius);
  if (accent === 'parking' && z > zMin && z < zMax) writeRing(line, center, radius);
  for (const [dx, dy] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius]]) {
    line.push(x + dx, y + dy, zMin, x + dx, y + dy, zMax);
  }
}

function lineColor(shape: PlannerOverlayShape, fallback: string) {
  if ('accent' in shape && shape.accent === 'parking') return colors.scanParking;
  if ('accent' in shape && shape.accent === 'slowdown') return colors.scanSlowdown;
  return fallback;
}

export class PlannerOverlayDrawing {
  readonly group = new THREE.Group();
  private readonly lines = new Map<string, { object: Line; vertices: number[] }>();
  private readonly cylinders: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly translation = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private cylinderGeometry?: THREE.CylinderGeometry;
  private dropPoints?: Points;
  private readonly drops: number[] = [];

  constructor(private readonly color: string) {
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
  }

  setTransform({ translation, rotation }: Transform3D, is2d: boolean): void {
    this.translation.set(...translation);
    this.rotation.set(rotation.x, rotation.y, rotation.z, rotation.w);
    this.group.matrix.compose(this.translation, this.rotation, unitScale);
    if (is2d) this.group.matrix.premultiply(flatten);
    this.group.matrixWorldNeedsUpdate = true;
  }

  draw(shapes: readonly PlannerOverlayShape[], is2d: boolean, disabled: boolean): void {
    for (const line of this.lines.values()) line.vertices.length = 0;
    for (const mesh of this.cylinders) mesh.visible = false;
    this.drops.length = 0;
    let cylinders = 0;
    for (const shape of shapes) {
      const color = disabled ? colors.disabled : lineColor(shape, this.color);
      const line = this.line(color, disabled);
      switch (shape.kind) {
        case 'ring':
          writeRing(line, shape.center, shape.radius);
          break;
        case 'cross':
          writeCross(line, shape.center, shape.radius);
          break;
        case 'cylinder':
          writeCylinder(line, shape, is2d);
          if (!is2d && !disabled && shape.radius > 0 && shape.zMax > shape.zMin) {
            this.drawCylinder(cylinders++, shape, color);
          }
          break;
        case 'box':
          writeBox(line, shape.center, shape.size, is2d);
          break;
        case 'heading':
          writeHeading(line, shape.center, shape.yaw);
          break;
        case 'polyline':
          for (let index = 1; index < shape.points.length; index += 1) {
            line.push(...shape.points[index - 1], ...shape.points[index]);
          }
          break;
        case 'drop': {
          const [dx, dy, dz] = shape.displacement;
          const showSegments = !is2d && (dx !== 0 || dy !== 0 || dz !== 0);
          for (const [x, y, z] of shape.points) {
            if (showSegments) line.push(x, y, z, x + dx, y + dy, z + dz);
            this.drops.push(x + dx, y + dy, z + dz);
          }
          break;
        }
      }
    }
    for (const { object, vertices } of this.lines.values()) writeVertices(object, vertices);
    if (this.drops.length || this.dropPoints) writeVertices(this.groundPoints(), this.drops);
  }

  dispose(): void {
    for (const { object } of this.lines.values()) {
      object.geometry.dispose();
      object.material.dispose();
    }
    for (const mesh of this.cylinders) mesh.material.dispose();
    this.cylinderGeometry?.dispose();
    this.dropPoints?.geometry.dispose();
    this.dropPoints?.material.dispose();
  }

  private line(color: string, dashed: boolean): number[] {
    const existing = this.lines.get(color);
    if (existing) return existing.vertices;
    const style = { color, transparent: true, depthWrite: false };
    const material = dashed ? new THREE.LineDashedMaterial({
      ...style, dashSize: STYLE.dashSizeM, gapSize: STYLE.gapSizeM,
    }) : new THREE.LineBasicMaterial(style);
    const object = new THREE.LineSegments(new THREE.BufferGeometry(), material);
    object.frustumCulled = false;
    this.group.add(object);
    const vertices: number[] = [];
    this.lines.set(color, { object, vertices });
    return vertices;
  }

  private drawCylinder(index: number, { center: [x, y], radius, zMin, zMax }: Cylinder, color: string): void {
    this.cylinderGeometry ??= new THREE.CylinderGeometry(1, 1, 1, STYLE.circleSegments, 1, true).rotateX(Math.PI / 2);
    let mesh = this.cylinders[index];
    if (!mesh) {
      const material = new THREE.MeshBasicMaterial({
        transparent: true, opacity: STYLE.cylinderOpacity, depthWrite: false, side: THREE.DoubleSide,
      });
      mesh = new THREE.Mesh(this.cylinderGeometry, material);
      this.cylinders.push(mesh);
      this.group.add(mesh);
    }
    mesh.material.color.set(color);
    mesh.position.set(x, y, (zMin + zMax) / 2);
    mesh.scale.set(radius, radius, zMax - zMin);
    mesh.visible = true;
  }

  private groundPoints(): Points {
    if (this.dropPoints) return this.dropPoints;
    const material = new THREE.PointsMaterial({
      color: this.color, transparent: true, depthWrite: false, size: STYLE.dropPointSizePx, sizeAttenuation: false,
    });
    this.dropPoints = new THREE.Points(new THREE.BufferGeometry(), material);
    this.dropPoints.frustumCulled = false;
    this.group.add(this.dropPoints);
    return this.dropPoints;
  }
}
