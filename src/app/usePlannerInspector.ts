import { useEffect, useRef } from 'react';
import { useUiStore } from '@/app/uiStore';
import type { PlannerServerId } from '@/config/a2wPlannerConfig';
import type { RobotDataSource } from '@/data/contracts';
import type { PlannerInspectorActions } from '@/features/tasks/A2wTaskPanel';

export function usePlannerInspector(source: RobotDataSource): PlannerInspectorActions {
  const requests = useRef(new Map<PlannerServerId, AbortController>());
  const update = useUiStore((state) => state.updatePlannerInspector);
  const clear = useUiStore((state) => state.clearPlannerResults);

  useEffect(() => {
    const pending = requests.current;
    const reset = () => {
      for (const request of pending.values()) request.abort();
      pending.clear();
      clear();
    };
    const unsubscribe = source.subscribeStatus((status) => {
      if (status === 'disconnected') reset();
    });
    return () => { unsubscribe(); reset(); };
  }, [source, clear]);

  async function load(id: PlannerServerId) {
    requests.current.get(id)?.abort();
    if (!source.queryParameters || source.liveProfile !== 'a2w' || source.getStatus() !== 'connected') {
      update(id, { result: null, loading: false });
      return;
    }
    const request = new AbortController();
    requests.current.set(id, request);
    update(id, { result: null, loading: true, error: '' });
    try {
      const result = await source.queryParameters(id, request.signal);
      if (requests.current.get(id) === request) update(id, { result, loading: false });
    } catch (error) {
      if (requests.current.get(id) === request) {
        update(id, { loading: false, error: error instanceof Error ? error.message : '参数查询失败' });
      }
    } finally {
      if (requests.current.get(id) === request) requests.current.delete(id);
    }
  }

  return {
    onPlannerSelection(id, selected) {
      if (selected === useUiStore.getState().plannerInspector[id].selected) return;
      requests.current.get(id)?.abort();
      requests.current.delete(id);
      update(id, { selected, result: null, loading: false, error: '' });
      if (selected) void load(id);
    },
    onPlannerRefresh(id) { void load(id); },
  };
}
