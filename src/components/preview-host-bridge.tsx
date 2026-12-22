/**
 * Mount once in `__root.tsx` so the Grok preview chrome can drive navigation
 * (and later receive registered routes). Noops when the app is not embedded.
 * באתר עצמו אין מסגרת: הגשר ו־zod (82KB בכל מסך) לא יורדים בכלל (בעלים 2.11).
 */

import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";

export function PreviewHostBridge() {
  const router = useRouter();

  useEffect(() => {
    if (window.parent === window) return;
    let dispose = () => {};
    let gone = false;
    void import("@/lib/preview-host-bridge").then(({ collectRoutePathsFromTree, installPreviewHostBridge }) => {
      if (gone) return;
      dispose = installPreviewHostBridge({
        navigate: (path) => {
          router.history.push(path);
        },
        getRoutePaths: () => collectRoutePathsFromTree(router.routeTree),
      });
    });
    return () => {
      gone = true;
      dispose();
    };
  }, [router]);

  return null;
}
