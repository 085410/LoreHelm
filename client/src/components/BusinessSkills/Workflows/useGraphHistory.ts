import { useCallback, useRef, useState } from 'react';
import type { WorkflowDefinition } from '@lorehelm/data-provider';

/** A pointer gesture is one reversible graph edit; viewport movement is kept separately. */
export default function useGraphHistory(definition: WorkflowDefinition) {
  const current = useRef(definition);
  current.current = definition;
  const [past, setPast] = useState<WorkflowDefinition[]>([]);
  const [future, setFuture] = useState<WorkflowDefinition[]>([]);
  const grouping = useRef(false);
  const recorded = useRef(false);
  const begin = useCallback(() => {
    grouping.current = true;
    recorded.current = false;
  }, []);
  const end = useCallback(() => {
    grouping.current = false;
    recorded.current = false;
  }, []);
  const record = useCallback(() => {
    if (grouping.current && recorded.current) return;
    const snapshot = current.current;
    setPast((values) => [...values.slice(-79), snapshot]);
    setFuture([]);
    recorded.current = true;
  }, []);
  const reset = useCallback(() => {
    setPast([]);
    setFuture([]);
    grouping.current = false;
    recorded.current = false;
  }, []);
  const undo = () => {
    const previous = past.at(-1);
    if (!previous) return;
    const snapshot = current.current;
    setPast(past.slice(0, -1));
    setFuture((values) => [snapshot, ...values]);
    return previous;
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    const snapshot = current.current;
    setFuture(future.slice(1));
    setPast((values) => [...values, snapshot]);
    return next;
  };
  return {
    record,
    reset,
    begin,
    end,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
  };
}
