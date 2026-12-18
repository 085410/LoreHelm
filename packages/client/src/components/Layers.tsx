import * as React from 'react';

type DialogLayers = {
  overlay: number;
  content: number;
  container: HTMLDivElement | null;
  setContainer: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
};
const LayerContext = React.createContext<DialogLayers | null>(null);
const defaultLayers: DialogLayers = {
  overlay: 130,
  content: 140,
  container: null,
  setContainer: () => {},
};

/** Portaled menus stay above their owning dialog and below a nested dialog. */
export function DialogLayer({
  children,
  minimum = 130,
}: {
  children: React.ReactNode;
  minimum?: number;
}): React.JSX.Element {
  const parent = React.useContext(LayerContext);
  const [container, setContainer] = React.useState<HTMLDivElement | null>(null);
  const overlay = Math.max(minimum, parent ? parent.content + 50 : minimum);
  const value = React.useMemo(
    () => ({ overlay, content: overlay + 10, container, setContainer }),
    [overlay, container],
  );
  return <LayerContext.Provider value={value}>{children}</LayerContext.Provider>;
}

export function useDialogLayers(): DialogLayers {
  return React.useContext(LayerContext) ?? defaultLayers;
}

export function useDialogContentRef(
  ref: React.ForwardedRef<HTMLDivElement>,
): React.RefCallback<HTMLDivElement> {
  const { setContainer } = useDialogLayers();
  return React.useCallback(
    (node) => {
      setContainer(node);
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref, setContainer],
  );
}

/** Keep menus inside the owning focus scope; collisions keep them inside its scroll boundary. */
export function useDialogPortalContainer(): HTMLDivElement | undefined {
  return React.useContext(LayerContext)?.container ?? undefined;
}

export function usePopoverLayer(): number {
  const dialog = React.useContext(LayerContext);
  return dialog ? dialog.content + 10 : 50;
}
