import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import { SCENE_THEME } from '@/config/themeConfig';
import { LAYER_Z_OFFSETS } from '@/config/workbenchConfig';
import type { PathData } from '@/data/contracts';

interface PathRendererProps {
  globalPath: PathData;
  localPath: PathData;
  lineWidth: number;
  showLocalPath: boolean;
}

export function PathRenderer({
  globalPath,
  localPath,
  lineWidth,
  showLocalPath,
}: PathRendererProps) {
  const globalPoints = useMemo<[number, number, number][]>(
    () => globalPath.points.map(([x, y]) => [x, y, LAYER_Z_OFFSETS.globalPath]),
    [globalPath],
  );

  const localPoints = useMemo<[number, number, number][]>(
    () => localPath.points.map(([x, y]) => [x, y, LAYER_Z_OFFSETS.localPath]),
    [localPath],
  );

  const segmentArrows = useMemo(() => {
    const arrows: Array<{ pos: [number, number, number]; yaw: number }> = [];
    for (let i = 0; i < globalPath.points.length - 1; i += 1) {
      const [x1, y1] = globalPath.points[i];
      const [x2, y2] = globalPath.points[i + 1];
      if (Math.hypot(x2 - x1, y2 - y1) < 0.4) continue;
      arrows.push({
        pos: [(x1 + x2) / 2, (y1 + y2) / 2, LAYER_Z_OFFSETS.globalPath + 0.01],
        yaw: Math.atan2(y2 - y1, x2 - x1),
      });
    }
    return arrows;
  }, [globalPath]);

  return (
    <group>
      {globalPoints.length >= 2 && (
        <Line points={globalPoints} color={SCENE_THEME.globalPath} lineWidth={lineWidth} />
      )}
      {segmentArrows.map((a, idx) => (
        <mesh key={idx} position={a.pos} rotation={[0, 0, a.yaw - Math.PI / 2]}>
          <coneGeometry args={[0.14, 0.34, 3]} />
          <meshBasicMaterial color={SCENE_THEME.globalPath} />
        </mesh>
      ))}
      {showLocalPath && localPoints.length >= 2 && (
        <Line
          points={localPoints}
          color={SCENE_THEME.localPath}
          lineWidth={Math.max(1.5, lineWidth * 0.75)}
          dashed
          dashSize={0.35}
          gapSize={0.22}
        />
      )}
    </group>
  );
}
