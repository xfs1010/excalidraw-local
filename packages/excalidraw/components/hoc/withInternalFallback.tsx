import React, { useLayoutEffect } from "react";

import { useTunnels } from "../../context/tunnels";
import { atom } from "../../editor-jotai";

export const withInternalFallback = <P,>(
  componentName: string,
  Component: React.FC<P>,
) => {
  const hostCountAtom = atom(0);

  const WrapperComponent: React.FC<
    P & {
      __fallback?: boolean;
    }
  > = (props) => {
    const {
      tunnelsJotai: { useAtom },
    } = useTunnels();
    const [hostCount, setHostCount] = useAtom(hostCountAtom);
    const isFallback = !!props.__fallback;

    useLayoutEffect(() => {
      if (isFallback) {
        return;
      }
      setHostCount((count) => count + 1);
      return () => setHostCount((count) => count - 1);
    }, [isFallback, setHostCount]);

    if (isFallback && hostCount > 0) {
      return null;
    }

    return <Component {...props} />;
  };

  WrapperComponent.displayName = componentName;

  return WrapperComponent;
};
