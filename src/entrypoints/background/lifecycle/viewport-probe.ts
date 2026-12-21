import type { VideoViewportCropPayload } from "../../../shared/protocol";
import { withTimeout } from "../../../shared/utils";
import { computeLockedMobileOutputSize } from "../../../recording/video-viewport-geometry";
import {
  MOBILE_LANDSCAPE_SHORT_SIDE_MAX,
  MOBILE_POINTER_MEDIA_QUERY,
  MOBILE_VIEWPORT_MAX_WIDTH,
} from "../../../shared/ui/mobile-emulation-mode";

export async function probeTabMobileViewportCrop(
  tabId: number,
  tabDimensions?: { width?: number; height?: number }
): Promise<VideoViewportCropPayload | undefined> {
  if (
    typeof chrome === "undefined" ||
    !chrome.scripting ||
    typeof chrome.scripting.executeScript !== "function"
  ) {
    return undefined;
  }
  try {
    const results = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        args: [
          MOBILE_VIEWPORT_MAX_WIDTH,
          MOBILE_LANDSCAPE_SHORT_SIDE_MAX,
          MOBILE_POINTER_MEDIA_QUERY,
        ],
        func: (
          maxMobileWidth: number,
          maxLandscapeShortSide: number,
          pointerQuery: string
        ) => {
          const docEl = document.documentElement;
          const width =
            (typeof window.innerWidth === "number" && window.innerWidth > 0
              ? window.innerWidth
              : docEl?.clientWidth) || 0;
          const height =
            (typeof window.innerHeight === "number" && window.innerHeight > 0
              ? window.innerHeight
              : docEl?.clientHeight) || 0;
          const dpr =
            typeof window.devicePixelRatio === "number" &&
            Number.isFinite(window.devicePixelRatio) &&
            window.devicePixelRatio > 0
              ? window.devicePixelRatio
              : 1;
          let coarseOrNoHover = false;
          try {
            coarseOrNoHover = Boolean(
              window.matchMedia?.(pointerQuery)?.matches
            );
          } catch {
            coarseOrNoHover = false;
          }
          const isMobile =
            width > 0 &&
            height > 0 &&
            (width <= maxMobileWidth ||
              (coarseOrNoHover &&
                Math.min(width, height) <= maxLandscapeShortSide));
          return { width, height, dpr, isMobile };
        },
      }),
      2_000,
      "VIEWPORT_PROBE_TIMEOUT"
    );
    const info = results?.[0]?.result as
      | { width: number; height: number; dpr: number; isMobile: boolean }
      | undefined;
    if (!info || !info.isMobile || info.width <= 0 || info.height <= 0) {
      return undefined;
    }
    const locked = computeLockedMobileOutputSize(
      { width: info.width, height: info.height },
      info.dpr
    );
    const hasTabDimensions =
      typeof tabDimensions?.width === "number" &&
      typeof tabDimensions?.height === "number" &&
      tabDimensions.width > 0 &&
      tabDimensions.height > 0;
    return {
      viewportWidth: info.width,
      viewportHeight: info.height,
      devicePixelRatio: info.dpr,
      lockedWidth: locked.width,
      lockedHeight: locked.height,
      ...(hasTabDimensions
        ? {
            tabWidth: tabDimensions!.width,
            tabHeight: tabDimensions!.height,
          }
        : {}),
    };
  } catch {
    return undefined;
  }
}
