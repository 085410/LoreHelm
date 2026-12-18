import { useContext, useEffect, useId, useLayoutEffect, useRef } from 'react';
import {
  UNSAFE_DataRouterContext as DataRouterContext,
  UNSAFE_DataRouterStateContext as DataRouterStateContext,
} from 'react-router-dom';
import type { Blocker, BlockerFunction } from 'react-router-dom';

const idleBlocker: Blocker = {
  state: 'unblocked',
  proceed: undefined,
  reset: undefined,
  location: undefined,
};

/**
 * React Router 6's useBlocker allocates its key in a separate effect. Fast Refresh
 * can re-register the previous key after cleanup, leaving an orphaned guard.
 * Keep registration and deletion paired under one stable key and effect.
 */
export default function useDraftBlocker(shouldBlock: BlockerFunction): Blocker {
  const context = useContext(DataRouterContext);
  const state = useContext(DataRouterStateContext);
  const key = useId();
  const predicate = useRef(shouldBlock);
  if (!context || !state) throw new Error('useDraftBlocker requires a data router');
  const { router } = context;

  useLayoutEffect(() => {
    predicate.current = shouldBlock;
  }, [shouldBlock]);

  useEffect(() => {
    router.getBlocker(key, (transition) => predicate.current(transition));
    return () => {
      const blocker = router.state.blockers.get(key);
      if (blocker?.state === 'blocked') blocker.reset();
      router.deleteBlocker(key);
    };
  }, [key, router]);

  return state.blockers.get(key) ?? idleBlocker;
}
